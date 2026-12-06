import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueueFullError, RequestQueue } from '../../src/engine/queue'

afterEach(() => {
    vi.useRealTimers()
})

describe('RequestQueue', () => {
    it('全局并发满后排队，释放后按 FIFO 放行', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 2,
            perInstance: 2,
            timeoutMs: 5000
        })

        const first = await queue.acquire('a')
        const second = await queue.acquire('a')

        const order: number[] = []
        const third = queue.acquire('a').then((ticket) => {
            order.push(3)
            return ticket
        })
        const fourth = queue.acquire('a').then((ticket) => {
            order.push(4)
            return ticket
        })

        expect(queue.metrics().waiting).toBe(2)

        first.release()
        const thirdTicket = await third
        expect(order).toEqual([3])

        second.release()
        const fourthTicket = await fourth
        expect(order).toEqual([3, 4])

        thirdTicket.release()
        fourthTicket.release()
        expect(queue.metrics().active).toBe(0)
    })

    it('每实例并发独立计算', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 10,
            perInstance: 2,
            timeoutMs: 5000
        })

        const a1 = await queue.acquire('a')
        const a2 = await queue.acquire('a')
        const b1 = await queue.acquire('b')

        expect(queue.metrics().active).toBe(3)

        const a3 = queue.acquire('a')
        expect(queue.metrics().waiting).toBe(1)

        a1.release()
        const a3Ticket = await a3
        expect(queue.metrics().waiting).toBe(0)

        a2.release()
        a3Ticket.release()
        b1.release()
    })

    it('stateful 实例强制串行', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 10,
            perInstance: 4,
            timeoutMs: 5000
        })

        const first = await queue.acquire('gpt', { stateful: true })
        const pending = queue.acquire('gpt', { stateful: true })
        expect(queue.metrics().waiting).toBe(1)

        first.release()
        const second = await pending
        second.release()
        expect(queue.metrics().active).toBe(0)
    })

    it('等待超时抛 QueueFullError', async () => {
        vi.useFakeTimers()
        const queue = new RequestQueue({
            maxConcurrent: 1,
            perInstance: 1,
            timeoutMs: 2000
        })

        const held = await queue.acquire('a')
        expect(held).toBeTruthy()

        const waiting = queue.acquire('a')
        const assertion = expect(waiting).rejects.toBeInstanceOf(QueueFullError)

        await vi.advanceTimersByTimeAsync(2000)
        await assertion

        expect(queue.metrics().rejected).toBe(1)
        expect(queue.metrics().waiting).toBe(0)
        held.release()
    })

    it('自定义等待上限覆盖默认值', async () => {
        vi.useFakeTimers()
        const queue = new RequestQueue({
            maxConcurrent: 1,
            perInstance: 1,
            timeoutMs: 30_000
        })

        const held = await queue.acquire('a')
        const waiting = queue.acquire('a', { timeoutMs: 100 })
        const assertion = expect(waiting).rejects.toBeInstanceOf(QueueFullError)

        await vi.advanceTimersByTimeAsync(100)
        await assertion
        held.release()
    })

    it('release 幂等，不会把计数减成负数', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 2,
            perInstance: 2,
            timeoutMs: 1000
        })

        const ticket = await queue.acquire('a')
        ticket.release()
        ticket.release()

        expect(queue.metrics().active).toBe(0)
    })

    it('记录峰值等待数与已拒绝数', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 1,
            perInstance: 1,
            timeoutMs: 5000
        })

        const first = await queue.acquire('a')
        const second = queue.acquire('a')
        const third = queue.acquire('a')

        expect(queue.metrics().peakWaiting).toBe(2)

        first.release()
        ;(await second).release()
        ;(await third).release()
    })

    it('drain 清空排队并拒绝等待者', async () => {
        const queue = new RequestQueue({
            maxConcurrent: 1,
            perInstance: 1,
            timeoutMs: 5000
        })

        const held = await queue.acquire('a')
        const waiting = queue.acquire('a')
        const assertion = expect(waiting).rejects.toBeInstanceOf(QueueFullError)

        queue.drain()
        await assertion
        held.release()
        expect(queue.metrics().waiting).toBe(0)
    })
})
