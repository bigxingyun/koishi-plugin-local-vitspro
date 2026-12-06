import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { RuntimePipeline } from '../../src/runtime/facade'
import { defaultConfig } from '../../src/runtime/config'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-bench-'))
    dirs.push(dir)
    return dir
}

function instance(dir: string, id: string, label: string, host: string) {
    const target = join(dir, id)
    mkdirSync(target, { recursive: true })
    writeFileSync(
        join(target, 'config.yml'),
        [
            'adapter: vits-simple-api',
            `label: ${label}`,
            'config:',
            `  baseUrl: ${host}`,
            'voices:',
            '  - name: 默认',
            '    id: d',
            '    languages: [ZH]',
            '    params:',
            '      type: VITS',
            '      id: 0'
        ].join('\n'),
        'utf8'
    )
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('vitsbench 实例路由', () => {
    it('不带 -s 时每个实例用自己的讲者，不会全打默认实例', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲', 'http://a.local')
        instance(dir, 'b', '乙', 'http://b.local')

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        config.bench.ladder = [6]
        config.bench.repeat = 1

        const urls: string[] = []
        const { transport } = createStubTransport((call) => {
            urls.push(call.url)
            return {
                status: 200,
                headers: { 'content-type': 'audio/wav' },
                data: new Uint8Array(buildSilenceWav(80))
            }
        })

        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, presetDir: join(root, 'presets'), transport, logger: silentLogger }
        )
        runtime.start()

        const pipeline = new RuntimePipeline({ runtime, config, logger: silentLogger })
        const reports = await pipeline.bench()
        expect(reports.map((item) => item.label).sort()).toEqual(['乙', '甲'])

        expect(urls.some((url) => url.startsWith('http://a.local'))).toBe(true)
        expect(urls.some((url) => url.startsWith('http://b.local'))).toBe(true)

        await runtime.dispose()
    })

    it('带 backend 过滤时只测该实例', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲', 'http://a.local')
        instance(dir, 'b', '乙', 'http://b.local')

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        config.bench.ladder = [6]
        config.bench.repeat = 1

        const urls: string[] = []
        const { transport } = createStubTransport((call) => {
            urls.push(call.url)
            return {
                status: 200,
                headers: { 'content-type': 'audio/wav' },
                data: new Uint8Array(buildSilenceWav(80))
            }
        })
        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, presetDir: join(root, 'presets'), transport, logger: silentLogger }
        )
        runtime.start()

        const pipeline = new RuntimePipeline({ runtime, config, logger: silentLogger })
        const reports = await pipeline.bench('甲')
        expect(reports).toHaveLength(1)
        expect(urls.every((url) => url.startsWith('http://a.local'))).toBe(true)
        await runtime.dispose()
    })
})
