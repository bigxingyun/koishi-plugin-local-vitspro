import { afterEach, describe, expect, it } from 'vitest'
import { abortDeadline, createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import {
    VoiceError,
    type Capabilities,
    type JsonObject,
    type VoiceAdapter,
    type VoiceRequest,
    type VoiceResult
} from '../../src/protocol/types'
import { VoiceEngine, type InstanceHandle } from '../../src/engine/orchestrator'
import { RequestLog } from '../../src/engine/request-log'
import { RequestQueue } from '../../src/engine/queue'
import { CircuitBreaker } from '../../src/engine/breaker'
import { buildSilenceWav } from '../../src/audio/wav'

const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

function request(
    text = '你好',
    ms = 5000,
    voice?: VoiceRequest['voice']
): VoiceRequest {
    const deadline = createDeadline(ms)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `req-${counter}`,
        text,
        voice,
        deadline,
        context: { source: 'service' }
    }
}

function wavResult(seconds = 0.2): VoiceResult {
    const audio = new Uint8Array(buildSilenceWav(seconds * 1000))
    return {
        audio,
        format: {
            container: 'wav',
            sampleRate: 16000,
            channels: 1,
            durationMs: seconds * 1000
        }
    }
}

function makeAdapter(
    overrides: Partial<VoiceAdapter> = {}
): VoiceAdapter & { calls: VoiceRequest[] } {
    const calls: VoiceRequest[] = []
    const adapter = {
        id: 'mock',
        definitionId: 'mock',
        label: 'Mock',
        capabilities: {
            synthesize: true,
            listVoices: false,
            formats: ['wav']
        } as Capabilities,
        async synthesize(req: VoiceRequest) {
            calls.push(req)
            return wavResult()
        },
        ...overrides
    } as VoiceAdapter & { calls: VoiceRequest[] }

    adapter.calls = calls
    return adapter
}

function makeEngine(
    adapter: VoiceAdapter,
    options: Partial<ConstructorParameters<typeof VoiceEngine>[0]> = {}
) {
    const handle: InstanceHandle = { key: adapter.id, adapter }
    return new VoiceEngine({
        logger: {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined
        },
        resolve: () => handle,
        audio: { maxSeconds: 55, oversize: 'text', gapMs: 0 },
        ...options
    })
}

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('VoiceEngine', () => {
    it('正常合成返回 audio Outcome，并记录请求日志', async () => {
        const adapter = makeAdapter()
        const log = new RequestLog()
        const engine = makeEngine(adapter, { log })

        const outcome = await engine.synthesize(request('你好'))

        expect(outcome.kind).toBe('audio')
        if (outcome.kind !== 'audio') return
        expect(outcome.audio.bytes.length).toBeGreaterThan(0)
        expect(outcome.audio.format.container).toBe('wav')
        expect(outcome.sent).toBeFalsy()

        const records = log.last(1)
        expect(records).toHaveLength(1)
        expect(records[0].outcome).toBe('audio')
        expect(records[0].textChars).toBe(2)
    })

    it('F01 参数档完全不透明：不改名、不校验、不丢键', async () => {
        const adapter = makeAdapter()
        const engine = makeEngine(adapter)
        const params: JsonObject = {
            foo: { bar: 1 },
            emoji: '😀',
            nested: [1, '二', null]
        }

        const outcome = await engine.synthesize(
            request('你好', 5000, { id: 'p1', name: '档一', params })
        )

        expect(outcome.kind).toBe('audio')
        expect(adapter.calls[0].voice?.params).toEqual(params)
        expect(adapter.calls[0].voice?.id).toBe('p1')
    })

    it('N01 适配器 hang 住时按 deadline 返回，且 signal 已 abort', async () => {
        const adapter = makeAdapter({
            async synthesize(req: VoiceRequest) {
                return new Promise<VoiceResult>(() => {
                    // 故意不响应 signal，验证引擎兜底
                    void req
                })
            }
        })
        const engine = makeEngine(adapter)
        const req = request('你好', 150)

        const started = Date.now()
        const outcome = await engine.synthesize(req)
        const elapsed = Date.now() - started

        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('DEADLINE')
        expect(elapsed).toBeGreaterThanOrEqual(100)
        expect(elapsed).toBeLessThan(2000)
        expect(req.deadline.signal.aborted).toBe(true)
    })

    it('调用方取消映射为 CANCELLED，不当作后端故障', async () => {
        const adapter = makeAdapter({
            async synthesize() {
                return new Promise<VoiceResult>(() => undefined)
            }
        })
        const engine = makeEngine(adapter)
        const req = request('你好', 5000)

        setTimeout(() => abortDeadline(req.deadline, 'caller'), 20)
        const outcome = await engine.synthesize(req)

        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('CANCELLED')
    })

    it('可重试错误自动重试一次', async () => {
        let attempt = 0
        const adapter = makeAdapter({
            async synthesize() {
                attempt += 1
                if (attempt === 1) {
                    throw new VoiceError('连不上', { errorClass: 'CONNECT' })
                }
                return wavResult()
            }
        })
        const engine = makeEngine(adapter)

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('audio')
        expect(attempt).toBe(2)
    })

    it('鉴权失败不重试，降级为文字', async () => {
        let attempt = 0
        const adapter = makeAdapter({
            async synthesize() {
                attempt += 1
                throw new VoiceError('401', { errorClass: 'AUTH' })
            }
        })
        const engine = makeEngine(adapter)

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('AUTH')
        expect(attempt).toBe(1)
    })

    it('没有可用实例时返回 NO_VOICE', async () => {
        const adapter = makeAdapter()
        const engine = new VoiceEngine({
            logger: {
                debug: () => undefined,
                info: () => undefined,
                warn: () => undefined,
                error: () => undefined
            },
            resolve: () => undefined
        })

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('NO_VOICE')
        expect(adapter.calls).toHaveLength(0)
    })

    it('熔断开闸时快速失败，reason=CIRCUIT_OPEN', async () => {
        const adapter = makeAdapter()
        const breaker = new CircuitBreaker()
        let now = 1_000_000
        for (let index = 0; index < 3; index += 1) {
            breaker.failure(
                'instance:mock',
                new VoiceError('5xx', { errorClass: 'SERVER' }),
                now
            )
            now += 10
        }

        const engine = makeEngine(adapter, { breaker, now: () => now })
        const outcome = await engine.synthesize(request('你好'))

        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('CIRCUIT_OPEN')
        expect(adapter.calls).toHaveLength(0)
    })

    it('prepare 失败直接降级，不进入合成', async () => {
        const adapter = makeAdapter({
            async prepare() {
                throw new VoiceError('切模型失败', {
                    errorClass: 'BAD_REQUEST'
                })
            }
        })
        const engine = makeEngine(adapter)

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('PREPARE_FAILED')
        expect(adapter.calls).toHaveLength(0)
    })

    it('文本超过上限直接 TOO_LONG_TEXT', async () => {
        const adapter = makeAdapter()
        const engine = makeEngine(adapter, { maxTextChars: 5 })

        const outcome = await engine.synthesize(request('一二三四五六'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('TOO_LONG_TEXT')
        expect(adapter.calls).toHaveLength(0)
    })

    it('空文本返回 EMPTY_TEXT 且不调用适配器', async () => {
        const adapter = makeAdapter()
        const engine = makeEngine(adapter)

        const outcome = await engine.synthesize(request('   '))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('EMPTY_TEXT')
        expect(adapter.calls).toHaveLength(0)
    })

    it('队列满时快速失败 QUEUE_FULL', async () => {
        const adapter = makeAdapter()
        const queue = new RequestQueue({
            maxConcurrent: 1,
            perInstance: 1,
            timeoutMs: 1000
        })
        const held = await queue.acquire('mock')
        const engine = makeEngine(adapter, { queue, queueTimeoutMs: 50 })

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('QUEUE_FULL')
        expect(adapter.calls).toHaveLength(0)
        held.release()
    })

    it('适配器自行发送时返回 sent，不再合成音频', async () => {
        const adapter = makeAdapter({
            async synthesize() {
                return {
                    audio: new Uint8Array(0),
                    format: { container: 'pcm' as const },
                    sent: true
                }
            }
        })
        const engine = makeEngine(adapter)

        const outcome = await engine.synthesize(request('你好'))
        expect(outcome.kind).toBe('sent')
    })

    it('stateful 实例整条请求串行', async () => {
        let running = 0
        let maxRunning = 0
        const adapter = makeAdapter({
            async synthesize() {
                running += 1
                maxRunning = Math.max(maxRunning, running)
                await new Promise((resolve) => setTimeout(resolve, 30))
                running -= 1
                return wavResult()
            }
        })
        const engine = makeEngine(adapter, {})
        // 通过 capabilities 声明 stateful
        ;(adapter as any).capabilities = {
            synthesize: true,
            listVoices: false,
            formats: ['wav'],
            stateful: true
        }

        await Promise.all([
            engine.synthesize(request('一', 5000)),
            engine.synthesize(request('二', 5000))
        ])

        expect(maxRunning).toBe(1)
    })

    it('多段恰好失败时返回 ALL_SEGMENTS_FAILED 或错误', async () => {
        const adapter = makeAdapter({
            async synthesize() {
                throw new VoiceError('空', { errorClass: 'EMPTY' })
            }
        })
        const engine = makeEngine(adapter, {
            split: (text) => text.split('|')
        })

        const outcome = await engine.synthesize(request('一|二', 5000))
        expect(outcome.kind === 'error' || outcome.kind === 'text').toBe(true)
    })
})
