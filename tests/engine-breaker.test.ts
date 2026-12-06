import { describe, expect, it } from 'vitest'
import {
    VoiceError,
    type ErrorClass,
    type VoiceErrorOptions
} from '../src/protocol/types'
import { CircuitBreaker } from '../src/engine/breaker'

const T0 = 1_000_000

function failure(
    breaker: CircuitBreaker,
    key: string,
    errorClass: ErrorClass,
    now: number,
    options: VoiceErrorOptions = {}
): void {
    breaker.failure(
        key,
        new VoiceError(`mock-${errorClass}`, { errorClass, ...options }),
        now
    )
}

describe('CircuitBreaker 阈值与滑动窗口', () => {
    it('失败数未达阈值不开闸', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        failure(breaker, 'k', 'SERVER', T0)
        failure(breaker, 'k', 'SERVER', T0 + 1)

        expect(breaker.check('k', T0 + 2)).toEqual({
            allowed: true,
            state: 'closed',
            probe: false
        })
        expect(breaker.remainingMs('k', T0 + 2)).toBe(0)
    })

    it('失败数达到阈值且失败率达到时开闸', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (const offset of [0, 1, 2]) {
            failure(breaker, 'k', 'SERVER', T0 + offset)
        }

        const check = breaker.check('k', T0 + 2)
        expect(check.allowed).toBe(false)
        expect(check.state).toBe('open')
        expect(check.remainingMs).toBe(1000)
    })

    it('失败率高但失败数不足阈值时不开闸', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5
        })

        breaker.success('k', T0)
        failure(breaker, 'k', 'SERVER', T0 + 1)
        failure(breaker, 'k', 'SERVER', T0 + 2)

        // 2/3 = 0.67，但失败数 2 < 3
        expect(breaker.check('k', T0 + 2).allowed).toBe(true)
    })

    it('失败数够但失败率不足时不开闸，达到 50% 才开', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (let index = 0; index < 4; index += 1) {
            breaker.success('k', T0 + index)
        }
        failure(breaker, 'k', 'SERVER', T0 + 10)
        failure(breaker, 'k', 'SERVER', T0 + 11)
        failure(breaker, 'k', 'SERVER', T0 + 12)

        // 3/7 ≈ 0.43 < 0.5
        expect(breaker.check('k', T0 + 12).allowed).toBe(true)

        failure(breaker, 'k', 'SERVER', T0 + 13)
        // 4/8 = 0.5
        const check = breaker.check('k', T0 + 13)
        expect(check.allowed).toBe(false)
        expect(check.remainingMs).toBe(1000)
    })

    it('windowSize 只保留最近 N 条', () => {
        const breaker = new CircuitBreaker({
            windowSize: 5,
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (let index = 0; index < 5; index += 1) {
            breaker.success('k', T0)
        }

        failure(breaker, 'k', 'SERVER', T0 + 1)
        // [ok,ok,ok,ok,fail] → 1/5
        expect(breaker.check('k', T0 + 1).allowed).toBe(true)

        failure(breaker, 'k', 'SERVER', T0 + 2)
        // [ok,ok,ok,fail,fail] → 2/5
        expect(breaker.check('k', T0 + 2).allowed).toBe(true)

        failure(breaker, 'k', 'SERVER', T0 + 3)
        // [ok,ok,fail,fail,fail] → 3/5 = 0.6
        expect(breaker.check('k', T0 + 3).allowed).toBe(false)
    })

    it('windowMs 之外的旧失败被淘汰', () => {
        const breaker = new CircuitBreaker({
            windowMs: 1000,
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        failure(breaker, 'k', 'SERVER', T0)
        failure(breaker, 'k', 'SERVER', T0)
        expect(breaker.check('k', T0).allowed).toBe(true)

        // T0 的两条已过期，窗口内只剩 1 条失败
        failure(breaker, 'k', 'SERVER', T0 + 1500)
        expect(breaker.check('k', T0 + 1500).allowed).toBe(true)

        failure(breaker, 'k', 'SERVER', T0 + 1501)
        failure(breaker, 'k', 'SERVER', T0 + 1502)
        expect(breaker.check('k', T0 + 1502).state).toBe('open')
    })

    it('closed 状态的成功只稀释失败率，不清空失败计数', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        failure(breaker, 'k', 'SERVER', T0)
        failure(breaker, 'k', 'SERVER', T0 + 1)
        breaker.success('k', T0 + 2)
        failure(breaker, 'k', 'SERVER', T0 + 3)

        // 3/4 = 0.75
        expect(breaker.check('k', T0 + 3).allowed).toBe(false)
    })
})

describe('CircuitBreaker 错误分类', () => {
    it('BAD_REQUEST / UNSUPPORTED / CANCELLED 完全不计入', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5
        })

        for (const errorClass of [
            'BAD_REQUEST',
            'UNSUPPORTED',
            'CANCELLED'
        ] as ErrorClass[]) {
            for (let index = 0; index < 3; index += 1) {
                failure(breaker, 'k', errorClass, T0 + index)
            }
        }

        expect(breaker.check('k', T0 + 3).allowed).toBe(true)
        expect(breaker.remainingMs('k', T0 + 3)).toBe(0)
        expect(breaker.snapshot(T0 + 3)).toEqual([])
    })

    it('NOT_FOUND 计入可用性（3 次后开闸）', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'NOT_FOUND', T0 + index)
        }

        expect(breaker.check('k', T0 + 2).allowed).toBe(false)
    })

    it('AUTH 一次即开闸 authOpenMs（默认 5 分钟），到期后半开', () => {
        const breaker = new CircuitBreaker()

        failure(breaker, 'k', 'AUTH', T0)

        const opened = breaker.check('k', T0)
        expect(opened.allowed).toBe(false)
        expect(opened.state).toBe('open')
        expect(opened.remainingMs).toBe(300000)
        expect(breaker.check('k', T0 + 299999).allowed).toBe(false)
        expect(breaker.check('k', T0 + 300000)).toMatchObject({
            allowed: true,
            state: 'half-open',
            probe: true
        })
    })

    it('FORBIDDEN 也使用 authOpenMs', () => {
        const breaker = new CircuitBreaker({ authOpenMs: 12345 })

        failure(breaker, 'k', 'FORBIDDEN', T0)

        expect(breaker.check('k', T0).remainingMs).toBe(12345)
    })

    it('RATE_LIMIT 按 retryAfterMs 开闸', () => {
        const breaker = new CircuitBreaker({ openMs: 1000 })

        breaker.failure(
            'k',
            new VoiceError('429', {
                errorClass: 'RATE_LIMIT',
                retryAfterMs: 7000
            }),
            T0
        )

        expect(breaker.check('k', T0).remainingMs).toBe(7000)
        expect(breaker.remainingMs('k', T0 + 1000)).toBe(6000)
    })

    it('RATE_LIMIT 没有 retryAfter 时用 openMs', () => {
        const breaker = new CircuitBreaker({ openMs: 1000 })

        failure(breaker, 'k', 'RATE_LIMIT', T0)

        expect(breaker.check('k', T0).remainingMs).toBe(1000)
    })

    it('未知错误按 openMs 开闸', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (let index = 0; index < 3; index += 1) {
            breaker.failure('k', undefined, T0 + index)
        }

        expect(breaker.check('k', T0 + 2).remainingMs).toBe(1000)
    })
})

describe('CircuitBreaker 半开与租约', () => {
    it('半开只放一个探针，其余快速失败并给出租约剩余', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000,
            halfOpenLeaseMs: 10000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'SERVER', T0)
        }

        expect(breaker.check('k', T0 + 1000)).toEqual({
            allowed: true,
            state: 'half-open',
            probe: true
        })

        const second = breaker.check('k', T0 + 1000)
        expect(second.allowed).toBe(false)
        expect(second.state).toBe('half-open')
        expect(second.remainingMs).toBe(10000)
    })

    it('租约到期后自动释放，下一次 check 可以再放一个探针', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000,
            halfOpenLeaseMs: 10000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'SERVER', T0)
        }

        // 第一个探针拿到租约：T0+1000 ~ T0+11000
        expect(breaker.check('k', T0 + 1000).probe).toBe(true)
        expect(breaker.check('k', T0 + 10999).allowed).toBe(false)
        expect(breaker.check('k', T0 + 11000)).toMatchObject({
            allowed: true,
            state: 'half-open',
            probe: true
        })
    })

    it('探针成功回到 closed，旧失败窗口清空', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000,
            halfOpenLeaseMs: 10000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'SERVER', T0)
        }

        expect(breaker.check('k', T0 + 1000).probe).toBe(true)
        breaker.success('k', T0 + 1500)

        expect(breaker.check('k', T0 + 1500)).toEqual({
            allowed: true,
            state: 'closed',
            probe: false
        })
        expect(breaker.remainingMs('k', T0 + 1500)).toBe(0)

        // 恢复后必须重新累计失败
        failure(breaker, 'k', 'SERVER', T0 + 2000)
        failure(breaker, 'k', 'SERVER', T0 + 2001)
        expect(breaker.check('k', T0 + 2002).allowed).toBe(true)
    })

    it('探针失败重新开闸 openMs', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000,
            halfOpenLeaseMs: 10000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'SERVER', T0)
        }

        expect(breaker.check('k', T0 + 1000).probe).toBe(true)
        failure(breaker, 'k', 'SERVER', T0 + 1500)

        const check = breaker.check('k', T0 + 1500)
        expect(check.allowed).toBe(false)
        expect(check.state).toBe('open')
        expect(check.remainingMs).toBe(1000)
    })

    it('开闸期间的迟到失败不延长闸门', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'k', 'SERVER', T0)
        }

        failure(breaker, 'k', 'SERVER', T0 + 100)

        const check = breaker.check('k', T0 + 100)
        expect(check.allowed).toBe(false)
        expect(check.remainingMs).toBe(900)
    })
})

describe('CircuitBreaker 查询与重置', () => {
    it('remainingMs：未知 key 0、closed 0、open 剩余、到期 0', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000
        })

        expect(breaker.remainingMs('nope', T0)).toBe(0)
        failure(breaker, 'k', 'SERVER', T0)
        failure(breaker, 'k', 'SERVER', T0)
        expect(breaker.remainingMs('k', T0)).toBe(0)

        failure(breaker, 'k', 'SERVER', T0)
        expect(breaker.remainingMs('k', T0)).toBe(1000)
        expect(breaker.remainingMs('k', T0 + 400)).toBe(600)
        expect(breaker.remainingMs('k', T0 + 2000)).toBe(0)
    })

    it('snapshot 返回 key / 状态 / 失败率 / 剩余时间', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 3,
            failureRate: 0.5,
            openMs: 1000,
            halfOpenLeaseMs: 5000
        })

        for (let index = 0; index < 3; index += 1) {
            failure(breaker, 'instance:a', 'SERVER', T0)
            failure(breaker, 'voice:b/1', 'SERVER', T0 + 500)
        }

        // instance:a 开闸到期，check 拿到半开租约
        expect(breaker.check('instance:a', T0 + 1000).probe).toBe(true)

        expect(breaker.snapshot(T0 + 1000)).toEqual([
            {
                key: 'instance:a',
                state: 'half-open',
                failureRate: 1,
                remainingMs: 5000
            },
            {
                key: 'voice:b/1',
                state: 'open',
                failureRate: 1,
                remainingMs: 500
            }
        ])
    })

    it('reset(key) 只清一个 key，reset() 清全部', () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 1,
            failureRate: 0.5,
            openMs: 1000
        })

        failure(breaker, 'a', 'SERVER', T0)
        failure(breaker, 'b', 'SERVER', T0)
        expect(breaker.check('a', T0).allowed).toBe(false)
        expect(breaker.check('b', T0).allowed).toBe(false)

        breaker.reset('a')
        expect(breaker.check('a', T0).allowed).toBe(true)
        expect(breaker.check('b', T0).allowed).toBe(false)

        breaker.reset()
        expect(breaker.check('b', T0).allowed).toBe(true)
        expect(breaker.snapshot(T0)).toEqual([])
    })

    it('未知 key 直接放行', () => {
        const breaker = new CircuitBreaker()

        expect(breaker.check('never-seen')).toEqual({
            allowed: true,
            state: 'closed',
            probe: false
        })
        expect(breaker.remainingMs('never-seen')).toBe(0)
    })
})
