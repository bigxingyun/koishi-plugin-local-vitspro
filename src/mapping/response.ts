/**
 * 响应映射：厂商响应体 → `VoiceResult` 的音频部分。
 *
 * 支持 `audio`（响应体即音频）、`json.base64`、`json.url`（再下载）。
 * 实际容器一律以嗅探为准，声明值只用于兜底。
 */
import type {
    AudioContainer,
    AudioFormat
} from '../protocol/types'
import { VoiceError } from '../protocol/types'
import { sniffAudio } from '../audio/sniff'
import type { ConnectionSpec, ResponseSpec } from './definition'
import type { MappingContext } from './request'
import { resolveAuth } from './request'
import { getByPath } from './json-path'
import { render } from './template-cache'

export interface ResponseContext {
    status: number
    headers?: Record<string, string>
    data: unknown
    contentType?: string
}

export interface DownloadResult {
    bytes: Uint8Array
    contentType?: string
}

export type AudioDownloader = (
    url: string,
    options: { headers: Record<string, string>; timeoutMs?: number }
) => Promise<DownloadResult>

export interface ParsedResponse {
    audio: Uint8Array
    format: AudioFormat
    /** 厂商响应摘要（已脱敏、截断到 2000 字符） */
    raw?: unknown
}

export interface ParseOptions {
    connection?: ConnectionSpec
    context: MappingContext
    download?: AudioDownloader
    /** 请求声明的容器，嗅探失败时兜底 */
    expectedFormat?: string
    timeoutMs?: number
}

/** 把 data 收敛成字节（Buffer / Uint8Array / ArrayBuffer / {data} / 数组） */
export function toBytes(data: unknown): Uint8Array {
    if (data instanceof Uint8Array) return data
    if (Buffer.isBuffer(data)) return data
    if (data instanceof ArrayBuffer) return new Uint8Array(data)
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (typeof data === 'string') return Buffer.from(data, 'binary')
    if (
        data &&
        typeof data === 'object' &&
        'data' in (data as Record<string, unknown>)
    ) {
        return toBytes((data as Record<string, unknown>).data)
    }
    throw new VoiceError('后端返回了无法识别的音频数据', {
        errorClass: 'EMPTY',
        retryable: true
    })
}

export function containerFromMime(
    mime: string | undefined,
    fallback: AudioContainer = 'wav'
): AudioContainer {
    const value = String(mime ?? '').toLowerCase()
    if (value.includes('mpeg') || value.includes('mp3')) return 'mp3'
    if (value.includes('ogg') || value.includes('opus')) return 'ogg'
    if (value.includes('flac')) return 'flac'
    if (value.includes('pcm')) return 'pcm'
    if (value.includes('silk')) return 'silk'
    if (value.includes('wav') || value.includes('x-wav')) return 'wav'
    return fallback
}

function parseBase64(value: unknown): Uint8Array {
    if (typeof value !== 'string' || !value.trim()) {
        throw new VoiceError('响应里没有 base64 音频字段', {
            errorClass: 'EMPTY',
            retryable: true
        })
    }
    // 兼容 data URL
    const base64 = value.includes(',') && value.startsWith('data:')
        ? value.slice(value.indexOf(',') + 1)
        : value
    const bytes = Buffer.from(base64, 'base64')
    if (!bytes.length) {
        throw new VoiceError('base64 解码后为空音频', {
            errorClass: 'EMPTY',
            retryable: true
        })
    }
    return bytes
}

function summarize(data: unknown): unknown {
    if (data === undefined || data === null) return undefined
    try {
        const text =
            typeof data === 'string' ? data : JSON.stringify(data)
        if (typeof text !== 'string') return undefined
        return text.length > 2000 ? `${text.slice(0, 2000)}…` : text
    } catch {
        return undefined
    }
}

function finish(
    bytes: Uint8Array,
    declaredMime: string | undefined,
    expectedFormat: string | undefined,
    raw: unknown
): ParsedResponse {
    if (!bytes || bytes.length === 0) {
        throw new VoiceError('后端返回了空音频', {
            errorClass: 'EMPTY',
            retryable: true
        })
    }

    const sniffed = sniffAudio(bytes)
    const format: AudioFormat = { ...sniffed.format }

    if (!sniffed.confident) {
        format.container = containerFromMime(
            declaredMime ?? expectedFormat,
            'unknown'
        )
    }

    return { audio: bytes, format, raw: summarize(raw) }
}

/**
 * 按 `response` 声明解析响应。成功返回字节 + 自描述格式。
 */
export async function parseResponse(
    spec: ResponseSpec,
    response: ResponseContext,
    options: ParseOptions
): Promise<ParsedResponse> {
    const declaredMime = response.contentType ?? spec.contentType

    if (spec.mode === 'audio') {
        return finish(
            toBytes(response.data),
            declaredMime,
            options.expectedFormat,
            response.data
        )
    }

    if (typeof response.data === 'string') {
        // 服务端返回了 text/plain 的 JSON
        try {
            response = { ...response, data: JSON.parse(response.data) }
        } catch {
            // 保持原样，后面会报字段缺失
        }
    }

    if (spec.mode === 'json.base64') {
        const value = getByPath(response.data, spec.audioField)
        const bytes = parseBase64(value)
        return finish(bytes, declaredMime, options.expectedFormat, response.data)
    }

    // json.url
    const url = getByPath(response.data, spec.urlField)
    if (typeof url !== 'string' || !url.trim()) {
        throw new VoiceError('响应里没有音频 URL', {
            errorClass: 'EMPTY',
            retryable: true
        })
    }
    if (!options.download) {
        throw new VoiceError('当前传输不支持下载远端音频', {
            errorClass: 'UNSUPPORTED',
            retryable: false
        })
    }

    const auth = resolveAuth(
        spec.download?.auth ?? options.connection?.auth,
        options.context
    )
    const headers: Record<string, string> = { ...auth.headers }
    for (const [key, value] of Object.entries(
        spec.download?.headers ?? {}
    )) {
        headers[key] = String(render(value, options.context))
    }

    const downloaded = await options.download(url, {
        headers,
        timeoutMs: options.timeoutMs
    })

    return finish(
        toBytes(downloaded.bytes),
        downloaded.contentType ?? declaredMime,
        options.expectedFormat,
        response.data
    )
}
