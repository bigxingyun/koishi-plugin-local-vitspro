/**
 * 错误映射：HTTP 状态/响应体/网络异常 → 可分类的 `VoiceError`。
 */
import {
    DEFAULT_RETRYABLE,
    VoiceError,
    type ErrorClass
} from '../protocol/types'
import type { ErrorsSpec } from './definition'

export interface ErrorInput {
    status?: number
    headers?: Record<string, string>
    body?: unknown
    error?: unknown
    providerId?: string
}

const NETWORK_CODES: Record<string, ErrorClass> = {
    ECONNREFUSED: 'CONNECT',
    ENOTFOUND: 'CONNECT',
    EHOSTUNREACH: 'CONNECT',
    ENETUNREACH: 'CONNECT',
    ECONNRESET: 'CONNECT',
    EPIPE: 'CONNECT',
    ETIMEDOUT: 'TIMEOUT',
    ESOCKETTIMEDOUT: 'TIMEOUT',
    EAI_AGAIN: 'CONNECT'
}

export function classifyStatus(status: number): ErrorClass {
    if (status === 401 || status === 403) return status === 403 ? 'FORBIDDEN' : 'AUTH'
    if (status === 404) return 'NOT_FOUND'
    if (status === 408) return 'TIMEOUT'
    if (status === 429) return 'RATE_LIMIT'
    if (status >= 500) return 'SERVER'
    if (status >= 400) return 'BAD_REQUEST'
    return 'UNKNOWN'
}

function bodyText(body: unknown): string {
    if (body === undefined || body === null) return ''
    if (typeof body === 'string') return body.slice(0, 500)
    try {
        const text = JSON.stringify(body)
        return typeof text === 'string' ? text.slice(0, 500) : ''
    } catch {
        return ''
    }
}

function extractMessage(body: unknown): string {
    if (typeof body === 'string') return body.slice(0, 200)
    if (body && typeof body === 'object') {
        const record = body as Record<string, any>
        const candidates = [
            record.error?.message,
            record.error?.detail,
            record.error?.code,
            record.message,
            record.detail,
            record.msg
        ]
        for (const candidate of candidates) {
            if (candidate !== undefined && candidate !== null) {
                const text = String(candidate).trim()
                if (text) return text.slice(0, 200)
            }
        }
    }
    return ''
}

function parseRetryAfter(
    headers: Record<string, string> | undefined
): number | undefined {
    if (!headers) return undefined
    const entry = Object.entries(headers).find(
        ([key]) => key.toLowerCase() === 'retry-after'
    )
    if (!entry) return undefined
    const value = String(entry[1]).trim()
    if (!value) return undefined

    if (/^\d+$/.test(value)) return Number(value) * 1000
    const at = Date.parse(value)
    if (Number.isFinite(at)) return Math.max(0, at - Date.now())
    return undefined
}

const HINTS: Partial<Record<ErrorClass, string>> = {
    AUTH: '检查 apiKey / token 是否正确',
    FORBIDDEN: '密钥权限不足，或该模型未授权',
    NOT_FOUND: '检查 baseUrl 与路径是否指向正确的服务',
    BAD_REQUEST: '参数档或请求参数不被后端接受',
    RATE_LIMIT: '触发限流，请稍后再试或降低并发',
    SERVER: '后端内部错误，查看后端日志',
    TIMEOUT: '后端响应慢，可调大 firstByteMs / deadlineMs',
    CONNECT: '连不上后端，检查地址、端口、进程是否启动',
    UNSUPPORTED: '该能力未被当前适配器支持',
    EMPTY: '后端返回空内容，稍后重试或检查模型是否加载'
}

/**
 * 按声明映射错误；未命中时按状态码/网络码兜底。
 */
export function mapError(
    spec: ErrorsSpec | undefined,
    input: ErrorInput
): VoiceError {
    if (input.error instanceof VoiceError) return input.error

    const err = input.error as any
    const status =
        input.status ??
        (typeof err?.status === 'number' ? err.status : undefined) ??
        (typeof err?.response?.status === 'number'
            ? err.response.status
            : undefined)

    const body = input.body ?? err?.response?.data ?? err?.body
    const text = bodyText(body)

    let errorClass: ErrorClass | undefined

    if (status !== undefined) {
        const exact = spec?.byStatus?.[String(status)]
        if (exact) errorClass = exact
        else if (status >= 500) errorClass = spec?.byStatus?.['5xx']
        else if (status >= 400) errorClass = spec?.byStatus?.['4xx']
    }

    if (!errorClass && spec?.byBody?.length && text) {
        for (const rule of spec.byBody) {
            if (text.includes(rule.contains)) {
                errorClass = rule.class
                break
            }
        }
    }

    if (!errorClass && status !== undefined) {
        errorClass = classifyStatus(status)
    }

    if (!errorClass) {
        const code = String(err?.code ?? '')
        if (code === 'ABORT_ERR' || err?.name === 'AbortError') {
            errorClass = 'CANCELLED'
        } else if (NETWORK_CODES[code]) {
            errorClass = NETWORK_CODES[code]
        } else if (/timeout/i.test(String(err?.message ?? ''))) {
            errorClass = 'TIMEOUT'
        } else {
            errorClass = 'UNKNOWN'
        }
    }

    const retryable = spec?.retryable
        ? spec.retryable.includes(errorClass)
        : DEFAULT_RETRYABLE.includes(errorClass)

    let retryAfterMs: number | undefined
    if (spec?.retryAfterMs === 'header') {
        retryAfterMs = parseRetryAfter(input.headers)
    } else if (typeof spec?.retryAfterMs === 'number') {
        retryAfterMs = spec.retryAfterMs
    }

    const detail = extractMessage(body)
    const provider = input.providerId
    const parts = [
        provider ? `[${provider}]` : '',
        errorClass,
        status !== undefined ? String(status) : '',
        detail ? `: ${detail}` : '',
        !detail && err?.message ? ` (${String(err.message).slice(0, 120)})` : ''
    ].filter(Boolean)

    return new VoiceError(parts.join(' ') || '未知错误', {
        errorClass,
        retryable,
        retryAfterMs,
        status,
        provider: provider
            ? { id: provider, status, body: text || undefined }
            : undefined,
        hint: HINTS[errorClass],
        cause: input.error
    })
}
