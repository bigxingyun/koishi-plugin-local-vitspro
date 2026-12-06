import { Context, h } from 'koishi'
import { Config } from '../config'
import { VitsProService } from '../service'

/**
 * ChatLuna v2 适配：把本地后端接进 v2 的 `<voice>` 元素。
 *
 * v2 没有 v1 的 `ChatLunaPlugin` 工具注册，模型开口走 `<voice>` 元素；
 * 元素交给 `voice` 服务的处理器链决定怎么发声。这里注册一个处理器，
 * 用 pipeline 合成音频；合成不了就退回纯文本，和 v2 自己的降级行为一致，
 * 但降级原因会记进 vitspro 的日志。
 *
 * 依赖全部是运行时读取：没装 ChatLuna v2 的实例不会注册任何东西。
 */

/** v2 `voice` 服务的请求；只声明用得到的字段，避免把 @chatluna/* 变成硬依赖 */
interface VoiceRequestLike {
    readonly text: string
    readonly voice?: string
    readonly style?: string
    readonly attrs: Record<string, unknown>
    readonly session?: any
}

type VoiceFragment = h[]

interface VoiceServiceLike {
    handler(
        handler: (
            request: VoiceRequestLike,
            next: () => Promise<VoiceFragment>
        ) => Promise<VoiceFragment>,
        options?: { order?: number; prompt?: string | (() => string) }
    ): unknown
}

/** 出现的最多讲者数，避免把控制台拉的几百个讲者全塞进提示词 */
const PROMPT_VOICES = 30

export function registerChatlunaV2Voice(
    ctx: Context,
    config: Config,
    service: VitsProService
): void {
    if (!config.chatlunaV2.enabled) return

    // 插件加载顺序不保证 `voice` 已经就绪，用 inject 等它出现；
    // 没装 ChatLuna v2 的实例永远不触发。
    ctx.inject(['voice'], (scoped) => {
        const voice = (scoped as unknown as { voice?: unknown }).voice
        if (!isVoiceService(voice)) return

        voice.handler((request) => speak(ctx, config, service, request), {
            order: config.chatlunaV2.order,
            prompt: () => promptOf(service)
        })
    })
}

async function speak(
    ctx: Context,
    config: Config,
    service: VitsProService,
    request: VoiceRequestLike
): Promise<VoiceFragment> {
    const text = request.text.trim()

    // 模型的“语音”也可能是一大段：超过上限直接发文字，别让一条回复占满队列
    if (text.length > config.chatlunaV2.maxChars) return [h.text(text)]

    try {
        const element = await service.predict(text, {
            speaker: await speakerOf(service, request),
            session: request.session,
            source: 'service'
        })
        return [element]
    } catch (error) {
        ctx.logger('vitspro').warn(
            `<voice> 合成失败，改发文字：${
                (error as Error)?.message ?? String(error)
            }`
        )
        return [h.text(text)]
    }
}

/**
 * 讲者：优先 `<voice speaker="…">`；模型把讲者名写进 `voice` 属性也认；
 * 都没有时交给 pipeline 用配置里的默认讲者。
 *
 * ChatLuna 的 `voice` 属性本来也可能是一个音色名，认不出来就当没写——
 * 否则一个名字就会让整条语音降级成文字。
 */
async function speakerOf(
    service: VitsProService,
    request: VoiceRequestLike
): Promise<string | undefined> {
    const fromAttrs = request.attrs.speaker
    const wanted =
        typeof fromAttrs === 'string' && fromAttrs.trim() !== ''
            ? fromAttrs.trim()
            : request.voice
    if (!wanted) return undefined

    const voice = await service.pipeline.resolveVoice(undefined, wanted)
    return voice ? wanted : undefined
}

/** 告诉模型 `<voice>` 能选哪些讲者；名字本身说明不了音色，所以带后端名 */
function promptOf(service: VitsProService): string {
    const voices = service.pipeline.getVoices().slice(0, PROMPT_VOICES)
    if (voices.length === 0) return '<voice> 由本地 TTS 引擎朗读。'

    return [
        '<voice> 由本地 TTS 引擎朗读；speaker 属性选择讲者：',
        ...voices.map((voice) => `- ${voice.key}（${voice.backendLabel}）`)
    ].join('\n')
}

function isVoiceService(value: unknown): value is VoiceServiceLike {
    if (typeof value !== 'object' || value === null) return false
    const handler = (value as { handler?: unknown }).handler
    return typeof handler === 'function'
}
