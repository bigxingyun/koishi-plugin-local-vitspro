import { afterAll, describe, expect, it } from 'vitest'
import { Context, h } from 'koishi'
import * as plugin from '../../src/index'
import {
    formatAdapters,
    formatConfig,
    formatLast,
    formatWhy
} from '../../src/commands/debug'
import { VitsDegradeError } from '../../src/runtime/finish'

/**
 * 真实 Koishi Context 集成：服务、指令、ChatLuna v2 处理器、诊断输出。
 * ChatLuna v1 工具需要外部可选依赖（@langchain/core/zod），不在单测里加载。
 */

const contexts: Context[] = []

function silenceWav(seconds = 0.2) {
    const frames = Math.round(16000 * seconds)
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
    return Buffer.concat([header, data])
}

function stubHttp() {
    return {
        get: async (url: string) => {
            if (url.endsWith('/voice/speakers')) {
                return { VITS: [{ name: '派蒙', id: 0, lang: ['zh'] }] }
            }
            return { message: 'success' }
        },
        post: async () => silenceWav()
    }
}

const backends = [
    {
        type: 'vits-simple-api',
        label: 'stub',
        url: 'http://127.0.0.1:23456',
        autoPullSpeaker: false,
        speakers: [{ name: '测试', id: 0, type: 'VITS', languages: ['ZH'] }]
    }
]

async function boot(): Promise<{ ctx: Context; service: any }> {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.set('http', stubHttp())
    ctx.plugin(
        plugin,
        plugin.Config({
            backends,
            adapterDir: 'data/local-vitspro/__none__',
            voices: { startupDelayMs: 20, retryMs: 20 }
        })
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
    return { ctx, service: (ctx as any).vits }
}

const tagged = (text: string) =>
    `<output><message quote="1"><voice id="1">${text}</voice></message></output>`

afterAll(async () => {
    for (const ctx of contexts) {
        ;(ctx as any).stop?.()
    }
})

describe('Koishi 集成', () => {
    it('注册 vits 服务与指令', async () => {
        const { ctx } = await boot()
        expect(ctx.vits).toBeTruthy()
        const names = (ctx as any).$commander._commandList.map(
            (command: any) => command.name
        )
        for (const name of ['vitspro', 'vitsdebug', 'vitsbench']) {
            expect(names).toContain(name)
        }
    })

    it('say 解包标签并返回可被 satori 接受的音频元素', async () => {
        const { ctx } = await boot()
        const element = await ctx.vits.say({
            input: tagged('今天天气不错，我们出去走走吧。'),
            speaker_id: 0,
            session: { send: async () => undefined }
        })

        expect(element.type).toBe('audio')
        expect(String(element.attrs.src)).toMatch(/^data:audio\/wav;base64,/)
        expect(h.normalize([element])[0]?.type).toBe('audio')
    })

    it('工具路径过短抛 VitsDegradeError，服务路径回文字', async () => {
        const { ctx } = await boot()
        await expect(
            ctx.vits.say({ input: tagged('嗯'), session: {} })
        ).rejects.toMatchObject({
            name: 'VitsDegradeError',
            code: 'TOO_SHORT'
        })

        const long = '测'.repeat(2100)
        const element = await ctx.vits.say({
            input: long,
            speaker_id: 0,
            session: {}
        })
        expect(element.type).toBe('text')
        expect(element.attrs.content.length).toBe(2100)
    })

    it('关闭语音后返回文字，重新开启恢复', async () => {
        const { ctx, service } = await boot()
        service.pipeline.setEnabled(false)
        const off = await ctx.vits.say({ input: '你好。', speaker_id: 0 })
        expect(off.type).toBe('text')

        service.pipeline.setEnabled(true)
        const on = await ctx.vits.say({ input: '你好。', speaker_id: 0 })
        expect(on.type).toBe('audio')
    })

    it('ChatLuna v2：voice 处理器注册并返回音频', async () => {
        const { ctx } = await boot()
        await ctx.vits.pipeline.refreshVoices()

        const registered: Array<{ handler: any; options: any }> = []
        ctx.set('voice', {
            handler(handler: any, options: any) {
                registered.push({ handler, options })
                return () => undefined
            }
        } as any)
        await new Promise((resolve) => setTimeout(resolve, 80))

        expect(registered).toHaveLength(1)
        expect(registered[0].options.order).toBe(100)
        expect(String(registered[0].options.prompt())).toContain('stub/测试_ZH')

        const fragment = await registered[0].handler(
            { text: '你好。', attrs: {}, session: {} },
            async () => []
        )
        expect(fragment[0]?.type).toBe('audio')
    })

    it('诊断输出包含实例、配置、请求记录', async () => {
        const { ctx, service } = await boot()
        await ctx.vits.say({ input: '你好。', speaker_id: 0 })

        const adapters = formatAdapters(service)
        expect(adapters).toContain('legacy-1')
        expect(adapters).toContain('active')

        const config = formatConfig(service)
        expect(config).toContain('deadline=45000ms')
        expect(config).toContain('上限 55s')

        const last = formatLast(service, 5)
        expect(last).toContain('audio')

        const why = formatWhy(service)
        expect(why).toContain('结果：audio')
        expect(why).toContain('阶段')
    })
})
