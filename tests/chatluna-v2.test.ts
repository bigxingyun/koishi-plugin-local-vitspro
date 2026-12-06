import { describe, expect, it, vi } from 'vitest'
import { h } from 'koishi'
import type { Context } from 'koishi'
import { registerChatlunaV2Voice } from '../src/chatluna/voice'
import type { Config } from '../src/config'
import type { VitsProService } from '../src/service'
import { makeConfig, silentLogger } from './helpers'

interface RegisteredHandler {
    handler: (
        request: unknown,
        next: () => Promise<h[]>
    ) => Promise<h[]>
    options?: { order?: number; prompt?: string | (() => string) }
}

function setup(patch: Partial<Config['chatlunaV2']> = {}) {
    const registered: RegisteredHandler[] = []
    const voice = {
        handler(
            handler: RegisteredHandler['handler'],
            options?: RegisteredHandler['options']
        ) {
            registered.push({ handler, options })
            return () => undefined
        }
    }

    const ctx = {
        logger: () => silentLogger,
        inject(deps: string[], callback: (scoped: unknown) => void) {
            if (deps.includes('voice')) callback({ voice })
        }
    } as unknown as Context

    const predict = vi.fn(async () =>
        h.audio('data:audio/wav;base64,AAAA')
    )
    const voices = [
        { key: '测试_ZH', name: '测试', backendLabel: 'test' },
        { key: '银狼', name: '银狼', backendLabel: 'gpt' }
    ]
    const service = {
        predict,
        pipeline: {
            getVoices: () => voices,
            resolveVoice: async (_id: number | undefined, name?: string) =>
                voices.find(
                    (voice) => voice.key === name || voice.name === name
                )
        }
    } as unknown as VitsProService

    const config = makeConfig({
        chatlunaV2: { enabled: true, order: 100, maxChars: 300, ...patch }
    })

    return { ctx, registered, predict, service, config }
}

function promptText(options: RegisteredHandler['options']): string {
    const prompt = options?.prompt
    return typeof prompt === 'function' ? prompt() : String(prompt ?? '')
}

describe('ChatLuna v2 voice 适配', () => {
    it('注册处理器：带 order 与讲者提示', () => {
        const { ctx, registered, service, config } = setup({ order: 120 })
        registerChatlunaV2Voice(ctx, config, service)

        expect(registered).toHaveLength(1)
        expect(registered[0].options?.order).toBe(120)
        expect(promptText(registered[0].options)).toContain('测试_ZH')
        expect(promptText(registered[0].options)).toContain('银狼')
    })

    it('按 <voice speaker> 合成，返回音频元素', async () => {
        const { ctx, registered, predict, service, config } = setup()
        registerChatlunaV2Voice(ctx, config, service)

        const session = { channelId: '1' }
        const fragment = await registered[0].handler(
            { text: ' 你好呀 ', attrs: { speaker: '银狼' }, session },
            async () => []
        )

        expect(predict).toHaveBeenCalledWith('你好呀', {
            speaker: '银狼',
            session,
            source: 'service'
        })
        expect(fragment).toHaveLength(1)
        expect(fragment[0].type).toBe('audio')
    })

    it('voice 属性也能当讲者；认不出来时回到默认讲者', async () => {
        const { ctx, registered, predict, service, config } = setup()
        registerChatlunaV2Voice(ctx, config, service)

        await registered[0].handler(
            { text: '早', attrs: {}, voice: '银狼', session: {} },
            async () => []
        )
        expect(predict).toHaveBeenLastCalledWith(
            '早',
            expect.objectContaining({ speaker: '银狼' })
        )

        await registered[0].handler(
            { text: '早', attrs: {}, voice: 'nova', session: {} },
            async () => []
        )
        expect(predict).toHaveBeenLastCalledWith(
            '早',
            expect.objectContaining({ speaker: undefined })
        )

        await registered[0].handler(
            { text: '早', attrs: {}, session: {} },
            async () => []
        )
        expect(predict).toHaveBeenLastCalledWith(
            '早',
            expect.objectContaining({ speaker: undefined })
        )
    })

    it('超过 maxChars 不合成，直接发文字', async () => {
        const { ctx, registered, predict, service, config } = setup({
            maxChars: 10
        })
        registerChatlunaV2Voice(ctx, config, service)

        const fragment = await registered[0].handler(
            { text: '这是一段明显超过十个字的文本', attrs: {}, session: {} },
            async () => []
        )

        expect(predict).not.toHaveBeenCalled()
        expect(fragment[0].type).toBe('text')
        expect(String(fragment[0].attrs.content)).toContain('这是一段')
    })

    it('降级时 pipeline 已给纯文本，原样返回', async () => {
        const { ctx, registered, predict, service, config } = setup()
        predict.mockResolvedValueOnce(h.text('后端挂了'))
        registerChatlunaV2Voice(ctx, config, service)

        const fragment = await registered[0].handler(
            { text: '早', attrs: {}, session: {} },
            async () => []
        )

        expect(fragment[0].type).toBe('text')
        expect(String(fragment[0].attrs.content)).toBe('后端挂了')
    })

    it('关闭开关后不注册', () => {
        const { ctx, registered, service, config } = setup({
            enabled: false
        })
        registerChatlunaV2Voice(ctx, config, service)

        expect(registered).toHaveLength(0)
    })
})
