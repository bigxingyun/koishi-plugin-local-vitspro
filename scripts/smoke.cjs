const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { Context, h } = require('koishi')
const plugin = require('../lib/index.js')

/**
 * 构建产物冒烟测试（CJS）：真实 Koishi Context + stub http，
 * 覆盖新运行时（SVP/1）的装配、旧配置垫片、指令与 ChatLuna 集成。
 */

let passed = 0

async function check(name, fn) {
    try {
        await fn()
        passed += 1
        console.log(`  ok  ${name}`)
    } catch (error) {
        console.error(`  FAIL ${name}`)
        throw error
    }
}

function silenceWav(seconds = 0.2, sampleRate = 16000) {
    const frames = Math.round(sampleRate * seconds)
    const data = Buffer.alloc(frames * 2)
    const header = Buffer.alloc(44)
    header.write('RIFF', 0, 'ascii')
    header.writeUInt32LE(36 + data.length, 4)
    header.write('WAVE', 8, 'ascii')
    header.write('fmt ', 12, 'ascii')
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(sampleRate, 24)
    header.writeUInt32LE(sampleRate * 2, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36, 'ascii')
    header.writeUInt32LE(data.length, 40)
    return Buffer.concat([header, data])
}

function createHttp() {
    const calls = []
    const speakers = (url) => {
        if (url.endsWith('/voice/speakers')) {
            return { VITS: [{ name: '派蒙', id: 0, lang: ['zh'] }] }
        }
        if (url.endsWith('/v1/speakers')) {
            return {
                data: [
                    {
                        id: 'r1',
                        name: '银狼',
                        enabled: true,
                        languages: ['zh']
                    }
                ]
            }
        }
        return { message: 'success' }
    }

    return {
        calls,
        http: {
            get: async (url, config) => {
                calls.push({ method: 'GET', url, config })
                if (/speakers$/.test(url)) return speakers(url)
                return { message: 'success' }
            },
            post: async (url, body, config) => {
                calls.push({ method: 'POST', url, body, config })
                return silenceWav()
            }
        }
    }
}

function formText(body) {
    if (body && typeof body.get === 'function') return body.get('text')
    if (typeof body === 'string') {
        try {
            return JSON.parse(body).text
        } catch {
            return undefined
        }
    }
    if (body && typeof body === 'object') return body.text
    return undefined
}

function jsonOf(body) {
    if (typeof body === 'string') {
        try {
            return JSON.parse(body)
        } catch {
            return {}
        }
    }
    return body ?? {}
}

const tagged = (text) =>
    `<output><message quote="123"><voice id="1">${text}</voice></message></output>`

const vitsBackend = (overrides = {}) => ({
    type: 'vits-simple-api',
    label: 'stub',
    url: 'http://127.0.0.1:23456',
    autoPullSpeaker: false,
    speakers: [{ name: '测试', id: 0, type: 'VITS', languages: ['ZH'] }],
    ...overrides
})

function baseConfig(backends, extra = {}) {
    return plugin.Config({
        backends,
        adapterDir: 'data/local-vitspro/__none__',
        voices: { startupDelayMs: 50, retryMs: 50 },
        ...extra
    })
}

async function boot(backends, extra) {
    const ctx = new Context()
    const stub = createHttp()
    ctx.set('http', stub.http)
    ctx.plugin(plugin, baseConfig(backends, extra))
    await new Promise((resolve) => setTimeout(resolve, 300))
    return { ctx, stub }
}

async function main() {
    console.log('构建产物冒烟测试（CJS）')

    await check('Config schema 默认值', () => {
        const config = plugin.Config({})
        assert.equal(config.budget.deadlineMs, 45000)
        assert.equal(config.budget.prepareMs, 10000)
        assert.equal(config.audio.maxSeconds, 55)
        assert.equal(config.audio.oversize, 'text')
        assert.equal(config.split.mode, 'zh_period')
        assert.equal(config.degrade.tool, 'error')
        assert.equal(config.degrade.service, 'text')
        assert.equal(config.bench.ladder.length, 3)
        assert.equal(config.chatlunaTool.name, 'vits_say')
        assert.equal(config.chatlunaV2.order, 100)
        assert.equal(config.allowCodeAdapters, false)
    })

    await check('Config schema 保留旧 backends 字段（迁移垫片）', () => {
        const config = plugin.Config({ backends: [vitsBackend()] })
        assert.equal(config.backends.length, 1)
        assert.equal(config.backends[0].label, 'stub')
    })

    const { ctx, stub } = await boot([vitsBackend()])

    await check('注册 vits 服务', () => {
        assert.ok(ctx.vits, 'ctx.vits 未注册')
        assert.equal(typeof ctx.vits.say, 'function')
    })

    await check('注册指令', () => {
        const names = ctx.$commander._commandList.map((command) => command.name)
        for (const name of ['vitspro', 'vitsdebug', 'vitsbench']) {
            assert.ok(names.includes(name), `缺少指令 ${name}`)
        }
    })

    await check('say() 解包标签并返回音频元素', async () => {
        const text = '今天天气不错，我们出去走走吧。'
        const element = await ctx.vits.say({
            input: tagged(text),
            speaker_id: 0,
            session: { send: async () => undefined }
        })

        assert.equal(element.type, 'audio')
        assert.match(String(element.attrs.src), /^data:.*;base64,/)

        const normalized = h.normalize([element])
        assert.equal(normalized[0]?.type, 'audio', 'say() 返回的元素无法被 satori 接受')
        assert.ok(element.toString().includes('audio'))

        const post = stub.calls.filter((call) => call.method === 'POST')
        assert.ok(post.length > 0, '没有发出合成请求')
        assert.equal(String(formText(post[post.length - 1].body)), text)
    })

    await check('拉到的讲者注册为控制台动态选项', () => {
        const schema = ctx.schema.get('speaker')
        assert.ok(schema, 'speaker 动态 schema 未注册')
        assert.equal(schema('stub/测试_ZH'), 'stub/测试_ZH')
    })

    await check('工具路径太短抛 VitsDegradeError', async () => {
        await assert.rejects(
            ctx.vits.say({ input: tagged('嗯'), session: {} }),
            (error) =>
                error.name === 'VitsDegradeError' && error.code === 'TOO_SHORT'
        )
    })

    await check('服务路径降级为文字而不是抛错', async () => {
        const long = '测'.repeat(2100)
        const element = await ctx.vits.say({
            input: long,
            speaker_id: 0,
            session: { send: async () => undefined }
        })
        assert.equal(element.type, 'text')
        assert.equal(element.attrs.content.length, 2100)
    })

    await check('关闭语音后返回文字', async () => {
        ctx.vits.pipeline.setEnabled(false)
        const element = await ctx.vits.say({
            input: '你好。',
            speaker_id: 0,
            session: { send: async () => undefined }
        })
        assert.equal(element.type, 'text')
        ctx.vits.pipeline.setEnabled(true)
    })

    await check('ChatLuna v2：voice 服务出现后注册处理器', async () => {
        const v2 = new Context()
        v2.set('http', createHttp().http)
        v2.plugin(plugin, baseConfig([vitsBackend()]))
        await new Promise((resolve) => setTimeout(resolve, 300))
        await v2.vits.pipeline.refreshVoices()

        const registered = []
        v2.set('voice', {
            handler(handler, options) {
                registered.push({ handler, options })
                return () => undefined
            }
        })
        await new Promise((resolve) => setTimeout(resolve, 100))

        assert.equal(registered.length, 1, 'voice 处理器未注册')
        assert.equal(registered[0].options.order, 100)
        assert.match(String(registered[0].options.prompt()), /stub\/测试_ZH/)

        const fragment = await registered[0].handler(
            { text: '你好。', attrs: {}, session: {} },
            async () => []
        )
        assert.equal(fragment.length, 1)
        assert.equal(fragment[0].type, 'audio')
        assert.equal(h.normalize(fragment).length, 1)
    })

    await check('vitsbench 长度阶梯产出报告', async () => {
        const reports = await ctx.vits.pipeline.bench('stub', undefined, 1)
        assert.equal(reports.length, 1)
        assert.deepEqual(
            reports[0].points.map((point) => point.chars),
            [6, 12, 24]
        )
        assert.ok(reports[0].points.every((point) => point.samples === 1))
        assert.ok(reports[0].suggestedTimeout > 0)
    })

    await check('状态输出包含后端信息', async () => {
        const status = await ctx.vits.pipeline.status()
        assert.equal(status.length, 1)
        assert.equal(status[0].speakers, 1)
        assert.match(status[0].state, /closed|half-open|open/)
    })

    await check('后端晚于 Koishi 启动：讲者列表能补拉', async () => {
        const late = new Context()
        let online = false
        const speakerCalls = []

        late.set('http', {
            get: async (url) => {
                if (!url.endsWith('/voice/speakers')) return {}
                speakerCalls.push(url)
                if (!online) {
                    const error = new Error('connect refused')
                    error.code = 'ECONNREFUSED'
                    throw error
                }
                return { VITS: [{ name: '派蒙', id: 0, lang: ['zh'] }] }
            },
            post: async () => silenceWav()
        })

        late.plugin(
            plugin,
            baseConfig([
                {
                    type: 'vits-simple-api',
                    label: 'late',
                    url: 'http://127.0.0.1:1',
                    autoPullSpeaker: true,
                    speakers: []
                }
            ])
        )

        await new Promise((resolve) => setTimeout(resolve, 300))

        assert.equal(
            late.vits.pipeline.needsRefresh(),
            true,
            '空讲者列表必须标记为待重试'
        )
        assert.equal(late.vits.pipeline.getVoices().length, 0)

        online = true
        const voices = await late.vits.pipeline.refreshVoices()

        assert.equal(voices.length, 1)
        assert.equal(voices[0].key, 'late/派蒙_ZH')
        assert.equal(late.vits.pipeline.needsRefresh(), false)
        assert.ok(speakerCalls.length >= 1)
    })

    await check('vitsdebug probe 返回诊断信息', async () => {
        const probes = await ctx.vits.pipeline.probe()
        assert.equal(probes.length, 1)
        assert.equal(probes[0].count, 1)
        assert.equal(probes[0].ok, true)
    })

    await check('GPT-SoVITS 后端走 /tts 并返回音频', async () => {
        const gsv = new Context()
        const gsvCalls = []
        gsv.set('http', {
            get: async (url) => {
                gsvCalls.push({ method: 'GET', url })
                return { message: 'success' }
            },
            post: async (url, body) => {
                gsvCalls.push({ method: 'POST', url, body })
                return silenceWav()
            }
        })
        gsv.plugin(
            plugin,
            baseConfig([
                {
                    type: 'GPT-SoVITS2',
                    label: 'gsv',
                    url: 'http://127.0.0.1:9880',
                    autoPullSpeaker: false,
                    speakers: [
                        {
                            name: '丛雨',
                            ref_audio_path: 'audio/ref.ogg',
                            prompt_text: 'ほれ',
                            prompt_lang: 'jp',
                            text_lang: 'zh',
                            languages: ['JA']
                        }
                    ]
                }
            ])
        )
        await new Promise((resolve) => setTimeout(resolve, 300))

        const element = await gsv.vits.predict('你好。', {
            source: 'command',
            speaker: 'gsv/丛雨_JA'
        })
        assert.equal(element.type, 'audio')

        const post = gsvCalls.find((call) => call.method === 'POST')
        assert.ok(post, '没有 POST /tts')
        assert.match(post.url, /\/tts$/)
        const payload = jsonOf(post.body)
        assert.equal(payload.ref_audio_path, 'audio/ref.ogg')
        assert.equal(payload.text, '你好。')
    })

    await check('GSV API v1 走 /v1/speakers 与 /v1/audio/speech', async () => {
        const gsv = new Context()
        const gsvCalls = []
        gsv.set('http', {
            get: async (url) => {
                gsvCalls.push({ method: 'GET', url })
                if (url.endsWith('/v1/speakers')) {
                    return {
                        data: [
                            {
                                id: 'r1',
                                name: '银狼',
                                enabled: true,
                                languages: ['zh']
                            }
                        ]
                    }
                }
                return {}
            },
            post: async (url, body) => {
                gsvCalls.push({ method: 'POST', url, body })
                return silenceWav()
            }
        })
        gsv.plugin(
            plugin,
            baseConfig([
                {
                    type: 'gsv-api',
                    label: 'gsv',
                    url: 'http://127.0.0.1:9880',
                    speakers: []
                }
            ])
        )
        await new Promise((resolve) => setTimeout(resolve, 300))

        const voices = await gsv.vits.pipeline.refreshVoices()
        assert.equal(voices.length, 1)

        const element = await gsv.vits.predict('早上好。', {
            source: 'command',
            speaker: 'gsv/银狼_ZH'
        })
        assert.equal(element.type, 'audio')

        const speak = gsvCalls.find((call) =>
            call.url.endsWith('/v1/audio/speech')
        )
        assert.ok(speak, '没有 POST /v1/audio/speech')
        assert.equal(jsonOf(speak.body).speaker, 'r1')
    })

    await check('适配器目录：一目录一实例即可接入', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'vits-smoke-'))
        try {
            const instance = join(dir, 'demo')
            mkdirSync(instance, { recursive: true })
            writeFileSync(
                join(instance, 'config.yml'),
                [
                    'adapter: vits-simple-api',
                    'label: 目录实例',
                    'config:',
                    '  baseUrl: http://127.0.0.1:23456',
                    'voices:',
                    '  - name: 甲',
                    '    id: a',
                    '    languages: [ZH]',
                    '    params:',
                    '      type: VITS',
                    '      id: 0'
                ].join('\n')
            )

            const dirCtx = new Context()
            const dirStub = createHttp()
            dirCtx.set('http', dirStub.http)
            dirCtx.plugin(
                plugin,
                plugin.Config({
                    backends: [],
                    adapterDir: dir,
                    adapterWatch: false,
                    voices: { startupDelayMs: 50, retryMs: 50 }
                })
            )
            await new Promise((resolve) => setTimeout(resolve, 300))

            const records = dirCtx.vits.runtime.instances()
            assert.equal(records.length, 1)
            assert.equal(records[0].status, 'active')
            assert.equal(records[0].source, 'local')

            const element = await dirCtx.vits.predict('你好。', {
                source: 'command',
                speaker: '目录实例/甲_ZH'
            })
            assert.equal(element.type, 'audio')
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    await check('手动后端漏写 type 时按字段推断，不再 0 讲者', async () => {
        const { ctx: inferred } = await boot([
            {
                label: '推断',
                url: 'http://127.0.0.1:23456',
                autoPullSpeaker: true,
                speakers: []
            }
        ])

        const voices = await inferred.vits.pipeline.refreshVoices()
        assert.ok(voices.length >= 1, '推断失败，讲者为空')
        assert.equal(voices[0].key, '推断/派蒙_ZH')
        const records = inferred.vits.runtime.instances()
        assert.equal(records[0].definitionId, 'vits-simple-api')
    })

    console.log(`\n全部通过：${passed} 项`)
}

main().catch((error) => {
    console.error(error)
    process.exit(1)
})
