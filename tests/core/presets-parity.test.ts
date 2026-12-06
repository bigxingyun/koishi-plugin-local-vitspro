import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { assertDefinition } from '../../src/mapping/definition'
import { compileAdapter } from '../../src/adapters/compiler'
import {
    createStubTransport,
    silentLogger,
    type RecordedTransportCall,
    type TransportResponse
} from '../../src/adapters/host'
import { createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import {
    type JsonObject,
    type VoiceRequest
} from '../../src/protocol/types'
import { buildSilenceWav } from '../../src/audio/wav'

/**
 * 预设 parity：用 `presets/<id>/adapter.json` 复现 0.1.15 的 wire。
 * golden 由 `tests/golden/wire.test.ts` 在 0.1.15 上生成。
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

interface GoldenCall {
    method: string
    url: string
    headers?: Record<string, string>
    body?: unknown
}

interface Golden {
    calls: GoldenCall[]
    result?: { mime?: string }
}

function golden(name: string): Golden {
    return JSON.parse(
        readFileSync(join(here, '..', 'golden', `${name}.json`), 'utf8')
    )
}

function preset(id: string) {
    return assertDefinition(
        JSON.parse(
            readFileSync(join(root, 'presets', id, 'adapter.json'), 'utf8')
        )
    )
}

function audioResponse(seconds = 0.3): TransportResponse {
    return {
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        data: new Uint8Array(buildSilenceWav(seconds * 1000))
    }
}

function request(
    text: string,
    params: JsonObject,
    language?: string,
    ms = 5000
): VoiceRequest {
    const deadline = createDeadline(ms)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `parity-${counter}`,
        text,
        voice: { id: `voice-${counter}`, name: '测试', params },
        language,
        deadline,
        context: { source: 'service' }
    }
}

function bodyOf(body: unknown): unknown {
    if (body instanceof FormData) {
        const out: Record<string, unknown> = {}
        for (const [key, value] of body.entries()) {
            if (typeof value === 'string') out[key] = value
            else out[key] = `<blob>`
        }
        return out
    }
    if (body instanceof URLSearchParams) {
        const out: Record<string, string> = {}
        for (const [key, value] of body.entries()) out[key] = value
        return out
    }
    if (typeof body === 'string') {
        try {
            return JSON.parse(body)
        } catch {
            return body
        }
    }
    return body
}

const MASK = /(?:secret-key|fish-key|gsv-key|Basic dXNlcjpwYXNz|Bearer fish-key|Bearer gsv-key)/g

function mask(value: string): string {
    return value.replace(MASK, '***')
}

function snapshot(calls: RecordedTransportCall[], base: string) {
    return calls.map((call) => ({
        method: call.method,
        url: call.url.replace(base, '{{base}}'),
        headers: Object.fromEntries(
            Object.entries(call.headers).map(([key, value]) => [
                key,
                mask(String(value))
            ])
        ),
        body: bodyOf(call.body)
    }))
}

/**
 * 逐调用对比：method/url 严格；headers 与 body 允许新增可选字段（F05 允许）。
 */
function expectCalls(
    actual: ReturnType<typeof snapshot>,
    expected: GoldenCall[]
) {
    expect(actual).toHaveLength(expected.length)
    expected.forEach((want, index) => {
        const got = actual[index]
        expect(got.method).toBe(want.method)
        expect(got.url).toBe(want.url)
        if (want.headers) {
            for (const [key, value] of Object.entries(want.headers)) {
                expect(got.headers[key]).toBe(value)
            }
        }
        if (want.body !== undefined) {
            expect(got.body).toMatchObject(want.body as object)
        }
    })
}

afterEach(() => {
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('preset parity（对照 0.1.15 golden）', () => {
    it('vits-simple-api：VITS 讲者走 multipart + 双鉴权', async () => {
        const base = 'http://127.0.0.1:23456'
        const { transport, calls } = createStubTransport(() => audioResponse())
        const adapter = compileAdapter({
            definition: preset('vits-simple-api'),
            instanceId: 'vits',
            config: {
                baseUrl: base,
                apiKey: 'secret-key',
                username: 'user',
                password: 'pass'
            },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        const result = await adapter.synthesize(
            request('你好世界', { type: 'VITS', id: 3 }, 'ZH')
        )

        expectCalls(snapshot(calls, base), golden('vits-simple-api').calls)
        expect(result.format.container).toBe('wav')
    })

    it('vits-simple-api：GPT-SOVITS 讲者走 /voice/gpt-sovits 且语言归一', async () => {
        const base = 'http://127.0.0.1:23456'
        const { transport, calls } = createStubTransport(() => audioResponse())
        const adapter = compileAdapter({
            definition: preset('vits-simple-api'),
            instanceId: 'vits',
            config: { baseUrl: base },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        await adapter.synthesize(
            request(
                'テスト',
                {
                    type: 'GPT-SOVITS',
                    id: 0,
                    prompt_text: '参考文本',
                    prompt_lang: 'JP',
                    preset: 'default'
                },
                'JA'
            )
        )

        expectCalls(
            snapshot(calls, base),
            golden('vits-simple-api-gpt').calls
        )
    })

    it('vits-simple-api：拉讲者保留分组与类型', async () => {
        const base = 'http://127.0.0.1:23456'
        const { transport, calls } = createStubTransport(() => ({
            status: 200,
            headers: {},
            data: {
                VITS: [{ name: '派蒙', id: 0, lang: ['zh', 'ja'] }],
                'HUBERT-VITS': [{ name: '胡伯特', id: 1, lang: ['zh'] }]
            }
        }))
        const adapter = compileAdapter({
            definition: preset('vits-simple-api'),
            instanceId: 'vits',
            config: { baseUrl: base },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        const voices = await adapter.listVoices!()

        expect(calls[0].method).toBe('GET')
        expect(calls[0].url).toBe(`${base}/voice/speakers`)
        expect(voices.map((voice) => voice.name)).toEqual(['派蒙', '胡伯特'])
        expect(voices[0].params).toMatchObject({ type: 'VITS', id: 0 })
        expect(voices[1].params).toMatchObject({ type: 'HUBERT-VITS' })
        expect(voices[0].languages).toEqual(['ZH', 'JA'])
    })

    it('gpt-sovits-v2：切模 + /tts 字段与默认值', async () => {
        const base = 'http://127.0.0.1:9880'
        const { transport, calls } = createStubTransport((call) =>
            call.url.includes('/tts')
                ? audioResponse()
                : { status: 200, headers: {}, data: { message: 'success' } }
        )
        const adapter = compileAdapter({
            definition: preset('gpt-sovits-v2'),
            instanceId: 'gpt',
            config: { baseUrl: base },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        const first = request(
            '今日はいい天気ですね',
            {
                sovits_weights: 'SoVITS_weights_v2/y.pth',
                gpt_weights: 'GPT_SoVITS/pretrained/x.ckpt',
                ref_audio_path: 'audio/ref.ogg',
                prompt_text: 'ほれ',
                prompt_lang: 'JP',
                speed: 1.1,
                media_type: 'wav',
                text_split_method: 'cut5',
                batch_size: 1
            },
            'JA'
        )
        await adapter.prepare!(first)
        const result = await adapter.synthesize(first)

        const snap = snapshot(calls, base)
        expectCalls(snap, golden('gpt-sovits-v2').calls)
        expect(result.format.container).toBe('wav')

        // 第二次同档：只发 /tts，不再切模
        calls.length = 0
        const second = request(
            '再来一次',
            {
                sovits_weights: 'SoVITS_weights_v2/y.pth',
                gpt_weights: 'GPT_SoVITS/pretrained/x.ckpt',
                ref_audio_path: 'audio/ref.ogg',
                prompt_text: 'ほれ',
                prompt_lang: 'JP'
            },
            'JA'
        )
        await adapter.prepare!(second)
        await adapter.synthesize(second)
        expect(calls.map((call) => call.url)).toEqual([`${base}/tts`])
    })

    it('gsv-api：角色/情绪/格式与鉴权头', async () => {
        const base = 'http://127.0.0.1:9880'
        const { transport, calls } = createStubTransport((call) =>
            call.url.endsWith('/v1/speakers')
                ? {
                      status: 200,
                      headers: {},
                      data: {
                          data: [
                              {
                                  id: 'spk-1',
                                  name: '银狼',
                                  emotions: ['开心', '生气'],
                                  default_emotion: '开心',
                                  languages: ['zh'],
                                  enabled: true
                              },
                              { id: 'spk-2', name: '停用', enabled: false }
                          ]
                      }
                  }
                : audioResponse()
        )
        const adapter = compileAdapter({
            definition: preset('gsv-api'),
            instanceId: 'gsv',
            config: { baseUrl: base, apiKey: 'gsv-key', authMode: 'both' },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        const voices = await adapter.listVoices!()
        await adapter.synthesize(
            request('早上好', { id: 'spk-1', emotion: '生气' }, 'ZH')
        )

        const speak = calls.find((call) =>
            call.url.endsWith('/v1/audio/speech')
        )
        expect(speak).toBeTruthy()
        expect(bodyOf(speak!.body)).toMatchObject(
            golden('gsv-api').calls[1].body as object
        )
        expect(speak!.headers['Authorization']).toBe('Bearer gsv-key')

        expect(voices.map((voice) => voice.name)).toEqual(['银狼'])
        expect(voices[0].params).toMatchObject({
            id: 'spk-1',
            emotions: ['开心', '生气']
        })
    })

    it('fish-audio：Bearer + JSON 默认值', async () => {
        const base = 'https://api.fish.audio'
        const { transport, calls } = createStubTransport(() => audioResponse())
        const adapter = compileAdapter({
            definition: preset('fish-audio'),
            instanceId: 'fish',
            config: { apiKey: 'fish-key' },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        await adapter.synthesize(
            request('你好', {
                reference_id: 'ref-123',
                format: 'mp3',
                chunk_length: 200
            })
        )

        expectCalls(snapshot(calls, base), golden('fish-audio').calls)
    })

    it('gpt-sovits-v1：GET 查询参数', async () => {
        const base = 'http://127.0.0.1:9880'
        const { transport, calls } = createStubTransport(() => audioResponse())
        const adapter = compileAdapter({
            definition: preset('gpt-sovits-v1'),
            instanceId: 'gptv1',
            config: { baseUrl: base },
            host: {
                transport,
                logger: silentLogger,
                version: '0.2.0',
                now: Date.now
            }
        })

        await adapter.synthesize(
            request(
                '你好',
                {
                    ref_audio_path: 'refs/a.wav',
                    prompt_text: '你好呀',
                    prompt_lang: 'zh'
                },
                'ZH'
            )
        )

        expect(calls[0].method).toBe('GET')
        const url = new URL(calls[0].url)
        expect(url.searchParams.get('refer_wav_path')).toBe('refs/a.wav')
        expect(url.searchParams.get('text')).toBe('你好')
        expect(url.searchParams.get('prompt_language')).toBe('zh')
        expect(url.searchParams.get('text_language')).toBe('zh')
        expect(url.searchParams.get('top_k')).toBe('15')
    })

    it('六个预设都能通过定义校验', () => {
        const ids = [
            'vits-simple-api',
            'gsv-api',
            'fish-audio',
            'gpt-sovits-v1',
            'gpt-sovits-v2'
        ]
        for (const id of ids) expect(preset(id).id).toBe(id)
    })
})
