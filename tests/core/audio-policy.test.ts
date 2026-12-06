import { afterEach, describe, expect, it } from 'vitest'
import { VoiceEngine } from '../../src/engine/orchestrator'
import { createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import { buildSilenceWav } from '../../src/audio/wav'
import type {
    Capabilities,
    VoiceAdapter,
    VoiceRequest,
    VoiceResult
} from '../../src/protocol/types'

const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

function request(text: string, ms = 10_000): VoiceRequest {
    const deadline = createDeadline(ms)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `audio-${counter}`,
        text,
        deadline,
        context: { source: 'service' }
    }
}

function wavAdapter(seconds: number): VoiceAdapter {
    const capabilities: Capabilities = {
        synthesize: true,
        listVoices: false,
        formats: ['wav']
    }
    return {
        id: 'mock',
        definitionId: 'mock',
        label: 'Mock',
        capabilities,
        async synthesize(): Promise<VoiceResult> {
            return {
                audio: new Uint8Array(buildSilenceWav(seconds * 1000)),
                format: {
                    container: 'wav',
                    sampleRate: 16000,
                    channels: 1,
                    durationMs: seconds * 1000
                }
            }
        }
    }
}

function engineFor(adapter: VoiceAdapter, options: {
    maxSeconds?: number
    oversize?: 'text' | 'multi'
    gapMs?: number
} = {}) {
    return new VoiceEngine({
        logger: {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined
        },
        resolve: () => ({ key: adapter.id, adapter }),
        audio: {
            maxSeconds: options.maxSeconds ?? 55,
            oversize: options.oversize ?? 'text',
            gapMs: options.gapMs ?? 0
        },
        split: (text) => text.split('|')
    })
}

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('音频上限策略（P3）', () => {
    it('54s 正常返回音频', async () => {
        const outcome = await engineFor(wavAdapter(54)).synthesize(request('你好'))
        expect(outcome.kind).toBe('audio')
    })

    it('56s 默认转文字，reason=TOO_LONG_AUDIO', async () => {
        const outcome = await engineFor(wavAdapter(56)).synthesize(request('你好'))
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') {
            expect(outcome.reason).toBe('TOO_LONG_AUDIO')
        }
    })

    it('oversize=multi 时超过上限仍返回音频并带多段', async () => {
        const outcome = await engineFor(wavAdapter(56), {
            oversize: 'multi'
        }).synthesize(request('你好'))

        expect(outcome.kind).toBe('audio')
        if (outcome.kind === 'audio') {
            expect(outcome.audio.bytes.length).toBeGreaterThan(0)
        }
    })

    it('两段 30s：默认转文字；multi 策略拆成多条', async () => {
        const adapter = wavAdapter(30)
        const text = await engineFor(adapter).synthesize(request('一|二'))
        expect(text.kind).toBe('text')

        const multi = await engineFor(adapter, { oversize: 'multi' }).synthesize(
            request('一|二')
        )
        expect(multi.kind).toBe('audio')
        if (multi.kind === 'audio') {
            expect(multi.extra?.length).toBe(1)
        }
    })

    it('两段 20s 同参数拼接成一条', async () => {
        const outcome = await engineFor(wavAdapter(20), {
            gapMs: 300
        }).synthesize(request('一|二'))

        expect(outcome.kind).toBe('audio')
        if (outcome.kind === 'audio') {
            expect(outcome.extra).toBeUndefined()
        }
    })
})
