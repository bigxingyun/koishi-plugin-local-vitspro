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

function request(): VoiceRequest {
    const deadline = createDeadline(10_000)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `seg-${counter}`,
        text: '一|二|三|四',
        deadline,
        context: { source: 'service' }
    }
}

function adapter(
    capabilities: Partial<Capabilities>,
    delayMs = 100
): VoiceAdapter & { maxActive: number } {
    let active = 0
    const result: any = {
        id: 'mock',
        definitionId: 'mock',
        label: 'mock',
        capabilities: {
            synthesize: true,
            listVoices: false,
            formats: ['wav'],
            ...capabilities
        } as Capabilities,
        maxActive: 0,
        async synthesize(): Promise<VoiceResult> {
            active += 1
            result.maxActive = Math.max(result.maxActive, active)
            await new Promise((resolve) => setTimeout(resolve, delayMs))
            active -= 1
            return {
                audio: new Uint8Array(buildSilenceWav(50)),
                format: { container: 'wav', durationMs: 50 }
            }
        }
    }
    return result
}

function engine(voiceAdapter: VoiceAdapter, segmentConcurrency: number) {
    return new VoiceEngine({
        logger: {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined
        },
        resolve: () => ({ key: voiceAdapter.id, adapter: voiceAdapter }),
        split: (text) => text.split('|'),
        segmentConcurrency,
        audio: { maxSeconds: 55, oversize: 'text', gapMs: 0 }
    })
}

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('分段并发（config.split.concurrency）', () => {
    it('非 stateful 实例按 concurrency 并发', async () => {
        const mock = adapter({})
        const started = Date.now()
        const outcome = await engine(mock, 2).synthesize(request())
        const elapsed = Date.now() - started

        expect(outcome.kind).toBe('audio')
        expect(mock.maxActive).toBe(2)
        // 4 段、每段 100ms：串行 400ms，并发 2 约 200ms
        expect(elapsed).toBeLessThan(400)
    })

    it('stateful 实例强制串行', async () => {
        const mock = adapter({ stateful: true })
        const outcome = await engine(mock, 4).synthesize(request())
        expect(outcome.kind).toBe('audio')
        expect(mock.maxActive).toBe(1)
    })
})
