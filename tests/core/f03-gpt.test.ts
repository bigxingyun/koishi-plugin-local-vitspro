import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { assertDefinition } from '../../src/mapping/definition'
import { compileAdapter } from '../../src/adapters/compiler'
import {
    createStubTransport,
    silentLogger
} from '../../src/adapters/host'
import { createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import type { JsonObject, VoiceRequest } from '../../src/protocol/types'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

function request(params: JsonObject, text = '你好'): VoiceRequest {
    const deadline = createDeadline(5000)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `f03-${counter}`,
        text,
        voice: { id: 'v', name: 'v', params },
        language: 'ZH',
        deadline,
        context: { source: 'service' }
    }
}

function setup() {
    const definition = assertDefinition(
        JSON.parse(
            readFileSync(
                join(root, 'presets', 'gpt-sovits-v2', 'adapter.json'),
                'utf8'
            )
        )
    )
    const paths: string[] = []
    const { transport } = createStubTransport((call) => {
        paths.push(new URL(call.url).pathname)
        if (call.url.endsWith('/tts')) {
            return {
                status: 200,
                headers: { 'content-type': 'audio/wav' },
                data: new Uint8Array(buildSilenceWav(100))
            }
        }
        return { status: 200, headers: {}, data: { message: 'success' } }
    })

    const adapter = compileAdapter({
        definition,
        instanceId: 'gpt',
        config: { baseUrl: 'http://127.0.0.1:9880' },
        host: {
            transport,
            logger: silentLogger,
            version: 'test',
            now: Date.now
        }
    })

    return { adapter, paths }
}

async function run(
    adapter: ReturnType<typeof setup>['adapter'],
    params: JsonObject
) {
    const req = request(params)
    await adapter.prepare!(req)
    await adapter.synthesize(req)
}

const base = (overrides: JsonObject = {}): JsonObject => ({
    sovits_weights: 'SoVITS/a.pth',
    gpt_weights: 'GPT/a.ckpt',
    ref_audio_path: 'refs/a/happy.wav',
    prompt_text: '参考',
    prompt_lang: 'zh',
    ...overrides
})

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('F03 GPT-SoVITS 自动化', () => {
    it('首次切模 + tts；同档再请求只发 tts', async () => {
        const { adapter, paths } = setup()
        await run(adapter, base())
        expect(paths).toEqual([
            '/set_sovits_weights',
            '/set_gpt_weights',
            '/tts'
        ])

        paths.length = 0
        await run(adapter, { ...base(), prompt_text: '换一句' })
        expect(paths).toEqual(['/tts'])
    })

    it('换情绪（参考音频变）只发 tts', async () => {
        const { adapter, paths } = setup()
        await run(adapter, base())
        paths.length = 0

        await run(adapter, {
            ...base(),
            ref_audio_path: 'refs/a/angry.wav'
        })
        expect(paths).toEqual(['/tts'])
    })

    it('换模型重新切两次底模', async () => {
        const { adapter, paths } = setup()
        await run(adapter, base())
        paths.length = 0

        await run(adapter, {
            ...base(),
            sovits_weights: 'SoVITS/b.pth',
            gpt_weights: 'GPT/b.ckpt',
            ref_audio_path: 'refs/b/happy.wav'
        })
        expect(paths).toEqual([
            '/set_sovits_weights',
            '/set_gpt_weights',
            '/tts'
        ])
    })

    it('模型+情绪自动派生路径（无显式 weights）', async () => {
        const { adapter, paths } = setup()
        await run(adapter, {
            model: '银狼',
            emotion: '开心',
            prompt_text: '参考'
        })
        expect(paths).toEqual([
            '/set_sovits_weights',
            '/set_gpt_weights',
            '/tts'
        ])
    })
})
