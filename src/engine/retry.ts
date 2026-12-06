/**
 * 分段级重试：只重试「值得重试」的错误，且必须留够预算。
 *
 * 约束：
 * - 只依赖 `../protocol/types` 与 Node 标准库，不 import koishi / core / adapters。
 * - 时间不做真实等待：sleep 可注入，`shouldRetry` 是纯函数。
 * - 整条请求不重试，只有分段级失败会走到这里（避免重复音频）。
 */
import {
    VoiceError,
    isVoiceError,
    type Deadline,
    type ErrorClass
} from '../protocol/types'

export interface RetryPolicy {
    /** 含首次的总尝试次数，默认 2 */
    attempts: number
    baseMs: number
    maxMs: number
    jitterMs: number
    /** 重试前要求的最小剩余预算，默认 2000 */
    reserveMs: number
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
    attempts: 2,
    baseMs: 300,
    maxMs: 2000,
    jitterMs: 200,
    reserveMs: 2000
})

/**
 * 重试无意义的错误类。
 *
 * 类优先于 `error.retryable`：即使适配器把 `AUTH` 标成可重试，
 * 这里也不会重试。`EMPTY` 单独限制为最多 1 次，见 `planRetry`。
 */
const NON_RETRYABLE: readonly ErrorClass[] = [
    'CANCELLED',
    'AUTH',
    'FORBIDDEN',
    'BAD_REQUEST',
    'NOT_FOUND',
    'UNSUPPORTED'
]

export interface RetryInfo {
    attempt: number
    error: VoiceError
    delayMs: number
}

export interface RetryOptions {
    policy?: Partial<RetryPolicy>
    deadline: Deadline
    /** 每次重试前回调（记日志） */
    onRetry?: (info: RetryInfo) => void
    /** 测试注入；默认 setTimeout */
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

type RetryPlan = { retry: true; delayMs: number } | { retry: false }

/** 把用户给的部分策略收敛成完整、合法的策略 */
function resolvePolicy(partial: Partial<RetryPolicy> = {}): RetryPolicy {
    const attempts = Math.max(
        1,
        Math.floor(partial.attempts ?? DEFAULT_RETRY_POLICY.attempts)
    )
    const baseMs = Math.max(0, partial.baseMs ?? DEFAULT_RETRY_POLICY.baseMs)
    const maxMs = Math.max(
        baseMs,
        partial.maxMs ?? Math.max(DEFAULT_RETRY_POLICY.maxMs, baseMs)
    )
    const jitterMs = Math.max(
        0,
        partial.jitterMs ?? DEFAULT_RETRY_POLICY.jitterMs
    )
    const reserveMs = Math.max(
        0,
        partial.reserveMs ?? DEFAULT_RETRY_POLICY.reserveMs
    )
    return { attempts, baseMs, maxMs, jitterMs, reserveMs }
}

/**
 * 第 n 次失败后的退避（n 从 1 开始）：
 * `min(base * 2^(n-1), max) + random() * jitter`。
 */
export function backoffMs(
    attempt: number,
    policy: Partial<RetryPolicy> = DEFAULT_RETRY_POLICY,
    random: () => number = Math.random
): number {
    const resolved = resolvePolicy(policy)
    const n = Math.max(1, Math.floor(attempt))
    const base = Math.min(
        resolved.baseMs * 2 ** (n - 1),
        resolved.maxMs
    )
    return base + random() * resolved.jitterMs
}

/**
 * 判断是否值得重试，并算出延迟。
 *
 * `random` 由调用方注入：`shouldRetry` 用零抖动（下界），`withRetry` 用真实抖动。
 */
function planRetry(
    error: unknown,
    attempt: number,
    remainingMs: number,
    policy: RetryPolicy,
    random: () => number
): RetryPlan {
    if (!isVoiceError(error)) return { retry: false }
    if (!error.retryable) return { retry: false }
    if (NON_RETRYABLE.includes(error.errorClass)) return { retry: false }
    if (attempt >= policy.attempts) return { retry: false }
    // 后端偶发空包：最多补一次，仍为空则整段失败
    if (error.errorClass === 'EMPTY' && attempt >= 2) return { retry: false }

    let delayMs = backoffMs(attempt, policy, random)

    if (error.errorClass === 'RATE_LIMIT' && error.retryAfterMs != null) {
        // 服务端说等多久就等多久，且不能把预算等穿
        if (error.retryAfterMs > remainingMs - policy.reserveMs) {
            return { retry: false }
        }
        delayMs = Math.max(delayMs, error.retryAfterMs)
    }

    // 重试前必须留够 delay + reserve，否则直接抛原错误
    if (!(remainingMs > delayMs + policy.reserveMs)) return { retry: false }

    return { retry: true, delayMs }
}

/**
 * 纯函数版重试判断，供编排层/日志使用。
 *
 * 预算判断按**零抖动**退避计算，因此 `shouldRetry === true` 只保证下界；
 * `withRetry` 会在真实抖动后再判一次，可能更早放弃。
 */
export function shouldRetry(
    error: unknown,
    attempt: number,
    remainingMs: number,
    policy?: Partial<RetryPolicy>
): boolean {
    const resolved = resolvePolicy(policy)
    const remaining = Number.isFinite(remainingMs) ? remainingMs : 0
    return planRetry(
        error,
        Math.max(1, Math.floor(attempt)),
        remaining,
        resolved,
        () => 0
    ).retry
}

function cancelledError(): VoiceError {
    return new VoiceError('请求已取消', {
        errorClass: 'CANCELLED',
        retryable: false
    })
}

function assertNotAborted(deadline: Deadline): void {
    if (deadline.signal.aborted) throw cancelledError()
}

/** 默认 sleep：signal abort 时立刻 reject，不等满 ms */
function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
            reject(cancelledError())
            return
        }

        let timer: ReturnType<typeof setTimeout> | undefined
        const onAbort = () => {
            if (timer) clearTimeout(timer)
            reject(cancelledError())
        }

        timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
        }, Math.max(0, ms))
        timer.unref?.()
        signal.addEventListener('abort', onAbort, { once: true })
    })
}

/**
 * 带重试地执行一个分段任务。
 *
 * `task` 的 `attempt` 从 1 开始（第一次调用就是 1）。成功直接返回；
 * 失败且不值得重试时抛**原错误**（不包装），便于上层保留 errorClass。
 */
export async function withRetry<T>(
    task: (attempt: number) => Promise<T>,
    options: RetryOptions
): Promise<T> {
    const policy = resolvePolicy(options.policy)
    const { deadline } = options
    const sleep = options.sleep ?? defaultSleep

    for (let attempt = 1; ; attempt += 1) {
        // 每次尝试前都确认预算没被取消（包括 sleep 返回后才 abort 的情况）
        assertNotAborted(deadline)
        try {
            return await task(attempt)
        } catch (caught) {
            // 取消优先于重试：预算已尽时不再 sleep
            assertNotAborted(deadline)
            if (!isVoiceError(caught)) throw caught

            const plan = planRetry(
                caught,
                attempt,
                deadline.remaining(),
                policy,
                Math.random
            )
            if (!plan.retry) throw caught

            options.onRetry?.({
                attempt,
                error: caught,
                delayMs: plan.delayMs
            })

            try {
                await sleep(plan.delayMs, deadline.signal)
            } catch (sleepError) {
                // 等退避期间被取消：统一收敛成 CANCELLED
                if (deadline.signal.aborted) throw cancelledError()
                throw sleepError
            }
        }
    }
}
