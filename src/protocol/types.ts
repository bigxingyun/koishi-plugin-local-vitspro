/**
 * SVP/1（Standard Voice Protocol）类型定义。
 *
 * 这里是插件与适配器之间**唯一的契约**。约束：
 * - 只依赖 Node 标准库，不 import 任何层，更不 import koishi。
 * - 不出现任何厂商名/厂商字段；厂商知识只存在于 presets/ 与用户适配器文件。
 * - `voice.params` 对插件**完全不透明**：不校验、不枚举、不做默认值注入。
 */

export const SVP_PROTOCOL = 'svp/1' as const
export type SVPProtocol = typeof SVP_PROTOCOL

/** 通用 JSON 值。适配器参数袋只能装这些。 */
export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject
export interface JsonObject {
    [key: string]: JsonValue
}

/* -------------------------------------------------------------------------- */
/* 音频                                                                        */
/* -------------------------------------------------------------------------- */

export type AudioContainer =
    | 'wav'
    | 'mp3'
    | 'ogg'
    | 'flac'
    | 'pcm'
    | 'silk'
    | 'unknown'

/** 自描述音频格式。未知字段留空，上层不得猜。 */
export interface AudioFormat {
    container: AudioContainer
    sampleRate?: number
    channels?: number
    /** 时长（毫秒），未知可空 */
    durationMs?: number
    /** 码率（bps），未知可空 */
    bitrate?: number
}

/** 一段可交付的音频字节。 */
export interface AudioAsset {
    bytes: Uint8Array
    format: AudioFormat
    source?: { instanceId?: string; segment?: number }
}

/* -------------------------------------------------------------------------- */
/* 请求                                                                        */
/* -------------------------------------------------------------------------- */

/** 命名参数档。`params` 完全由适配器解释。 */
export interface VoiceProfile {
    id?: string
    name?: string
    params: JsonObject
}

export interface VoiceRequestContext {
    source: 'tool' | 'service' | 'command'
    platform?: string
    /** 代码适配器做平台副作用时使用；核心只透传，不解释 */
    session?: unknown
}

export interface VoiceFormatHint {
    container?: string
    sampleRate?: number
    channels?: number
}

export interface VoiceRequest {
    protocol: SVPProtocol
    /** 请求 id，用于日志与幂等 */
    id: string
    text: string
    voice?: VoiceProfile
    /** 大写短码：ZH / EN / JA ... */
    language?: string
    style?: string
    speed?: number
    format?: VoiceFormatHint
    deadline: Deadline
    context: VoiceRequestContext
    extras?: JsonObject
}

/* -------------------------------------------------------------------------- */
/* 结果                                                                        */
/* -------------------------------------------------------------------------- */

export interface VoiceResultMeta {
    /** 实例 id */
    provider: string
    voiceId?: string
    model?: string
    durationMs?: number
    sampleRate?: number
    channels?: number
    /** 厂商响应摘要（已脱敏、截断） */
    raw?: unknown
}

export interface VoiceResult {
    audio: Uint8Array
    /** 实际格式（嗅探结果，不是声明） */
    format: AudioFormat
    /** true = 适配器已自行发送，上层不要再发 */
    sent?: boolean
    meta?: VoiceResultMeta
}

export interface VoiceDescriptor {
    id: string
    name: string
    displayName?: string
    languages: string[]
    styles?: string[]
    gender?: 'male' | 'female' | 'neutral'
    sampleUrl?: string
    /** 不透明参数，回填到后续请求的 voice.params */
    params?: JsonObject
    raw?: unknown
}

export interface Capabilities {
    synthesize: true
    listVoices: boolean
    streaming?: boolean
    ssml?: boolean
    speed?: boolean
    style?: boolean
    referenceAudio?: boolean
    formats: string[]
    maxChars?: number
    /** true = 有服务端状态（如切底模），prepare 与全部分段需实例级串行 */
    stateful?: boolean
    /** return = 返回给上层发送；session = 适配器自行发送 */
    delivery?: 'return' | 'session'
}

/** 适配器统一契约：声明式编译产物与代码适配器都实现它。 */
export interface VoiceAdapter {
    /** 实例 id（目录名），日志/熔断/队列用 */
    readonly id: string
    /** 定义 id（preset 或本地 adapter.json） */
    readonly definitionId: string
    readonly label: string
    readonly capabilities: Capabilities
    synthesize(request: VoiceRequest): Promise<VoiceResult>
    listVoices?(): Promise<VoiceDescriptor[]>
    /** derive + prepare，每请求一次；失败则整条请求失败 */
    prepare?(request: VoiceRequest): Promise<void>
    dispose?(): Promise<void>
}

/* -------------------------------------------------------------------------- */
/* 取消与预算                                                                  */
/* -------------------------------------------------------------------------- */

export interface Deadline {
    /** 绝对时间戳（ms） */
    at: number
    signal: AbortSignal
    /** 取消原因；未取消为 undefined */
    reason?: 'deadline' | 'caller' | 'dispose'
    /** 剩余毫秒，最小 0 */
    remaining(now?: number): number
}

/* -------------------------------------------------------------------------- */
/* 错误                                                                        */
/* -------------------------------------------------------------------------- */

export type ErrorClass =
    | 'AUTH'
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'BAD_REQUEST'
    | 'RATE_LIMIT'
    | 'SERVER'
    | 'TIMEOUT'
    | 'CONNECT'
    | 'CANCELLED'
    | 'UNSUPPORTED'
    | 'EMPTY'
    | 'UNKNOWN'

/** 默认是否值得重试（适配器可覆盖） */
export const DEFAULT_RETRYABLE: readonly ErrorClass[] = [
    'TIMEOUT',
    'CONNECT',
    'SERVER',
    'RATE_LIMIT',
    'EMPTY'
]

export interface VoiceErrorOptions {
    errorClass?: ErrorClass
    retryable?: boolean
    retryAfterMs?: number
    status?: number
    provider?: { id: string; status?: number; body?: string }
    hint?: string
    cause?: unknown
}

/** 可分类、可判断是否可重试的统一错误。 */
export class VoiceError extends Error {
    readonly errorClass: ErrorClass
    readonly retryable: boolean
    readonly retryAfterMs?: number
    readonly status?: number
    readonly provider?: { id: string; status?: number; body?: string }
    readonly hint?: string
    override readonly cause?: unknown

    constructor(message: string, options: VoiceErrorOptions = {}) {
        super(message)
        this.name = 'VoiceError'
        this.errorClass = options.errorClass ?? 'UNKNOWN'
        this.retryable =
            options.retryable ?? DEFAULT_RETRYABLE.includes(this.errorClass)
        this.retryAfterMs = options.retryAfterMs
        this.status = options.status
        this.provider = options.provider
        this.hint = options.hint
        this.cause = options.cause
    }

    /** 是否由取消/超时引起 */
    get cancelled(): boolean {
        return this.errorClass === 'CANCELLED'
    }
}

export function isVoiceError(error: unknown): error is VoiceError {
    return error instanceof VoiceError
}

/** 把任意异常收敛成 VoiceError，保留原始信息。 */
export function toVoiceError(
    error: unknown,
    fallback: VoiceErrorOptions = {}
): VoiceError {
    if (error instanceof VoiceError) return error

    const err = error as any
    const name = String(err?.name ?? '')
    if (name === 'AbortError' || err?.code === 'ABORT_ERR') {
        return new VoiceError('请求已取消', {
            ...fallback,
            errorClass: 'CANCELLED',
            retryable: false,
            cause: error
        })
    }

    const status = Number(err?.status ?? err?.response?.status)
    return new VoiceError(
        String(err?.message ?? error ?? '未知错误').slice(0, 300),
        {
            ...fallback,
            status: Number.isFinite(status) ? status : fallback.status,
            cause: error
        }
    )
}

/* -------------------------------------------------------------------------- */
/* 结果原因                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 「为什么没给音频」的唯一枚举。
 *
 * 旧 `DegradeCode` 在出口折叠（见 runtime/degrade.ts），内部只用 Reason。
 */
export type Reason =
    // 预期
    | 'EMPTY_TEXT'
    | 'TOO_SHORT'
    | 'TOO_LONG_TEXT'
    | 'TOO_LONG_AUDIO'
    // 配置
    | 'DISABLED'
    | 'NO_VOICE'
    // 故障
    | 'CIRCUIT_OPEN'
    | 'QUEUE_FULL'
    | 'DEADLINE'
    | 'TIMEOUT'
    | 'PREPARE_TIMEOUT'
    | 'PREPARE_FAILED'
    | 'CONNECT'
    | 'AUTH'
    | 'RATE_LIMIT'
    | 'SERVER'
    | 'BAD_REQUEST'
    | 'EMPTY_AUDIO'
    | 'UNSUPPORTED_FORMAT'
    | 'MERGE_FAILED'
    | 'ALL_SEGMENTS_FAILED'
    | 'DELIVERY_FAILED'
    // 用户
    | 'CANCELLED'

/** 「预期」类：不是故障，不应该吓用户 */
export const EXPECTED_REASONS: readonly Reason[] = [
    'EMPTY_TEXT',
    'TOO_SHORT',
    'TOO_LONG_TEXT',
    'TOO_LONG_AUDIO',
    'DISABLED',
    'CANCELLED'
]

export function isExpectedReason(reason: Reason): boolean {
    return EXPECTED_REASONS.includes(reason)
}

/** 错误类 → Reason 的默认映射 */
export const ERROR_CLASS_TO_REASON: Record<ErrorClass, Reason> = {
    AUTH: 'AUTH',
    FORBIDDEN: 'AUTH',
    NOT_FOUND: 'BAD_REQUEST',
    BAD_REQUEST: 'BAD_REQUEST',
    RATE_LIMIT: 'RATE_LIMIT',
    SERVER: 'SERVER',
    TIMEOUT: 'TIMEOUT',
    CONNECT: 'CONNECT',
    CANCELLED: 'CANCELLED',
    UNSUPPORTED: 'UNSUPPORTED_FORMAT',
    EMPTY: 'EMPTY_AUDIO',
    UNKNOWN: 'SERVER'
}

export function reasonForError(error: unknown): Reason {
    const voiceError = toVoiceError(error)
    return ERROR_CLASS_TO_REASON[voiceError.errorClass] ?? 'SERVER'
}

/* -------------------------------------------------------------------------- */
/* 唯一出口                                                                    */
/* -------------------------------------------------------------------------- */

export type Outcome =
    | {
          kind: 'audio'
          audio: AudioAsset
          /** 无法合并的多段音频；运行时会补发 */
          extra?: AudioAsset[]
          partial?: boolean
          sent?: boolean
      }
    | { kind: 'text'; text: string; reason: Reason }
    | { kind: 'sent'; reason?: Reason }
    | { kind: 'error'; error: VoiceError; reason: Reason }

export function audioOutcome(
    asset: AudioAsset,
    options: {
        partial?: boolean
        sent?: boolean
        extra?: AudioAsset[]
    } = {}
): Outcome {
    return { kind: 'audio', audio: asset, ...options }
}

export function textOutcome(text: string, reason: Reason): Outcome {
    return { kind: 'text', text, reason }
}

export function errorOutcome(error: unknown, reason?: Reason): Outcome {
    const voiceError = toVoiceError(error)
    return {
        kind: 'error',
        error: voiceError,
        reason: reason ?? reasonForError(voiceError)
    }
}
