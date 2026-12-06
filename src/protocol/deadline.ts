/**
 * Deadline：一个请求一个总预算，子阶段只能向下分配。
 *
 * 关键约束：超时必须**真的取消 IO**（signal 级联），不能只 race。
 */
import type { Deadline } from './types'

export type DeadlineReason = 'deadline' | 'caller' | 'dispose'

export interface DeadlineOptions {
    /** 父 deadline：子预算不得超过父预算，共享同一个 signal */
    parent?: Deadline
    /** 外部取消源（例如调用方传入的 AbortSignal） */
    signal?: AbortSignal
    /** 被外部取消时记录的原因 */
    reason?: DeadlineReason
}

interface DeadlineState {
    timer?: ReturnType<typeof setTimeout>
    reason?: DeadlineReason
    controller?: AbortController
    detach?: () => void
}

const states = new WeakMap<Deadline, DeadlineState>()

/**
 * 创建根 deadline。`ms <= 0` 时立即到期（下一个 tick abort）。
 */
export function createDeadline(ms: number, options: DeadlineOptions = {}): Deadline {
    const controller = new AbortController()
    const at = Date.now() + Math.max(0, Math.floor(ms))
    const state: DeadlineState = { controller }

    const deadline: Deadline = {
        at,
        signal: controller.signal,
        get reason() {
            return state.reason
        },
        remaining(now = Date.now()) {
            return Math.max(0, at - now)
        }
    }
    states.set(deadline, state)

    const abort = (reason: DeadlineReason) => {
        if (controller.signal.aborted) return
        state.reason = reason
        controller.abort()
    }

    state.timer = setTimeout(() => abort('deadline'), Math.max(0, ms))
    state.timer.unref?.()

    if (options.signal) {
        const external = options.signal
        if (external.aborted) {
            abort(options.reason ?? 'caller')
        } else {
            const onAbort = () => abort(options.reason ?? 'caller')
            external.addEventListener('abort', onAbort, { once: true })
            state.detach = () => external.removeEventListener('abort', onAbort)
        }
    }

    return deadline
}

/**
 * 子 deadline：`min(now + ms, parent.at)`，共享父 signal。
 * 子阶段超时不会单独 abort 整条链路，由调用方用 remaining 判断。
 */
export function childDeadline(parent: Deadline, ms: number): Deadline {
    const at = Math.min(Date.now() + Math.max(0, Math.floor(ms)), parent.at)
    const child: Deadline = {
        at,
        signal: parent.signal,
        get reason() {
            return parent.reason
        },
        remaining(now = Date.now()) {
            return Math.max(0, at - now)
        }
    }
    return child
}

/** 取消整条链路（卸载 / 调用方取消） */
export function abortDeadline(deadline: Deadline, reason: DeadlineReason): void {
    const state = states.get(deadline)
    if (state?.controller && !state.controller.signal.aborted) {
        state.reason = reason
        state.controller.abort()
    }
}

/** 清理定时器与监听；必须在请求 finally 里调用 */
export function disposeDeadline(deadline: Deadline): void {
    const state = states.get(deadline)
    if (!state) return
    if (state.timer) clearTimeout(state.timer)
    state.detach?.()
    states.delete(deadline)
}

/** 阶段预算：min(cap, remaining - reserve)，永不为负 */
export function stageBudget(
    deadline: Deadline,
    cap: number,
    reserve = 200
): number {
    if (cap <= 0) return 0
    return Math.max(0, Math.min(cap, deadline.remaining() - reserve))
}

/** 在 signal 上等待取消；用于 Promise.race */
export function abortedPromise(signal: AbortSignal): Promise<never> {
    if (signal.aborted) {
        return Promise.reject(new Error('aborted'))
    }
    return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
        })
    })
}

/**
 * 用 deadline 包住任意 promise：到期即 reject（不做取消，取消由 signal 传播）。
 * 注意：调用方仍必须把 `deadline.signal` 传给 IO，否则底层不会被中断。
 */
export async function withDeadline<T>(
    deadline: Deadline,
    task: Promise<T> | (() => Promise<T>)
): Promise<T> {
    if (deadline.remaining() <= 0) {
        throw new Error('deadline exceeded')
    }
    const promise = typeof task === 'function' ? task() : task
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error('deadline exceeded')),
                    deadline.remaining()
                )
                timer.unref?.()
            })
        ])
    } finally {
        if (timer) clearTimeout(timer)
    }
}
