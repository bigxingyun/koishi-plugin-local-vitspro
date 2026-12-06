import { afterEach, describe, expect, it } from 'vitest'
import { VoiceEngine } from '../../src/engine/orchestrator'
import { RequestLog } from '../../src/engine/request-log'
import { createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import { VoiceError } from '../../src/protocol/types'
import { buildSilenceWav } from '../../src/audio/wav'
import type { VoiceAdapter, VoiceRequest } from '../../src/protocol/types'

const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

function request(text: string): VoiceRequest {
    const deadline = createDeadline(5000)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `obs-${counter}`,
        text,
        deadline,
        context: { source: 'service' }
    }
}

function make(log: RequestLog, fail = false) {
    const adapter: VoiceAdapter = {
        id: 'mock',
        definitionId: 'mock',
        label: 'Mock',
        capabilities: {
            synthesize: true,
            listVoices: false,
            formats: ['wav']
        },
        async synthesize() {
            if (fail) {
                throw new VoiceError('401', { errorClass: 'AUTH' })
            }
            return {
                audio: new Uint8Array(buildSilenceWav(100)),
                format: { container: 'wav', durationMs: 100 }
            }
        }
    }

    return new VoiceEngine({
        logger: {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined
        },
        log,
        resolve: () => ({ key: 'mock', adapter })
    })
}

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('请求记录（N07）', () => {
    it('成功与失败都有 outcome 与 reason，且不含文本内容', async () => {
        const log = new RequestLog(10)
        await make(log).synthesize(request('成功文本'))
        await make(log, true).synthesize(request('失败文本'))

        const records = log.recent()
        expect(records).toHaveLength(2)
        expect(records[0].outcome).toBe('audio')
        expect(records[0].reason).toBeUndefined()
        expect(records[1].outcome).toBe('text')
        expect(records[1].reason).toBe('AUTH')
        expect(records[1].errorClass).toBe('AUTH')
        expect(JSON.stringify(records)).not.toContain('失败文本')
        expect(records[0].stages.length).toBeGreaterThan(0)
    })

    it('环形缓冲超过容量丢最旧', async () => {
        const log = new RequestLog(2)
        const engine = make(log)
        const first = request('a')
        const second = request('b')
        const third = request('c')
        await engine.synthesize(first)
        await engine.synthesize(second)
        await engine.synthesize(third)
        expect(log.recent().map((item) => item.id)).toEqual([
            second.id,
            third.id
        ])
    })
})
