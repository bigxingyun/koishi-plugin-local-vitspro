/**
 * 并发与排队：全局上限 + 每实例上限（stateful 实例强制 1）。
 *
 * FIFO；等待超时立即拒绝（`QUEUE_FULL`），不静默堆积。
 */
import { VoiceError } from '../protocol/types'

export interface QueueOptions {
    /** 全局并发，默认 4 */
    maxConcurrent: number
    /** 每实例并发，默认 2 */
    perInstance: number
    /** 默认等待上限，默认 2000ms */
    timeoutMs: number
}

export interface QueueAcquireOptions {
    /** 本次等待上限；仍受调用方 deadline 约束 */
    timeoutMs?: number
    /** true = 该实例有服务端状态，强制串行 */
    stateful?: boolean
}

export interface QueueMetrics {
    /** 正在等待的请求数 */
    waiting: number
    /** 正在执行的请求数 */
    active: number
    /** 累计拒绝数（排队超时） */
    rejected: number
    /** 历史最大等待数 */
    peakWaiting: number
}

/** 排队超时：快速失败，reason=QUEUE_FULL */
export class QueueFullError extends VoiceError {
    constructor(message = '语音请求排队已满，请稍后再试') {
        super(message, { errorClass: 'UNKNOWN', retryable: false })
        this.name = 'QueueFullError'
    }
}

export interface QueueTicket {
    release(): void
    /** 从排队到拿到槽位的耗时 */
    readonly waitedMs: number
}

interface Waiting {
    instanceId: string
    stateful: boolean
    resolve: (ticket: QueueTicket) => void
    reject: (error: Error) => void
    timer?: ReturnType<typeof setTimeout>
    settled: boolean
    enqueuedAt: number
}

export class RequestQueue {
    private readonly waiting: Waiting[] = []
    private readonly activeByInstance = new Map<string, number>()
    private active = 0
    private rejected = 0
    private peakWaiting = 0

    constructor(private readonly options: QueueOptions) {
        this.options = {
            maxConcurrent: Math.max(1, options.maxConcurrent),
            perInstance: Math.max(1, options.perInstance),
            timeoutMs: Math.max(0, options.timeoutMs)
        }
    }

    acquire(
        instanceId: string,
        options: QueueAcquireOptions = {}
    ): Promise<QueueTicket> {
        const timeoutMs = Math.max(
            0,
            options.timeoutMs ?? this.options.timeoutMs
        )
        const stateful = options.stateful === true
        const limit = stateful
            ? 1
            : Math.min(this.options.perInstance, this.options.maxConcurrent)

        // 有槽位且没人排队 → 直接拿
        if (
            this.waiting.length === 0 &&
            this.active < this.options.maxConcurrent &&
            (this.activeByInstance.get(instanceId) ?? 0) < limit
        ) {
            return Promise.resolve(this.grant(instanceId, 0))
        }

        return new Promise<QueueTicket>((resolve, reject) => {
            const entry: Waiting = {
                instanceId,
                stateful,
                resolve,
                reject,
                settled: false,
                enqueuedAt: Date.now()
            }
            this.waiting.push(entry)
            this.peakWaiting = Math.max(this.peakWaiting, this.waiting.length)

            entry.timer = setTimeout(() => {
                if (entry.settled) return
                entry.settled = true
                this.remove(entry)
                this.rejected += 1
                reject(new QueueFullError())
            }, timeoutMs)
            entry.timer.unref?.()
        })
    }

    metrics(): QueueMetrics {
        return {
            waiting: this.waiting.length,
            active: this.active,
            rejected: this.rejected,
            peakWaiting: this.peakWaiting
        }
    }

    /** 清空排队（卸载时用）；在途请求自行 release */
    drain(): void {
        for (const entry of [...this.waiting]) {
            if (entry.settled) continue
            entry.settled = true
            if (entry.timer) clearTimeout(entry.timer)
            entry.reject(new QueueFullError('队列已关闭'))
        }
        this.waiting.length = 0
    }

    private grant(instanceId: string, waitedMs: number): QueueTicket {
        this.active += 1
        this.activeByInstance.set(
            instanceId,
            (this.activeByInstance.get(instanceId) ?? 0) + 1
        )

        let released = false
        return {
            waitedMs,
            release: () => {
                if (released) return
                released = true
                this.active = Math.max(0, this.active - 1)
                const count = (this.activeByInstance.get(instanceId) ?? 1) - 1
                if (count <= 0) this.activeByInstance.delete(instanceId)
                else this.activeByInstance.set(instanceId, count)
                this.pump()
            }
        }
    }

    private remove(entry: Waiting): void {
        const index = this.waiting.indexOf(entry)
        if (index >= 0) this.waiting.splice(index, 1)
    }

    /** 按 FIFO 依次发放能发的槽位 */
    private pump(): void {
        for (let index = 0; index < this.waiting.length; ) {
            const entry = this.waiting[index]
            if (entry.settled) {
                this.waiting.splice(index, 1)
                continue
            }

            const limit = entry.stateful
                ? 1
                : Math.min(
                      this.options.perInstance,
                      this.options.maxConcurrent
                  )
            const used = this.activeByInstance.get(entry.instanceId) ?? 0

            if (
                this.active >= this.options.maxConcurrent ||
                used >= limit
            ) {
                index += 1
                continue
            }

            entry.settled = true
            if (entry.timer) clearTimeout(entry.timer)
            this.waiting.splice(index, 1)
            entry.resolve(this.grant(entry.instanceId, Date.now() - entry.enqueuedAt))
        }
    }
}
