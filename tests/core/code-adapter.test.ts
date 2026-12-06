import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { defaultConfig } from '../../src/runtime/config'
import { silentLogger } from '../../src/adapters/host'

const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-code-'))
    dirs.push(dir)
    return dir
}

function writeInstance(dir: string, id: string, config: string, code?: string) {
    const instance = join(dir, id)
    mkdirSync(instance, { recursive: true })
    writeFileSync(join(instance, 'config.yml'), config, 'utf8')
    if (code) writeFileSync(join(instance, 'adapter.js'), code, 'utf8')
}

function runtime(dir: string, allowCodeAdapters = false) {
    const config = defaultConfig()
    config.adapterDir = dir
    config.allowCodeAdapters = allowCodeAdapters
    config.adapterWatch = false
    return new VoiceRuntime(
        { baseDir: dir, http: {}, logger: () => silentLogger } as any,
        config,
        { adapterDir: dir, logger: silentLogger }
    )
}

const ECHO = `
module.exports = {
  protocol: 'svp/1',
  id: 'echo-js',
  label: '回声',
  capabilities: { synthesize: true, listVoices: false, formats: ['wav'] },
  create({ instanceId, config }) {
    return {
      async synthesize(request) {
        return {
          audio: new Uint8Array([1, 2, 3, 4]),
          format: { container: 'wav' },
          meta: { provider: instanceId, raw: config.tag }
        }
      }
    }
  }
}
`

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('代码适配器', () => {
    it('内置 qq-voice 走 OneBot 动作并返回 sent', async () => {
        const dir = tempDir()
        writeInstance(
            dir,
            'qq',
            [
                'adapter: qq-voice',
                'label: QQ',
                'voices:',
                '  - name: 派蒙',
                '    id: pai',
                '    params:',
                '      characterId: char-1'
            ].join('\n')
        )

        const rt = runtime(dir)
        rt.start()
        expect(rt.instances()[0].status).toBe('active')

        const requests: Array<{ action: string; params: any }> = []
        const outcome = await rt.synthesize({
            text: '你好',
            speaker: 'QQ/派蒙',
            source: 'service',
            session: {
                platform: 'onebot',
                isDirect: false,
                guildId: 'g1',
                onebot: {
                    _request: async (action: string, params: any) => {
                        requests.push({ action, params })
                        return { data: 'ok' }
                    }
                }
            }
        })

        expect(outcome.outcome.kind).toBe('sent')
        expect(requests).toEqual([
            {
                action: 'send_group_ai_record',
                params: { group_id: 'g1', character: 'char-1', text: '你好' }
            }
        ])
        await rt.dispose()
    })

    it('用户目录 .js 默认不加载（skipped）', () => {
        const dir = tempDir()
        writeInstance(dir, 'echo', 'adapter: echo-js\nlabel: 回声\n', ECHO)

        const rt = runtime(dir, false)
        rt.start()
        const record = rt.instances()[0]
        expect(record.status).toBe('skipped')
        expect(record.error).toContain('allowCodeAdapters')
        void rt.dispose()
    })

    it('显式开启后加载并合成', async () => {
        const dir = tempDir()
        writeInstance(
            dir,
            'echo',
            'adapter: echo-js\nlabel: 回声\nconfig:\n  tag: hello\n',
            ECHO
        )

        const rt = runtime(dir, true)
        rt.start()
        const record = rt.instances()[0]
        expect(record.status).toBe('active')
        expect(record.source).toBe('local')
        expect(record.definitionId).toBe('echo-js')

        const result = await rt.synthesize({ text: '你好', source: 'service' })
        expect(result.outcome.kind).toBe('audio')
        if (result.outcome.kind === 'audio') {
            expect(Array.from(result.outcome.audio.bytes)).toEqual([1, 2, 3, 4])
        }
        await rt.dispose()
    })

    it('代码适配器抛错会被规范成 VoiceError', async () => {
        const dir = tempDir()
        writeInstance(
            dir,
            'boom',
            'adapter: boom-js\nlabel: 坏\n',
            `
module.exports = {
  protocol: 'svp/1',
  id: 'boom-js',
  capabilities: { synthesize: true, listVoices: false, formats: ['wav'] },
  create() {
    return {
      async synthesize() {
        throw Object.assign(new Error('坏掉了'), { errorClass: 'BAD_REQUEST' })
      }
    }
  }
}
`
        )

        const rt = runtime(dir, true)
        rt.start()
        const result = await rt.synthesize({ text: '你好', source: 'service' })
        expect(result.outcome.kind).toBe('text')
        if (result.outcome.kind === 'text') {
            expect(result.outcome.reason).toBe('BAD_REQUEST')
        }
        await rt.dispose()
    })
})
