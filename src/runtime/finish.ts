/**
 * 统一出口：Outcome → 元素 / 抛错 / 文字。
 *
 * - 音频：返回 ElementLike（单段或多段，多段由调用方补发）
 * - 文字：按 `degrade` 配置抛 `VitsDegradeError` 或回文字
 * - sent：返回空文字元素（适配器已自行发送）
 * - error：抛出
 */
import type { Outcome, Reason } from '../protocol/types'

export interface ElementLike {
    type: string
    attrs?: Record<string, any>
    children?: ElementLike[]
}

/** 0.1.15 的旧降级码，对外保持兼容 */
export type DegradeCode =
    | 'EMPTY_TEXT'
    | 'TOO_SHORT'
    | 'TOO_LONG'
    | 'DISABLED'
    | 'NO_SPEAKER'
    | 'TIMEOUT'
    | 'CIRCUIT_OPEN'
    | 'ALL_SEGMENTS_FAILED'
    | 'BACKEND_ERROR'

/** 新 Reason → 旧 DegradeCode（§7.2） */
export function toDegradeCode(reason: Reason): DegradeCode {
    switch (reason) {
        case 'EMPTY_TEXT':
        case 'TOO_SHORT':
        case 'CIRCUIT_OPEN':
        case 'DISABLED':
        case 'ALL_SEGMENTS_FAILED':
            return reason
        case 'TOO_LONG_TEXT':
        case 'TOO_LONG_AUDIO':
            return 'TOO_LONG'
        case 'NO_VOICE':
            return 'NO_SPEAKER'
        case 'DEADLINE':
        case 'PREPARE_TIMEOUT':
        case 'TIMEOUT':
            return 'TIMEOUT'
        case 'PREPARE_FAILED':
        case 'QUEUE_FULL':
        case 'EMPTY_AUDIO':
        case 'UNSUPPORTED_FORMAT':
        case 'MERGE_FAILED':
        case 'DELIVERY_FAILED':
        case 'CONNECT':
        case 'AUTH':
        case 'RATE_LIMIT':
        case 'SERVER':
        case 'BAD_REQUEST':
        case 'CANCELLED':
            return 'BACKEND_ERROR'
        default:
            return 'BACKEND_ERROR'
    }
}

/** 语音降级错误：外部只需依赖 `code`（旧码） */
export class VitsDegradeError extends Error {
    constructor(
        readonly code: DegradeCode,
        message: string,
        readonly reason?: Reason
    ) {
        super(message)
        this.name = 'VitsDegradeError'
    }
}

/** 0.1.15 的旧导出别名，保持外部 catch 不崩 */
export class BackendError extends Error {
    constructor(
        readonly errorClass: string,
        message: string,
        readonly status?: number,
        options?: { cause?: unknown }
    ) {
        super(message)
        this.name = 'BackendError'
        this.cause = options?.cause
    }
}

export type DegradeAction = 'error' | 'text'

export interface FinishOptions {
    action: DegradeAction
    /** 原始文本（降级时返回） */
    text: string
    /** 提示前缀，例如「[语音] 」 */
    prefix?: string
    /** 是否允许发文字 */
    allowText?: boolean
}

export function toTextElement(text: string): ElementLike {
    return { type: 'text', attrs: { content: text } }
}

export function toAudioElement(src: string): ElementLike {
    return { type: 'audio', attrs: { src } }
}

function mimeOf(container: string): string {
    switch (container) {
        case 'mp3':
            return 'audio/mpeg'
        case 'ogg':
            return 'audio/ogg'
        case 'flac':
            return 'audio/flac'
        case 'pcm':
            return 'audio/pcm'
        case 'silk':
            return 'audio/silk'
        default:
            return 'audio/wav'
    }
}

/**
 * 把 Outcome 收敛成「可发元素 / 抛错 / 空元素」。
 *
 * 注意：这里不负责发消息，也不负责多段补发；多段由调用方拿到 `elements` 后处理。
 */
export function finishOutcome(
    outcome: Outcome,
    options: FinishOptions
): { element: ElementLike | null; extra: ElementLike[] } {
    if (outcome.kind === 'audio') {
        const elements = [outcome.audio, ...(outcome.extra ?? [])].map((asset) =>
            toAudioElement(
                `data:${mimeOf(asset.format.container)};base64,${Buffer.from(
                    asset.bytes
                ).toString('base64')}`
            )
        )
        return { element: elements[0] ?? null, extra: elements.slice(1) }
    }

    if (outcome.kind === 'sent') {
        return { element: null, extra: [] }
    }

    if (outcome.kind === 'error') {
        throw outcome.error
    }

    // text
    const code = toDegradeCode(outcome.reason)
    const message = `${options.prefix ?? ''}${outcome.text}`
    if (options.action === 'error') {
        throw new VitsDegradeError(code, message, outcome.reason)
    }
    if (options.allowText === false) {
        return { element: null, extra: [] }
    }
    return { element: toTextElement(message), extra: [] }
}
