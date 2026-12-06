import { describe, expect, it } from 'vitest'
import {
    VoiceError,
    isVoiceError,
    type Deadline,
    type ErrorClass,
    type VoiceErrorOptions
} from '../src/protocol/types'
import {
    DEFAULT_RETRY_POLICY,
    backoffMs,
    shouldRetry,
    withRetry,
    type RetryInfo
} from '../src/engine/retry'

function voiceError(
    errorClass: ErrorClass,
    options: VoiceErrorOptions = {}
): VoiceError {
    return new VoiceError(`mock-${errorClass}`, { errorClass, ...options })
}

interface FakeDeadline {
    deadline: Deadline
    controller: AbortController
    setRemaining(ms: number): void
}

/** 不依赖真实时间的 Deadline：剩余预算由测试显式控制 */
function fakeDeadline(remainingMs = 10000): FakeDeadline {
    let left = remainingMs
    const controller = new AbortController()
    const deadline: Deadline = {
        at: 0,
        signal: controller.signal,
        remaining: () => Math.max(0, left)
    }
    return {
        deadline,
        controller,
        setRemaining: (ms) => {
            left = ms
        }
    }
}

/** 记录 sleep 收到的 ms，不真实等待 */
function sleepRecorder() {
    const delays: number[] = []
    const sleep = async (ms: number): Promise<void> => {
        delays.push(ms)
    }
    return { delays, sleep }
}

async function catchError(fn: () => Promise<unknown>): Promise<unknown> {
    try {
        await fn()
    } catch (error) {
        return error
    }
    throw new Error('期望 Promise 被拒绝，但它成功了')
}

describe('withRetry', () => {
    it('首次成功不重试，attempt 从 1 开始', async () => {
        const d = fakeDeadline()
        const retries: RetryInfo[] = []
        let calls = 0
        let firstAttempt = 0

        const result = await withRetry(
            async (attempt) => {
                calls += 1
                firstAttempt = attempt
                return 'ok'
            },
            {
                deadline: d.deadline,
                policy: { jitterMs: 0 },
                onRetry: (info) => retries.push(info)
            }
        )

        expect(result).toBe('ok')
        expect(calls).toBe(1)
        expect(firstAttempt).toBe(1)
        expect(retries).toEqual([])
    })

    it('可重试错误退避一次后成功', async () => {
        const d = fakeDeadline()
        const { delays, sleep } = sleepRecorder()
        const seen: number[] = []

        const result = await withRetry(
            async (attempt) => {
                seen.push(attempt)
                if (attempt === 1) throw voiceError('SERVER')
                return 'ok'
            },
            { deadline: d.deadline, policy: { jitterMs: 0 }, sleep }
        )

        expect(result).toBe('ok')
        expect(seen).toEqual([1, 2])
        expect(delays).toEqual([300])
    })

    it('不可重试类即使 retryable=true 也只调用一次', async () => {
        const classes: ErrorClass[] = [
            'CANCELLED',
            'AUTH',
            'FORBIDDEN',
            'BAD_REQUEST',
            'NOT_FOUND',
            'UNSUPPORTED'
        ]

        for (const errorClass of classes) {
            const d = fakeDeadline(60000)
            let calls = 0
            const error = voiceError(errorClass, { retryable: true })

            await expect(
                withRetry(
                    async () => {
                        calls += 1
                        throw error
                    },
                    { deadline: d.deadline, policy: { jitterMs: 0 } }
                )
            ).rejects.toBe(error)
            expect(calls, errorClass).toBe(1)
        }
    })

    it('AUTH 不重试（即使适配器标了 retryable）', async () => {
        const d = fakeDeadline(60000)
        const { sleep } = sleepRecorder()
        let calls = 0
        const error = voiceError('AUTH', { retryable: true })

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                { deadline: d.deadline, sleep }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(1)
    })

    it('EMPTY 最多重试一次，attempts 再大也不多试', async () => {
        const d = fakeDeadline(60000)
        let calls = 0
        const error = voiceError('EMPTY')

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                {
                    deadline: d.deadline,
                    policy: { attempts: 5, jitterMs: 0, reserveMs: 0 },
                    sleep: async () => undefined
                }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(2)
    })

    it('EMPTY 第一次失败后第二次成功', async () => {
        const d = fakeDeadline()
        const seen: number[] = []

        const result = await withRetry(
            async (attempt) => {
                seen.push(attempt)
                if (attempt === 1) throw voiceError('EMPTY')
                return 'second'
            },
            {
                deadline: d.deadline,
                policy: { jitterMs: 0 },
                sleep: async () => undefined
            }
        )

        expect(result).toBe('second')
        expect(seen).toEqual([1, 2])
    })

    it('预算不足（remaining <= delay + reserve）不重试', async () => {
        const d = fakeDeadline(2000)
        let calls = 0
        const error = voiceError('TIMEOUT')

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                { deadline: d.deadline, policy: { jitterMs: 0 } }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(1)
    })

    it('重试等待期间 abort 立即取消（默认 sleep 响应 signal）', async () => {
        const d = fakeDeadline(10000)
        let calls = 0

        const error = await catchError(() =>
            withRetry(
                async () => {
                    calls += 1
                    throw voiceError('SERVER')
                },
                {
                    deadline: d.deadline,
                    policy: { jitterMs: 0 },
                    // 在 sleep 之前取消：默认 sleep 必须立刻拒绝而不是等满 300ms
                    onRetry: () => d.controller.abort()
                }
            )
        )

        expect(isVoiceError(error)).toBe(true)
        expect((error as VoiceError).errorClass).toBe('CANCELLED')
        expect(calls).toBe(1)
    })

    it('deadline 已 abort 时立即抛 CANCELLED，不调用 task', async () => {
        const d = fakeDeadline()
        d.controller.abort()
        let calls = 0

        const error = await catchError(() =>
            withRetry(
                async () => {
                    calls += 1
                    return 'ok'
                },
                { deadline: d.deadline }
            )
        )

        expect(isVoiceError(error)).toBe(true)
        const voice = error as VoiceError
        expect(voice.errorClass).toBe('CANCELLED')
        expect(voice.retryable).toBe(false)
        expect(voice.message).toBe('请求已取消')
        expect(calls).toBe(0)
    })

    it('sleep 正常返回后才 abort，也不再尝试下一次', async () => {
        const d = fakeDeadline(10000)
        let calls = 0

        const error = await catchError(() =>
            withRetry(
                async () => {
                    calls += 1
                    throw voiceError('SERVER')
                },
                {
                    deadline: d.deadline,
                    policy: { jitterMs: 0 },
                    sleep: async () => {
                        // 自定义 sleep 不响应 signal，返回后才取消
                        d.controller.abort()
                    }
                }
            )
        )

        expect(isVoiceError(error)).toBe(true)
        expect((error as VoiceError).errorClass).toBe('CANCELLED')
        expect(calls).toBe(1)
    })

    it('每次重试前回调 onRetry，attempt 与 delay 正确', async () => {
        const d = fakeDeadline(60000)
        const infos: RetryInfo[] = []
        const { delays, sleep } = sleepRecorder()
        const error = voiceError('CONNECT')
        let calls = 0

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                {
                    deadline: d.deadline,
                    policy: { attempts: 3, jitterMs: 0, reserveMs: 0 },
                    sleep,
                    onRetry: (info) => infos.push(info)
                }
            )
        ).rejects.toBe(error)

        expect(calls).toBe(3)
        expect(infos.map((info) => info.attempt)).toEqual([1, 2])
        expect(infos.map((info) => info.delayMs)).toEqual([300, 600])
        expect(infos.every((info) => info.error === error)).toBe(true)
        expect(delays).toEqual([300, 600])
    })

    it('attempts=1 时不重试', async () => {
        const d = fakeDeadline(60000)
        let calls = 0
        const error = voiceError('SERVER')

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                { deadline: d.deadline, policy: { attempts: 1 } }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(1)
    })

    it('retryable=false 的普通错误不重试', async () => {
        const d = fakeDeadline(60000)
        let calls = 0
        const error = voiceError('TIMEOUT', { retryable: false })

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                { deadline: d.deadline, policy: { jitterMs: 0 } }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(1)
    })

    it('非 VoiceError 不重试且原样抛出', async () => {
        const d = fakeDeadline(60000)
        const plain = new Error('plain')
        let calls = 0

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw plain
                },
                { deadline: d.deadline }
            )
        ).rejects.toBe(plain)
        expect(calls).toBe(1)
    })

    it('sleep 收到按指数退避计算的延迟序列', async () => {
        const d = fakeDeadline(60000)
        const { delays, sleep } = sleepRecorder()

        await expect(
            withRetry(
                async () => {
                    throw voiceError('SERVER')
                },
                {
                    deadline: d.deadline,
                    policy: { attempts: 4, jitterMs: 0, reserveMs: 0 },
                    sleep
                }
            )
        ).rejects.toBeInstanceOf(VoiceError)

        expect(delays).toEqual([300, 600, 1200])
    })
})

describe('backoffMs', () => {
    it('指数增长并在 maxMs 封顶', () => {
        const policy = { baseMs: 300, maxMs: 2000, jitterMs: 200 }

        expect(backoffMs(1, policy, () => 0)).toBe(300)
        expect(backoffMs(2, policy, () => 0)).toBe(600)
        expect(backoffMs(3, policy, () => 0)).toBe(1200)
        expect(backoffMs(4, policy, () => 0)).toBe(2000)
        expect(backoffMs(5, policy, () => 0)).toBe(2000)
        expect(backoffMs(10, policy, () => 0)).toBe(2000)
    })

    it('抖动为 random() × jitterMs，attempt 从 1 起', () => {
        const policy = { baseMs: 300, maxMs: 2000, jitterMs: 200 }

        expect(backoffMs(1, policy, () => 0.5)).toBe(400)
        expect(backoffMs(1, policy, () => 1)).toBe(500)
        expect(backoffMs(2, policy, () => 1)).toBe(800)
        // attempt < 1 也按 1 处理
        expect(backoffMs(0, policy, () => 0)).toBe(300)
        expect(backoffMs(1, { baseMs: 100, maxMs: 1000, jitterMs: 0 })).toBe(
            100
        )
    })

    it('默认策略值', () => {
        expect(DEFAULT_RETRY_POLICY).toEqual({
            attempts: 2,
            baseMs: 300,
            maxMs: 2000,
            jitterMs: 200,
            reserveMs: 2000
        })
    })
})

describe('RATE_LIMIT retryAfter', () => {
    it('retryAfter 大于退避时取 retryAfter', async () => {
        const d = fakeDeadline(10000)
        const retries: RetryInfo[] = []
        const { delays, sleep } = sleepRecorder()
        const error = voiceError('RATE_LIMIT', { retryAfterMs: 1500 })

        const result = await withRetry(
            async (attempt) => {
                if (attempt === 1) throw error
                return 'ok'
            },
            {
                deadline: d.deadline,
                policy: { jitterMs: 0 },
                sleep,
                onRetry: (info) => retries.push(info)
            }
        )

        expect(result).toBe('ok')
        expect(delays).toEqual([1500])
        expect(retries).toHaveLength(1)
        expect(retries[0].delayMs).toBe(1500)
        expect(retries[0].attempt).toBe(1)
        expect(retries[0].error).toBe(error)
    })

    it('retryAfter 超过剩余预算时不重试', async () => {
        const d = fakeDeadline(6000)
        let calls = 0
        const error = voiceError('RATE_LIMIT', { retryAfterMs: 5000 })

        await expect(
            withRetry(
                async () => {
                    calls += 1
                    throw error
                },
                { deadline: d.deadline, policy: { jitterMs: 0 } }
            )
        ).rejects.toBe(error)
        expect(calls).toBe(1)
    })

    it('没有 retryAfter 时退回普通退避', async () => {
        const d = fakeDeadline(10000)
        const { delays, sleep } = sleepRecorder()

        await withRetry(
            async (attempt) => {
                if (attempt === 1) throw voiceError('RATE_LIMIT')
                return 'ok'
            },
            { deadline: d.deadline, policy: { jitterMs: 0 }, sleep }
        )

        expect(delays).toEqual([300])
    })
})

describe('shouldRetry', () => {
    it('覆盖 attempts、EMPTY、预算与未知错误', () => {
        const timeout = voiceError('TIMEOUT')
        const empty = voiceError('EMPTY')

        expect(shouldRetry(timeout, 1, 10000)).toBe(true)
        expect(shouldRetry(timeout, 1, 2000)).toBe(false)
        expect(shouldRetry(timeout, 2, 10000)).toBe(false)
        expect(shouldRetry(timeout, 1, 10000, { attempts: 3 })).toBe(true)
        expect(shouldRetry(timeout, 1, 10000, { attempts: 3, reserveMs: 0 })).toBe(true)

        expect(shouldRetry(empty, 1, 10000, { attempts: 5 })).toBe(true)
        expect(shouldRetry(empty, 2, 10000, { attempts: 5 })).toBe(false)

        expect(shouldRetry(new Error('plain'), 1, 10000)).toBe(false)
        expect(shouldRetry(undefined, 1, 10000)).toBe(false)
        expect(shouldRetry(timeout, 1, Number.NaN)).toBe(false)
        expect(shouldRetry(timeout, 4, 10000)).toBe(false)
    })

    it('RATE_LIMIT 按无抖动下界判断预算', () => {
        const error = voiceError('RATE_LIMIT', { retryAfterMs: 5000 })

        expect(shouldRetry(error, 1, 7001)).toBe(true)
        expect(shouldRetry(error, 1, 7000)).toBe(false)
        expect(shouldRetry(error, 1, 6999)).toBe(false)
        expect(shouldRetry(error, 1, 6000)).toBe(false)
    })
})
