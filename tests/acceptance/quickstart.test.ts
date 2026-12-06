import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { defaultConfig } from '../../src/runtime/config'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

/** D01：按 docs/quickstart.md 原样抄一份配置，验证文档可运行（作者验证） */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

const DEFINITION = {
    protocol: 'svp/1',
    id: 'demo-tts',
    label: '我的 TTS',
    capabilities: { synthesize: true, listVoices: false, formats: ['mp3'] },
    requires: ['baseUrl'],
    connection: {
        baseUrl: '{{ config.baseUrl }}',
        auth: { type: 'bearer', token: '{{ config.apiKey }}' }
    },
    synthesize: {
        method: 'POST',
        path: '/v1/audio/speech',
        body: {
            model: "{{ config.model | default('tts-1') }}",
            input: '{{ text }}',
            voice: "{{ params.id | default('alloy') }}",
            response_format: "{{ config.format | default('mp3') }}"
        },
        response: { mode: 'audio' }
    },
    errors: {
        byStatus: { '401': 'AUTH', '429': 'RATE_LIMIT', '5xx': 'SERVER' },
        retryable: ['TIMEOUT', 'CONNECT', 'SERVER', 'RATE_LIMIT']
    }
}

const CONFIG = `
adapter: demo-tts
label: 演示 TTS
enabled: true
config:
  baseUrl: http://127.0.0.1:8000
  apiKey: my-key
  model: tts-1
voices:
  - name: 默认
    id: alloy
    languages: [ZH]
    params:
      id: alloy
`

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('D01 quickstart 示例', () => {
    it('文档里的 adapter.json + config.yml 可直接合成', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'vits-quickstart-'))
        dirs.push(dir)
        mkdirSync(join(dir, 'demo'), { recursive: true })
        writeFileSync(
            join(dir, 'demo', 'adapter.json'),
            JSON.stringify(DEFINITION, null, 2),
            'utf8'
        )
        writeFileSync(join(dir, 'demo', 'config.yml'), CONFIG, 'utf8')

        const calls: any[] = []
        const { transport } = createStubTransport((call) => {
            calls.push(call)
            return {
                status: 200,
                headers: { 'content-type': 'audio/mpeg' },
                data: new Uint8Array(buildSilenceWav(120))
            }
        })

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, logger: silentLogger, transport }
        )
        runtime.start()

        expect(runtime.instances()[0].status).toBe('active')
        const entry = runtime.voiceEntries()[0]
        expect(entry.key).toBe('演示 TTS/默认_ZH')

        const result = await runtime.synthesize({
            text: '你好，这是一条测试语音。',
            speaker: entry.key,
            source: 'service'
        })

        expect(result.outcome.kind).toBe('audio')
        expect(calls[0].url).toBe('http://127.0.0.1:8000/v1/audio/speech')
        expect(calls[0].headers.Authorization).toBe('Bearer my-key')
        const body = JSON.parse(String(calls[0].body))
        expect(body).toMatchObject({
            model: 'tts-1',
            input: '你好，这是一条测试语音。',
            voice: 'alloy'
        })
        await runtime.dispose()
    })
})
