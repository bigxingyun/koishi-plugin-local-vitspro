import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { RuntimePipeline } from '../../src/runtime/facade'
import { defaultConfig } from '../../src/runtime/config'
import { silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-deliver-'))
    dirs.push(dir)
    return dir
}

const CODE = `
module.exports = {
  protocol: 'svp/1',
  id: 'long-js',
  capabilities: { synthesize: true, listVoices: false, formats: ['wav'] },
  create() {
    return {
      async synthesize() {
        // 每段 30s，两段超过 55s
        const frames = 16000 * 30
        const data = Buffer.alloc(frames * 2)
        const header = Buffer.alloc(44)
        header.write('RIFF', 0, 'ascii')
        header.writeUInt32LE(36 + data.length, 4)
        header.write('WAVE', 8, 'ascii')
        header.write('fmt ', 12, 'ascii')
        header.writeUInt32LE(16, 16)
        header.writeUInt16LE(1, 20)
        header.writeUInt16LE(1, 22)
        header.writeUInt32LE(16000, 24)
        header.writeUInt32LE(32000, 28)
        header.writeUInt16LE(2, 32)
        header.writeUInt16LE(16, 34)
        header.write('data', 36, 'ascii')
        header.writeUInt32LE(data.length, 40)
        return {
          audio: new Uint8Array(Buffer.concat([header, data])),
          format: { container: 'wav', sampleRate: 16000, channels: 1, durationMs: 30000 }
        }
      }
    }
  }
}
`

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('多段音频交付（P3）', () => {
    it('超过上限且 oversize=multi：首段返回、其余 session.send 补发', async () => {
        const dir = tempDir()
        mkdirSync(join(dir, 'long'), { recursive: true })
        writeFileSync(
            join(dir, 'long', 'config.yml'),
            'adapter: long-js\nlabel: 长音频\nvoices:\n  - name: 默认\n    id: d\n    params: {}\n',
            'utf8'
        )
        writeFileSync(join(dir, 'long', 'adapter.js'), CODE, 'utf8')

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        config.allowCodeAdapters = true
        config.audio.oversize = 'multi'
        config.split.mode = 'zh_period'
        config.split.maxSegmentChars = 15

        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, presetDir: join(root, 'presets'), logger: silentLogger }
        )
        runtime.start()

        const pipeline = new RuntimePipeline({
            runtime,
            config,
            logger: silentLogger
        })


        const sent: any[] = []
        const element = await pipeline.synthesize(
            '第一段文字内容足够长一些。第二段文字内容也足够长一些。',
            {
                source: 'service',
                session: {
                    send: async (item: any) => {
                        sent.push(item)
                    }
                }
            }
        )

        expect(element.type).toBe('audio')
        expect(sent).toHaveLength(1)
        expect(sent[0].type).toBe('audio')
        expect(String(sent[0].attrs.src)).toMatch(/^data:audio\/wav;base64,/)
        await runtime.dispose()
    })

    it('未超限时只返回一段，不补发', async () => {
        const dir = tempDir()
        mkdirSync(join(dir, 'long'), { recursive: true })
        writeFileSync(
            join(dir, 'long', 'config.yml'),
            'adapter: long-js\nlabel: 长音频\nvoices:\n  - name: 默认\n    id: d\n    params: {}\n',
            'utf8'
        )
        writeFileSync(join(dir, 'long', 'adapter.js'), CODE, 'utf8')

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        config.allowCodeAdapters = true
        config.audio.maxSeconds = 120
        config.split.mode = 'none'

        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, presetDir: join(root, 'presets'), logger: silentLogger }
        )
        runtime.start()

        const pipeline = new RuntimePipeline({ runtime, config, logger: silentLogger })

        const sent: any[] = []
        const element = await pipeline.synthesize('只有一段。', {
            source: 'service',
            session: { send: async (item: any) => sent.push(item) }
        })

        expect(element.type).toBe('audio')
        expect(sent).toHaveLength(0)
        await runtime.dispose()
    })
})
