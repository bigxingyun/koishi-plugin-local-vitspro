/**
 * 熔断（任务书 §6.7 重做版）。
 *
 * 与旧实现的区别：
 * - 滑动窗口（最近 windowSize 条 / windowMs 内），不再是「连续失败计数」。
 * - 开闸条件是**失败数 + 失败率**同时达标。
 * - BAD_REQUEST / UNSUPPORTED / CANCELLED 完全不计入可用性。
 * - AUTH / FORBIDDEN 开 authOpenMs（默认 5 分钟）而不是永久。
 * - RATE_LIMIT 按 retryAfterMs 开闸。
 * - 半开只发一个租约（halfOpenLeaseMs），到期自动释放。
 *
 * 时间全部走显式 `now` 参数（默认 Date.now），测试不依赖真实时钟。
 * key 由调用方拼：`instance:<id>` / `voice:<instance>/<voiceId>`。
 */
import { isVoiceError, type ErrorClass } from '../protocol/types'

export interface BreakerOptions {
    windowSize: number
    windowMs: number
    failureThreshold: number
    failureRate: number
    openMs: number
    authOpenMs: number
    halfOpenLeaseMs: number
}

export type BreakerState = 'closed' | 'open' | 'half-open'

export interface BreakerCheck {
    allowed: boolean
    state: BreakerState
    remainingMs?: number
    /** 本次是否作为半开探针放行 */
    probe?: boolean
}

export interface BreakerSnapshotEntry {
    key: string
    state: BreakerState
    failureRate: number
    remainingMs: number
}

const DEFAULT_OPTIONS: BreakerOptions = {
    windowSize: 20,
    windowMs: 60000,
    failureThreshold: 3,
    failureRate: 0.5,
    openMs: 30000,
    authOpenMs: 300000,
    halfOpenLeaseMs: 10000
}

/** 完全不计入可用性的错误类：参数错/不支持/已取消都不是「服务不可用」 */
const IGNORED_CLASSES: readonly ErrorClass[] = [
    'BAD_REQUEST',
    'UNSUPPORTED',
    'CANCELLED'
]

const ALL_CLASSES: readonly ErrorClass[] = [
    'AUTH',
    'FORBIDDEN',
    'NOT_FOUND',
    'BAD_REQUEST',
    'RATE_LIMIT',
    'SERVER',
    'TIMEOUT',
    'CONNECT',
    'CANCELLED',
    'UNSUPPORTED',
    'EMPTY',
    'UNKNOWN'
]

interface Observation {
    at: number
    ok: boolean
}

interface Entry {
    observations: Observation[]
    state: BreakerState
    /** open 状态下的开闸截止时间 */
    openUntil: number
    /** half-open 状态下的租约截止时间；0 = 没有租约 */
    probeUntil: number
}

function isErrorClass(value: string): value is ErrorClass {
    return (ALL_CLASSES as readonly string[]).includes(value)
}

interface Classified {
    errorClass: ErrorClass
    retryAfterMs?: number
}

/**
 * 从任意错误里取 errorClass / retryAfterMs。
 *
 * 兼容三种入参：VoiceError、字符串短码（测试/调试用）、带 errorClass 字段的对象。
 */
function classify(error: unknown): Classified {
    if (isVoiceError(error)) {
        return {
            errorClass: error.errorClass,
            retryAfterMs: error.retryAfterMs
        }
    }
    if (typeof error === 'string') {
        return { errorClass: isErrorClass(error) ? error : 'UNKNOWN' }
    }
    if (error && typeof error === 'object') {
        const record = error as {
            errorClass?: unknown
            retryAfterMs?: unknown
        }
        const errorClass =
            typeof record.errorClass === 'string' &&
            isErrorClass(record.errorClass)
                ? record.errorClass
                : 'UNKNOWN'
        const retryAfterMs =
            typeof record.retryAfterMs === 'number' &&
            Number.isFinite(record.retryAfterMs)
                ? record.retryAfterMs
                : undefined
        return { errorClass, retryAfterMs }
    }
    return { errorClass: 'UNKNOWN' }
}

/**
 * 每个 key 一份独立状态机：
 *
 *   closed --窗口内失败数/失败率达标 / AUTH / RATE_LIMIT--> open
 *   open --openUntil 到期--> half-open（发一个租约）
 *   half-open --探针成功--> closed；探针失败--> open
 *   half-open --租约到期未回报--> 下一次 check 再发一个租约
 */
export class CircuitBreaker {
    private readonly options: BreakerOptions
    private readonly entries = new Map<string, Entry>()

    constructor(options?: Partial<BreakerOptions>) {
        this.options = {
            windowSize: Math.max(
                1,
                Math.floor(options?.windowSize ?? DEFAULT_OPTIONS.windowSize)
            ),
            windowMs: Math.max(
                0,
                options?.windowMs ?? DEFAULT_OPTIONS.windowMs
            ),
            failureThreshold: Math.max(
                1,
                Math.floor(
                    options?.failureThreshold ??
                        DEFAULT_OPTIONS.failureThreshold
                )
            ),
            failureRate: clamp(
                options?.failureRate ?? DEFAULT_OPTIONS.failureRate,
                0,
                1
            ),
            openMs: Math.max(0, options?.openMs ?? DEFAULT_OPTIONS.openMs),
            authOpenMs: Math.max(
                0,
                options?.authOpenMs ?? DEFAULT_OPTIONS.authOpenMs
            ),
            halfOpenLeaseMs: Math.max(
                0,
                options?.halfOpenLeaseMs ?? DEFAULT_OPTIONS.halfOpenLeaseMs
            )
        }
    }

    check(key: string, now = Date.now()): BreakerCheck {
        const entry = this.entries.get(key)
        if (!entry || entry.state === 'closed') {
            return { allowed: true, state: 'closed', probe: false }
        }

        if (entry.state === 'open') {
            if (now < entry.openUntil) {
                return {
                    allowed: false,
                    state: 'open',
                    remainingMs: entry.openUntil - now
                }
            }
            // 开闸到期 → 半开，发出唯一一个探针租约
            entry.state = 'half-open'
            entry.probeUntil = now + this.options.halfOpenLeaseMs
            return { allowed: true, state: 'half-open', probe: true }
        }

        // half-open：租约内只允许一个探针；超时自动释放
        if (entry.probeUntil > now) {
            return {
                allowed: false,
                state: 'half-open',
                remainingMs: entry.probeUntil - now
            }
        }

        entry.probeUntil = now + this.options.halfOpenLeaseMs
        return { allowed: true, state: 'half-open', probe: true }
    }

    success(key: string, now = Date.now()): void {
        const entry: Entry = this.entries.get(key) ?? {
            observations: [],
            state: 'closed',
            openUntil: 0,
            probeUntil: 0
        }

        if (entry.state === 'half-open') {
            // 探针成功：彻底恢复，窗口清空，避免旧失败立刻把闸门再拉下
            this.entries.delete(key)
            return
        }

        // 开闸期间不会有新请求，迟到的 success 不提前关闸
        if (entry.state === 'open') return

        // 成功也要进窗口：否则「先成功很多次再连续失败」会误判成 100% 失败率
        entry.observations.push({ at: now, ok: true })
        this.trim(entry, now)
        this.entries.set(key, entry)
    }

    failure(key: string, error?: unknown, now = Date.now()): void {
        const { errorClass, retryAfterMs } = classify(error)
        if (IGNORED_CLASSES.includes(errorClass)) return

        const entry: Entry = this.entries.get(key) ?? {
            observations: [],
            state: 'closed',
            openUntil: 0,
            probeUntil: 0
        }

        // 开闸期间的迟到失败不延长闸门，避免一个旧请求反复续命
        if (entry.state === 'open') return

        entry.observations.push({ at: now, ok: false })
        this.trim(entry, now)

        const isAuth = errorClass === 'AUTH' || errorClass === 'FORBIDDEN'
        const isRateLimit = errorClass === 'RATE_LIMIT'

        if (entry.state === 'half-open') {
            // 探针失败：按错误类重新开闸（普通错误就是 openMs）
            this.openEntry(entry, this.durationFor(errorClass, retryAfterMs), now)
            this.entries.set(key, entry)
            return
        }

        const failed = entry.observations.filter((o) => !o.ok).length
        const total = entry.observations.length
        const rate = total > 0 ? failed / total : 0
        const thresholdMet =
            failed >= this.options.failureThreshold &&
            rate >= this.options.failureRate

        if (isAuth || isRateLimit || thresholdMet) {
            this.openEntry(entry, this.durationFor(errorClass, retryAfterMs), now)
        }

        this.entries.set(key, entry)
    }

    remainingMs(key: string, now = Date.now()): number {
        const entry = this.entries.get(key)
        if (!entry) return 0
        if (entry.state === 'open') return Math.max(0, entry.openUntil - now)
        if (entry.state === 'half-open') return Math.max(0, entry.probeUntil - now)
        return 0
    }

    reset(key?: string): void {
        if (key === undefined) this.entries.clear()
        else this.entries.delete(key)
    }

    /** 只读快照：不改状态机（到期未探测的 open 报告成 half-open） */
    snapshot(now = Date.now()): BreakerSnapshotEntry[] {
        const result: BreakerSnapshotEntry[] = []

        for (const [key, entry] of this.entries) {
            const observations = this.visible(entry, now)
            const total = observations.length
            const failed = observations.filter((o) => !o.ok).length
            const state: BreakerState =
                entry.state === 'open' && entry.openUntil <= now
                    ? 'half-open'
                    : entry.state
            const remaining =
                state === 'open'
                    ? Math.max(0, entry.openUntil - now)
                    : state === 'half-open'
                      ? Math.max(0, entry.probeUntil - now)
                      : 0

            result.push({
                key,
                state,
                failureRate: total > 0 ? failed / total : 0,
                remainingMs: remaining
            })
        }

        return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    }

    /** 开闸时长：AUTH/FORBIDDEN 5 分钟；RATE_LIMIT 按 retryAfter；其余 openMs */
    private durationFor(errorClass: ErrorClass, retryAfterMs?: number): number {
        if (errorClass === 'AUTH' || errorClass === 'FORBIDDEN') {
            return this.options.authOpenMs
        }
        if (errorClass === 'RATE_LIMIT') {
            return retryAfterMs != null && retryAfterMs > 0
                ? retryAfterMs
                : this.options.openMs
        }
        return this.options.openMs
    }

    private openEntry(entry: Entry, durationMs: number, now: number): void {
        entry.state = 'open'
        entry.openUntil = now + Math.max(0, durationMs)
        entry.probeUntil = 0
    }

    /** 只保留 windowMs 内、最近 windowSize 条 */
    private trim(entry: Entry, now: number): void {
        const cutoff = now - this.options.windowMs
        entry.observations = entry.observations.filter((o) => o.at >= cutoff)
        const overflow = entry.observations.length - this.options.windowSize
        if (overflow > 0) entry.observations.splice(0, overflow)
    }

    /** 读路径用的窗口视图（不改 entry） */
    private visible(entry: Entry, now: number): Observation[] {
        const cutoff = now - this.options.windowMs
        const alive = entry.observations.filter((o) => o.at >= cutoff)
        const overflow = alive.length - this.options.windowSize
        return overflow > 0 ? alive.slice(overflow) : alive
    }
}

function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min
    return Math.min(max, Math.max(min, value))
}
