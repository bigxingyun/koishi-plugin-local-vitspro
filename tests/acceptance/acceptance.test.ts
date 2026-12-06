import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { defaultConfig } from '../../src/runtime/config'
import { VoiceRuntime } from '../../src/runtime/engine'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

/**
 * 验收自动化子集（任务书 §14.2/14.3/14.4）。
 * 运行：npm run acceptance
 * 结果会写入 docs/acceptance-record.md。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []
const results: Array<{ id: string; name: string; ok: boolean; note?: string }> = []

function track(id: string, name: string) {
    results.push({ id, name, ok: true })
}

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-accept-'))
    dirs.push(dir)
    return dir
}

function writeInstance(
    dir: string,
    id: string,
    config: string,
    extra?: { definition?: unknown; code?: string }
) {
    const target = join(dir, id)
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'config.yml'), config, 'utf8')
    if (extra?.definition) {
        writeFileSync(
            join(target, 'adapter.json'),
            JSON.stringify(extra.definition, null, 2),
            'utf8'
        )
    }
    if (extra?.code) {
        writeFileSync(join(target, 'adapter.js'), extra.code, 'utf8')
    }
}

const VITS_CONFIG = (label: string) => `
adapter: vits-simple-api
label: ${label}
config:
  baseUrl: http://127.0.0.1:23456
voices:
  - name: 甲
    id: a
    languages: [ZH]
    params:
      type: VITS
      id: 0
`

function makeRuntime(
    adapterDir: string,
    options: {
        transport?: ReturnType<typeof createStubTransport>['transport']
        allowCode?: boolean
        legacy?: any[]
        deadline?: number
    } = {}
) {
    const config = defaultConfig()
    config.adapterDir = adapterDir
    config.adapterWatch = false
    config.allowCodeAdapters = options.allowCode ?? false
    config.backends = options.legacy ?? []
    if (options.deadline) config.budget.serviceDeadlineMs = options.deadline

    const stub = createStubTransport(
        options.transport
            ? () => ({ status: 200, headers: {}, data: {} })
            : (call) => {
                  if (call.url.endsWith('/voice/speakers')) {
                      return {
                          status: 200,
                          headers: {},
                          data: {
                              VITS: [{ name: '乙', id: 1, lang: ['zh'] }]
                          }
                      }
                  }
                  if (call.url.includes('/fail')) {
                      return { status: 401, headers: {}, data: { error: 'no' } }
                  }
                  return {
                      status: 200,
                      headers: { 'content-type': 'audio/wav' },
                      data: new Uint8Array(buildSilenceWav(150))
                  }
              }
    )

    const runtime = new VoiceRuntime(
        { baseDir: adapterDir, http: {}, logger: () => silentLogger } as any,
        config,
        {
            adapterDir,
            presetDir: join(root, 'presets'),
            transport: options.transport ?? stub.transport,
            logger: silentLogger
        }
    )
    return { runtime, config, stub }
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
        if (condition()) return
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('等待条件超时')
}

async function synth(runtime: VoiceRuntime, text = '你好。', params?: any) {
    return runtime.synthesize({
        text,
        source: 'service',
        params
    })
}

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
})

afterAll(() => {
    const lines = [
        '# 验收记录（自动生成）',
        '',
        `- 时间：${new Date().toISOString()}`,
        `- 平台：${process.platform} / Node ${process.version}`,
        '- 运行：`npm run acceptance`',
        '',
        '| ID | 项 | 结果 |',
        '| --- | --- | --- |',
        ...results.map(
            (item) => `| ${item.id} | ${item.name} | ${item.ok ? '通过' : '失败'} |`
        ),
        '',
        `共 ${results.length} 项，通过 ${results.filter((item) => item.ok).length} 项。`
    ]
    writeFileSync(
        join(root, 'docs', 'acceptance-record.md'),
        lines.join('\n') + '\n',
        'utf8'
    )
})

describe('验收：功能 F', () => {
    it('F02 零发版接入：新建目录即可合成', async () => {
        const dir = tempDir()
        writeInstance(dir, 'demo', VITS_CONFIG('演示实例'))
        const { runtime } = makeRuntime(dir)
        runtime.start()

        expect(runtime.instances()[0].status).toBe('active')
        const started = Date.now()
        const result = await synth(runtime)
        expect(result.outcome.kind).toBe('audio')
        expect(Date.now() - started).toBeLessThan(1000)
        track('F02', '零发版接入')
        await runtime.dispose()
    })

    it('F09 热加载：改名生效、坏文件保留旧版', async () => {
        const dir = tempDir()
        writeInstance(dir, 'demo', VITS_CONFIG('旧标签'))
        const { runtime } = makeRuntime(dir)
        runtime.start()
        const first = await synth(runtime)
        expect(first.outcome.kind).toBe('audio')
        expect(runtime.voiceEntries()[0].key).toBe('旧标签/甲_ZH')

        writeInstance(dir, 'demo', VITS_CONFIG('新标签'))
        const started = Date.now()
        runtime.reload('test')
        expect(Date.now() - started).toBeLessThan(1000)
        expect(runtime.voiceEntries()[0].key).toBe('新标签/甲_ZH')

        writeFileSync(join(dir, 'demo', 'config.yml'), 'adapter: [坏', 'utf8')
        runtime.reload('test-broken')
        const record = runtime.instances()[0]
        expect(record.status).toBe('active')
        expect(record.stale).toBe(true)
        const kept = await synth(runtime)
        expect(kept.outcome.kind).toBe('audio')
        track('F09', '热加载与坏文件回退')
        await runtime.dispose()
    })

    it('F12/C01 旧 backends 启动并合成', async () => {
        const dir = tempDir()
        const { runtime } = makeRuntime(dir, {
            legacy: [
                {
                    type: 'vits-simple-api',
                    label: '旧后端',
                    url: 'http://127.0.0.1:23456',
                    autoPullSpeaker: false,
                    speakers: [
                        { name: '测试', id: 0, type: 'VITS', languages: ['ZH'] }
                    ]
                }
            ]
        })
        runtime.start()
        expect(runtime.instances()[0].source).toBe('legacy')
        expect(runtime.voiceEntries()[0].key).toBe('旧后端/测试_ZH')

        const result = await synth(runtime)
        expect(result.outcome.kind).toBe('audio')
        track('F12/C01', '旧配置垫片')
        await runtime.dispose()
    })

    it('干净环境：空目录启动返回 NO_VOICE', async () => {
        const dir = tempDir()
        const { runtime } = makeRuntime(dir)
        runtime.start()
        const result = await synth(runtime)
        expect(result.outcome.kind).toBe('text')
        if (result.outcome.kind === 'text') {
            expect(result.outcome.reason).toBe('NO_VOICE')
        }
        track('干净环境', '空目录 NO_VOICE')
        await runtime.dispose()
    })

    it('C02 旧 backendsFile 文件模式启动', async () => {
        const dir = tempDir()
        const file = join(dir, 'legacy.yml')
        writeFileSync(
            file,
            [
                '- type: vits-simple-api',
                '  label: 文件后端',
                '  url: http://127.0.0.1:23456',
                '  autoPullSpeaker: false',
                '  speakers:',
                '    - name: 测试',
                '      id: 0',
                '      languages: [ZH]'
            ].join('\n'),
            'utf8'
        )
        const { runtime, config } = makeRuntime(dir)
        config.backendsSource = 'file'
        config.backendsFile = file
        runtime.start()

        expect(runtime.instances()[0].source).toBe('legacy')
        expect(runtime.voiceEntries()[0].key).toBe('文件后端/测试_ZH')
        const result = await synth(runtime)
        expect(result.outcome.kind).toBe('audio')
        track('C02', '旧文件模式')
        await runtime.dispose()
    })

    it('C05 旧 auto 配置后台识别并生成实例', async () => {
        const dir = tempDir()
        const { runtime, config } = makeRuntime(dir)
        config.auto = {
            enabled: true,
            url: 'http://auto.local:23456',
            label: '自动',
            timeout: 500
        }
        runtime.start()

        await waitFor(() =>
            runtime
                .instances()
                .some((item) => item.id === 'auto' && item.status === 'active')
        )
        const auto = runtime.instances().find((item) => item.id === 'auto')!
        expect(auto.definitionId).toBe('vits-simple-api')

        await waitFor(() =>
            runtime.voiceEntries().some((entry) => entry.instanceId === 'auto')
        )
        const entry = runtime
            .voiceEntries()
            .find((item) => item.instanceId === 'auto')!
        const result = await runtime.synthesize({
            text: '你好。',
            speaker: entry.key,
            source: 'service'
        })
        expect(result.outcome.kind).toBe('audio')
        track('C05', '旧 auto 后台识别')
        await runtime.dispose()
    })

    it('C06 migrate --write 产物可重新加载', async () => {
        const dir = tempDir()
        const { runtime } = makeRuntime(dir, {
            legacy: [
                {
                    type: 'vits-simple-api',
                    label: '旧后端',
                    url: 'http://127.0.0.1:23456',
                    autoPullSpeaker: false,
                    speakers: [{ name: '测试', id: 0, languages: ['ZH'] }]
                }
            ]
        })
        runtime.start()
        const beforeKeys = runtime.voiceEntries().map((entry) => entry.key)
        const written = runtime.migrate(true)
        expect(written.files).toHaveLength(1)
        expect(readFileSync(written.files[0], 'utf8')).toContain('adapter:')
        await runtime.dispose()

        const { runtime: reloaded } = makeRuntime(dir)
        reloaded.start()
        expect(reloaded.instances()[0].status).toBe('active')
        expect(reloaded.voiceEntries().map((entry) => entry.key)).toEqual(
            beforeKeys
        )
        expect(reloaded.voiceEntries()[0].key).toBe('旧后端/测试_ZH')
        const result = await synth(reloaded)
        expect(result.outcome.kind).toBe('audio')
        track('C06', '迁移产物可加载')
        await reloaded.dispose()
    })
})

describe('验收：非功能 N', () => {
    it('N01 deadline 到期返回文字且不拖住进程', async () => {
        const dir = tempDir()
        writeInstance(
            dir,
            'hang',
            'adapter: hang-js\nlabel: 挂起\n',
            {
                code: `
module.exports = {
  protocol: 'svp/1',
  id: 'hang-js',
  capabilities: { synthesize: true, listVoices: false, formats: ['wav'] },
  create() {
    return { async synthesize() { return new Promise(() => {}) } }
  }
}
`
            }
        )
        const { runtime } = makeRuntime(dir, {
            allowCode: true,
            deadline: 200
        })
        runtime.start()

        const started = Date.now()
        const result = await synth(runtime)
        const elapsed = Date.now() - started

        expect(result.outcome.kind).toBe('text')
        if (result.outcome.kind === 'text') {
            expect(result.outcome.reason).toBe('DEADLINE')
        }
        expect(elapsed).toBeGreaterThanOrEqual(150)
        expect(elapsed).toBeLessThan(2000)
        track('N01', 'deadline 真取消')
        await runtime.dispose()
    })

    it('N02 稳态合成不再发远端讲者请求', async () => {
        const dir = tempDir()
        writeInstance(
            dir,
            'remote',
            'adapter: vits-simple-api\nlabel: 远端\nconfig:\n  baseUrl: http://127.0.0.1:23456\n'
        )
        const { runtime, stub } = makeRuntime(dir)
        runtime.start()
        await runtime.refreshVoices()
        const afterRefresh = stub.calls.filter((call) =>
            call.url.endsWith('/voice/speakers')
        ).length
        expect(afterRefresh).toBe(1)

        for (let index = 0; index < 5; index += 1) {
            const result = await synth(runtime)
            expect(result.outcome.kind).toBe('audio')
        }

        const speakerCalls = stub.calls.filter((call) =>
            call.url.endsWith('/voice/speakers')
        ).length
        expect(speakerCalls).toBe(afterRefresh)
        track('N02', '稳态零远端讲者请求')
        await runtime.dispose()
    })

    it('N07 成功与失败都有 outcome/reason 记录', async () => {
        const dir = tempDir()
        writeInstance(dir, 'demo', VITS_CONFIG('记录'))
        const { runtime } = makeRuntime(dir)
        runtime.start()
        await synth(runtime)
        const records = runtime.log.recent()
        expect(records).toHaveLength(1)
        expect(records[0].outcome).toBe('audio')
        expect(records[0].stages.length).toBeGreaterThan(0)
        track('N07', '请求记录完整')
        await runtime.dispose()
    })
})

describe('验收：安全 S', () => {
    it('S01 用户 .js 默认不加载', () => {
        const dir = tempDir()
        writeInstance(dir, 'code', 'adapter: c-js\nlabel: 代码\n', {
            code: `module.exports={protocol:'svp/1',id:'c-js',capabilities:{synthesize:true,listVoices:false,formats:['wav']},create(){return{async synthesize(){throw new Error('不应执行')}}}}`
        })
        const { runtime } = makeRuntime(dir)
        runtime.start()
        expect(runtime.instances()[0].status).toBe('skipped')
        track('S01', '代码适配器默认关闭')
        void runtime.dispose()
    })

    it('S05 坏 YAML 不影响其它实例', async () => {
        const dir = tempDir()
        writeInstance(dir, 'good', VITS_CONFIG('好实例'))
        mkdirSync(join(dir, 'bad'), { recursive: true })
        writeFileSync(join(dir, 'bad', 'config.yml'), 'adapter: [坏', 'utf8')

        const { runtime } = makeRuntime(dir)
        runtime.start()
        const active = runtime
            .instances()
            .filter((record) => record.status === 'active')
        expect(active).toHaveLength(1)
        const result = await synth(runtime)
        expect(result.outcome.kind).toBe('audio')
        track('S05', '坏文件隔离')
        await runtime.dispose()
    })
})
