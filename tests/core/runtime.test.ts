import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { defaultConfig } from '../../src/runtime/config'
import { VoiceRuntime } from '../../src/runtime/engine'
import {
    createStubTransport,
    silentLogger
} from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-runtime-'))
    dirs.push(dir)
    return dir
}

function writeInstance(
    baseDir: string,
    id: string,
    config: string,
    definition?: unknown
) {
    const dir = join(baseDir, id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.yml'), config, 'utf8')
    if (definition) {
        writeFileSync(
            join(dir, 'adapter.json'),
            JSON.stringify(definition, null, 2),
            'utf8'
        )
    }
}

const CONFIG = (label = '演示', adapter = 'vits-simple-api') => `
adapter: ${adapter}
label: ${label}
enabled: true
config:
  baseUrl: http://127.0.0.1:23456
  apiKey: \${DEMO_KEY}
voices:
  - name: 甲
    id: a
    languages: [ZH]
    params:
      type: VITS
      id: 1
`

function makeRuntime(
    adapterDir: string,
    transport = createStubTransport(() => ({
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        data: new Uint8Array(buildSilenceWav(200))
    })).transport
) {
    const config = defaultConfig()
    config.adapterDir = adapterDir
    config.allowCodeAdapters = true
    const runtime = new VoiceRuntime(
        { baseDir: adapterDir, http: {}, logger: () => silentLogger } as any,
        config,
        {
            adapterDir,
            presetDir: join(root, 'presets'),
            transport,
            logger: silentLogger
        }
    )
    return { runtime, config }
}

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
    delete process.env.DEMO_KEY
})

describe('VoiceRuntime（装载 + 合成 + 热加载）', () => {
    it('从 adapterDir 加载预设实例并合成', async () => {
        process.env.DEMO_KEY = 'demo-secret'
        const base = tempDir()
        writeInstance(base, 'demo', CONFIG())

        const { runtime } = makeRuntime(base)
        runtime.start()

        expect(runtime.instances()).toHaveLength(1)
        expect(runtime.instances()[0].status).toBe('active')
        expect(runtime.voiceEntries()).toHaveLength(1)
        expect(runtime.voiceEntries()[0].key).toBe('演示/甲_ZH')

        const result = await runtime.synthesize({
            text: '你好',
            speaker: '演示/甲_ZH',
            source: 'service'
        })

        expect(result.outcome.kind).toBe('audio')
        expect(result.instanceId).toBe('demo')
        await runtime.dispose()
    })

    it('实例配置里没有 adapter.json 时按预设 id 找定义', async () => {
        const base = tempDir()
        writeInstance(base, 'demo', CONFIG())
        const { runtime } = makeRuntime(base)
        runtime.start()

        const record = runtime.instances()[0]
        expect(record.definitionId).toBe('vits-simple-api')
        expect(record.file).toContain('presets')
        expect(record.file).toContain('vits-simple-api')
        await runtime.dispose()
    })

    it('本地 adapter.json 覆盖同名预设，且参数不透明', async () => {
        const base = tempDir()
        const definition = {
            protocol: 'svp/1',
            id: 'demo-echo',
            label: '本地定义',
            capabilities: {
                synthesize: true,
                listVoices: false,
                formats: ['wav']
            },
            connection: { baseUrl: '{{ config.baseUrl }}' },
            synthesize: {
                method: 'POST',
                path: '/echo',
                body: {
                    text: '{{ text }}',
                    extra: '{{ params.foo }}',
                    emoji: '{{ params.emoji }}'
                },
                response: { mode: 'audio' }
            }
        }
        writeInstance(
            base,
            'demo',
            CONFIG('本地实例', 'demo-echo'),
            definition
        )

        const calls: any[] = []
        const { runtime } = makeRuntime(
            base,
            createStubTransport((call) => {
                calls.push(call)
                return {
                    status: 200,
                    headers: { 'content-type': 'audio/wav' },
                    data: new Uint8Array(buildSilenceWav(100))
                }
            }).transport
        )
        runtime.start()

        const result = await runtime.synthesize({
            text: '你好',
            speaker: '本地实例/甲_ZH',
            source: 'service',
            params: { foo: { bar: 1 }, emoji: '😀' }
        })

        expect(result.outcome.kind).toBe('audio')
        expect(calls[0].url).toContain('/echo')
        expect(JSON.parse(calls[0].body)).toMatchObject({
            text: '你好',
            extra: { bar: 1 },
            emoji: '😀'
        })
        await runtime.dispose()
    })

    it('reload 后旧适配器被 dispose，新讲者生效', async () => {
        const base = tempDir()
        writeInstance(base, 'demo', CONFIG('演示'))
        const { runtime } = makeRuntime(base)
        runtime.start()

        const oldAdapter = runtime.instances()[0].adapter!
        let disposed = 0
        oldAdapter.dispose = async () => {
            disposed += 1
        }

        writeInstance(base, 'demo', CONFIG('演示2'))
        runtime.reload('test')

        expect(disposed).toBe(1)
        expect(runtime.voiceEntries()[0].key).toBe('演示2/甲_ZH')
        await runtime.dispose()
    })

    it('坏实例只标记 invalid，不影响其它实例', async () => {
        const base = tempDir()
        writeInstance(base, 'ok', CONFIG())
        writeInstance(
            base,
            'broken',
            'adapter: not-exist\nlabel: 坏实例\n'
        )

        const { runtime } = makeRuntime(base)
        runtime.start()

        const status = runtime.status()
        expect(status.instances.filter((item) => item.status === 'active')).toHaveLength(1)
        const broken = status.instances.find((item) => item.id === 'broken')
        expect(broken?.status).toBe('invalid')
        expect(broken?.error).toContain('找不到定义')

        const result = await runtime.synthesize({
            text: '你好',
            speaker: '演示/甲_ZH',
            source: 'service'
        })
        expect(result.outcome.kind).toBe('audio')
        await runtime.dispose()
    })

    it('没有可用实例时返回 NO_VOICE', async () => {
        const base = tempDir()
        const { runtime } = makeRuntime(base)
        runtime.start()

        const result = await runtime.synthesize({
            text: '你好',
            source: 'service'
        })
        expect(result.outcome.kind).toBe('text')
        if (result.outcome.kind === 'text') {
            expect(result.outcome.reason).toBe('NO_VOICE')
        }
        await runtime.dispose()
    })
})
