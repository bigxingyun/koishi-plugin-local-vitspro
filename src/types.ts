/**
 * 兼容层类型：只保留对外 API 需要的形状。
 *
 * 厂商接口/字段已全部移除（核心不认识厂商）；适配器见 `protocol` / `adapters`。
 */

export type Source = 'tool' | 'service' | 'command'

/** 多段音频的发送方式：auto=能拼就拼；concat=强制拼接；multi=发多条 */
export type AggregateMode = 'auto' | 'concat' | 'multi'

export interface SynthesizeOptions {
    speaker?: string
    session?: any
    source?: Source
    /** 兼容字段：0.1.15 用它覆盖聚合方式 */
    aggregate?: AggregateMode
}

export interface LoggerLike {
    debug(...args: any[]): void
    info(...args: any[]): void
    warn(...args: any[]): void
    error(...args: any[]): void
}

/** 讲者条目（对外保持 0.1.15 的字段形状） */
export interface VoiceEntry {
    /** 稳定 id，从 1 开始；0 表示“用默认讲者” */
    id: number
    key: string
    name: string
    language?: string
    backendLabel: string
    backend: { type?: string; label?: string; [key: string]: unknown }
    speaker: {
        name: string
        id?: string | number
        languages?: string[]
        [key: string]: unknown
    }
}
