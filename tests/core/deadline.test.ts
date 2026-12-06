import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    abortDeadline,
    childDeadline,
    createDeadline,
    disposeDeadline,
    stageBudget,
    withDeadline
} from '../../src/protocol/deadline'

afterEach(() => {
    vi.useRealTimers()
})

describe('deadline', () => {
    it('到期后 abort，reason=deadline', () => {
        vi.useFakeTimers()
        const deadline = createDeadline(1000)

        expect(deadline.signal.aborted).toBe(false)
        vi.advanceTimersByTime(1000)

        expect(deadline.signal.aborted).toBe(true)
        expect(deadline.reason).toBe('deadline')
        expect(deadline.remaining()).toBe(0)
        disposeDeadline(deadline)
    })

    it('remaining 随时间递减且不为负', () => {
        vi.useFakeTimers()
        const deadline = createDeadline(1000)
        expect(deadline.remaining()).toBe(1000)

        vi.advanceTimersByTime(400)
        expect(deadline.remaining()).toBe(600)

        vi.advanceTimersByTime(10_000)
        expect(deadline.remaining()).toBe(0)
        disposeDeadline(deadline)
    })

    it('外部 signal 取消映射为 caller', () => {
        const controller = new AbortController()
        const deadline = createDeadline(10_000, { signal: controller.signal })

        controller.abort()
        expect(deadline.signal.aborted).toBe(true)
        expect(deadline.reason).toBe('caller')
        disposeDeadline(deadline)
    })

    it('外部 signal 已取消时立即生效', () => {
        const controller = new AbortController()
        controller.abort()
        const deadline = createDeadline(10_000, { signal: controller.signal })
        expect(deadline.signal.aborted).toBe(true)
        disposeDeadline(deadline)
    })

    it('子 deadline 不超过父 deadline 且共享 signal', () => {
        vi.useFakeTimers()
        const parent = createDeadline(1000)
        vi.advanceTimersByTime(200)

        const child = childDeadline(parent, 5000)
        expect(child.at).toBe(parent.at)
        expect(child.signal).toBe(parent.signal)
        expect(child.remaining()).toBe(800)

        disposeDeadline(parent)
        disposeDeadline(child)
    })

    it('abortDeadline 立即取消整条链路', () => {
        const deadline = createDeadline(10_000)
        abortDeadline(deadline, 'dispose')

        expect(deadline.signal.aborted).toBe(true)
        expect(deadline.reason).toBe('dispose')
        disposeDeadline(deadline)
    })

    it('disposeDeadline 清理定时器，不留悬挂计时', () => {
        vi.useFakeTimers()
        const before = vi.getTimerCount()
        const deadline = createDeadline(60_000)
        expect(vi.getTimerCount()).toBe(before + 1)

        disposeDeadline(deadline)
        expect(vi.getTimerCount()).toBe(before)
    })

    it('stageBudget = min(cap, remaining - reserve)，且不为负', () => {
        vi.useFakeTimers()
        const deadline = createDeadline(10_000)

        expect(stageBudget(deadline, 3000)).toBe(3000)
        expect(stageBudget(deadline, 20_000)).toBe(9800)

        vi.advanceTimersByTime(9900)
        expect(stageBudget(deadline, 3000)).toBe(0)
        disposeDeadline(deadline)
    })

    it('withDeadline 在预算耗尽时 reject', async () => {
        vi.useFakeTimers()
        const deadline = createDeadline(100)
        const task = new Promise((resolve) => setTimeout(resolve, 5000))

        const result = withDeadline(deadline, task)
        const assertion = expect(result).rejects.toThrow('deadline exceeded')

        await vi.advanceTimersByTimeAsync(100)
        await assertion
        disposeDeadline(deadline)
    })

    it('withDeadline 正常完成时清理计时器', async () => {
        vi.useFakeTimers()
        const deadline = createDeadline(10_000)
        const task = Promise.resolve('ok')

        await expect(withDeadline(deadline, task)).resolves.toBe('ok')
        disposeDeadline(deadline)
    })
})
