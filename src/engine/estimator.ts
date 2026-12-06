/**
 * 自适应超时估算（任务书 §6.8 修正版）。
 *
 * - 每 key 环形 32 个样本；`censored`（超时/取消）样本不参与拟合，但计入 sampleCount。
 * - 样本 < 4 → 冷启动 `coldStartMs`，不猜。
 * - 拟合 `serverMs ≈ a + b × chars`（最小二乘，b < 0 按 0）。
 * - 异常值：ms 超过中位数 3 倍时按 3 倍中位数参与拟合。
 * - 建议值 `clamp(overheadMs + 2.0 × p50 × penalty, minMs, maxMs)`；
 *   p50 优先用拟合预测值，没有拟合用样本中位数。
 * - `bumpPenalty` 每 key 独立、每次 ×1.1、上限 1.2；连续 5 次非 censored
 *   observe 后清零。
 *
 * 全内存；`reset()` 清空。
 */
export interface EstimatorOptions {
    /** 默认 800 */
    overheadMs: number
    minMs: number
    maxMs: number
    coldStartMs: number
}

export interface EstimateInput {
    chars: number
    /** 可选：容器，仅用于拼 key */
    container?: string
}

export interface EstimatorSample {
    /** 服务端耗时（毫秒），不含排队/讲者解析/预热 */
    serverMs: number
    chars: number
    /** true = 超时/取消样本：不计入拟合 */
    censored?: boolean
}

const DEFAULT_OPTIONS: EstimatorOptions = {
    overheadMs: 800,
    minMs: 5000,
    maxMs: 60000,
    coldStartMs: 30000
}

/** 每 key 环形样本数 */
const RING_SIZE = 32
/** 拟合所需的最少非 censored 样本 */
const MIN_FIT_SAMPLES = 4
/** 建议超时 = overhead + FACTOR × p50 */
const FACTOR = 2.0
/** 异常值截断倍数 */
const OUTLIER_FACTOR = 3
/** 惩罚每次 ×1.1，上限 1.2 */
const PENALTY_STEP = 1.1
const PENALTY_MAX = 1.2
const PENALTY_RESET_STREAK = 5

interface Sample {
    chars: number
    ms: number
    censored: boolean
}

interface Point {
    chars: number
    ms: number
}

interface Line {
    a: number
    b: number
}

export class LatencyEstimator {
    private readonly options: EstimatorOptions
    private readonly samples = new Map<string, Sample[]>()
    private readonly penalties = new Map<string, number>()
    private readonly successStreak = new Map<string, number>()

    constructor(options?: Partial<EstimatorOptions>) {
        const minMs = Math.max(0, options?.minMs ?? DEFAULT_OPTIONS.minMs)
        this.options = {
            overheadMs: Math.max(
                0,
                options?.overheadMs ?? DEFAULT_OPTIONS.overheadMs
            ),
            minMs,
            maxMs: Math.max(
                minMs,
                options?.maxMs ?? Math.max(DEFAULT_OPTIONS.maxMs, minMs)
            ),
            coldStartMs: Math.max(
                0,
                options?.coldStartMs ?? DEFAULT_OPTIONS.coldStartMs
            )
        }
    }

    observe(key: string, sample: EstimatorSample): void {
        const { serverMs, chars, censored = false } = sample
        if (!Number.isFinite(serverMs) || serverMs < 0) return
        if (!Number.isFinite(chars) || chars < 0) return

        const list = this.samples.get(key) ?? []
        list.push({ chars, ms: serverMs, censored })
        if (list.length > RING_SIZE) list.splice(0, list.length - RING_SIZE)
        this.samples.set(key, list)

        if (censored) {
            // 超时不算成功，打断连续成功计数；惩罚由调用方 bumpPenalty
            this.successStreak.set(key, 0)
            return
        }

        const streak = (this.successStreak.get(key) ?? 0) + 1
        if (streak >= PENALTY_RESET_STREAK) {
            this.penalties.set(key, 1)
            this.successStreak.set(key, 0)
        } else {
            this.successStreak.set(key, streak)
        }
    }

    /**
     * 建议超时（毫秒）。
     *
     * 样本不足直接给冷启动值；否则用拟合预测值当 p50，
     * 再 `clamp(overhead + 2.0 × p50 × penalty, min, max)`。
     */
    suggestTimeoutMs(key: string, input: EstimateInput): number {
        const raw = this.samples.get(key) ?? []
        const usable = raw.filter((s) => !s.censored)
        if (usable.length < MIN_FIT_SAMPLES) return this.options.coldStartMs

        const points = clipOutliers(usable)
        const line = fitLine(points)
        const chars = Math.max(0, input.chars)
        const p50 = line
            ? Math.max(0, line.a + line.b * chars)
            : median(points.map((p) => p.ms))

        const suggested =
            this.options.overheadMs + FACTOR * p50 * this.penalty(key)
        return Math.round(
            Math.min(
                this.options.maxMs,
                Math.max(this.options.minMs, suggested)
            )
        )
    }

    /** 当前惩罚系数，1.0 ~ 1.2 */
    penalty(key: string): number {
        const value = this.penalties.get(key) ?? 1
        return Math.min(PENALTY_MAX, Math.max(1, value))
    }

    /** 超时后抬高惩罚（每次 ×1.1，封顶 1.2），并打断连续成功计数 */
    bumpPenalty(key: string): void {
        this.penalties.set(
            key,
            Math.min(PENALTY_MAX, this.penalty(key) * PENALTY_STEP)
        )
        this.successStreak.set(key, 0)
    }

    reset(key?: string): void {
        if (key === undefined) {
            this.samples.clear()
            this.penalties.clear()
            this.successStreak.clear()
            return
        }
        this.samples.delete(key)
        this.penalties.delete(key)
        this.successStreak.delete(key)
    }

    /** 含 censored 的样本总数 */
    sampleCount(key: string): number {
        return this.samples.get(key)?.length ?? 0
    }
}

/** 异常值截断：超过中位数 3 倍的按 3 倍中位数计入拟合 */
function clipOutliers(samples: Sample[]): Point[] {
    const med = median(samples.map((s) => s.ms))
    const cap = med > 0 ? med * OUTLIER_FACTOR : Number.POSITIVE_INFINITY
    return samples.map((s) => ({
        chars: s.chars,
        ms: Math.min(s.ms, cap)
    }))
}

/** 最小二乘拟合 `ms = a + b × chars`；方差为 0 时退化为水平线 */
function fitLine(points: Point[]): Line | undefined {
    if (points.length < 2) return undefined

    const meanX = average(points.map((p) => p.chars))
    const meanY = average(points.map((p) => p.ms))
    let variance = 0
    let covariance = 0

    for (const point of points) {
        const dx = point.chars - meanX
        variance += dx * dx
        covariance += dx * (point.ms - meanY)
    }

    if (!Number.isFinite(variance) || !Number.isFinite(covariance)) {
        return undefined
    }

    const b = variance > 1e-9 ? covariance / variance : 0
    const slope = b > 0 ? b : 0
    const a = meanY - slope * meanX
    if (!Number.isFinite(a) || !Number.isFinite(slope)) return undefined
    return { a, b: slope }
}

function average(values: number[]): number {
    if (values.length === 0) return 0
    return values.reduce((sum, value) => sum + value, 0) / values.length
}

function median(values: number[]): number {
    if (values.length === 0) return 0
    const sorted = [...values].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid]
}
