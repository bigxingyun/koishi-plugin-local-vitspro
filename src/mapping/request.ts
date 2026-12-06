/**
 * 请求构造：把 SVP 请求上下文 + 声明式 spec 变成真实 HTTP 请求。
 *
 * 只做映射，不发请求，不读 deadline。所有 `{{ }}` 在这里求值。
 */
import { readFileSync } from 'node:fs'
import { VoiceError, type JsonValue } from '../protocol/types'
import type {
    AuthSpec,
    BodyType,
    ConnectionSpec,
    HttpMethod,
    RequestSpec
} from './definition'
import type { ExpressionContext } from './expression'
import { render, renderString } from './template-cache'

export type MappingContext = ExpressionContext

export interface BuiltRequest {
    method: HttpMethod
    url: string
    headers: Record<string, string>
    body?: string | URLSearchParams | FormData
    /** 结构化 body，用于日志（已渲染、未序列化） */
    json?: unknown
    timeoutMs?: number
}

export interface AuthResult {
    headers: Record<string, string>
    query: Record<string, string>
}

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

/** 递归渲染对象里的模板；非字符串原样返回 */
export function renderDeep(value: unknown, context: MappingContext): unknown {
    if (typeof value === 'string') return render(value, context)
    if (Array.isArray(value)) {
        return value.map((item) => renderDeep(item, context))
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value)) {
            out[key] = renderDeep(item, context)
        }
        return out
    }
    return value
}

/**
 * body 专用渲染：整个字符串只有一个 `{{ ... }}` 且求值为 null 时**丢掉该键**，
 * 这样可选参数在 JSON 里不会变成 `null` / `"undefined"`。
 */
function renderBody(value: unknown, context: MappingContext): unknown {
    if (typeof value === 'string') {
        const rendered = render(value, context)
        if (
            rendered === null &&
            /^\s*\{\{[\s\S]*\}\}\s*$/.test(value)
        ) {
            return undefined
        }
        return rendered
    }
    if (Array.isArray(value)) {
        return value.map((item) => renderBody(item, context))
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value)) {
            out[key] = renderBody(item, context)
        }
        return out
    }
    return value
}

function asObject(value: unknown, where: string): Record<string, unknown> {
    if (value === null || value === undefined) return {}
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new VoiceError(`${where} 必须求值为对象`, {
            errorClass: 'BAD_REQUEST',
            retryable: false,
            hint: '检查 adapter.json 里的模板'
        })
    }
    return value as Record<string, unknown>
}

/** 鉴权 → 请求头/查询参数（值也支持模板） */
export function resolveAuth(
    auth: AuthSpec | undefined,
    context: MappingContext
): AuthResult {
    const headers: Record<string, string> = {}
    const query: Record<string, string> = {}
    if (!auth || auth.type === 'none') return { headers, query }

    const value = (input?: string) =>
        input === undefined ? '' : renderString(input, context)

    switch (auth.type) {
        case 'bearer': {
            const token = value(auth.token)
            if (token) headers.Authorization = `Bearer ${token}`
            break
        }
        case 'x-api-key': {
            const key = value(auth.key)
            if (key) headers[value(auth.header) || 'X-API-KEY'] = key
            break
        }
        case 'basic': {
            const username = value(auth.username)
            const password = value(auth.password)
            if (username || password) {
                headers.Authorization =
                    'Basic ' +
                    Buffer.from(`${username}:${password}`).toString('base64')
            }
            break
        }
        case 'header': {
            const name = value(auth.name)
            if (name) headers[name] = value(auth.value)
            break
        }
        case 'query': {
            const name = value(auth.name)
            if (name) query[name] = value(auth.value)
            break
        }
        default:
            break
    }

    return { headers, query }
}

function joinUrl(base: string, path: string): string {
    if (/^https?:\/\//i.test(path)) return path
    const left = base.replace(/\/+$/, '')
    const right = path.startsWith('/') ? path : `/${path}`
    return `${left}${right}`
}

function appendQuery(
    url: URL,
    source: Record<string, unknown> | undefined
): void {
    if (!source) return
    for (const [key, raw] of Object.entries(source)) {
        if (raw === undefined || raw === null) continue
        if (Array.isArray(raw)) {
            for (const item of raw) url.searchParams.append(key, String(item))
        } else if (typeof raw === 'object') {
            url.searchParams.append(key, JSON.stringify(raw))
        } else {
            url.searchParams.append(key, String(raw))
        }
    }
}

function pickTimeout(spec: RequestSpec): number | undefined {
    const timeout = spec.timeout
    if (!timeout) return undefined
    if (timeout.totalMs !== undefined) return timeout.totalMs
    if (timeout.firstByteMs !== undefined) return timeout.firstByteMs
    return undefined
}

function buildMultipart(
    fields: Record<string, unknown>,
    files: NonNullable<RequestSpec['files']>
): FormData {
    const form = new FormData()

    for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || value === null) continue
        if (typeof value === 'object') {
            form.append(key, JSON.stringify(value))
        } else {
            form.append(key, String(value))
        }
    }

    for (const file of files) {
        let bytes: Buffer
        try {
            bytes = readFileSync(file.path)
        } catch (error) {
            throw new VoiceError(`读取文件失败：${file.path}`, {
                errorClass: 'BAD_REQUEST',
                retryable: false,
                cause: error
            })
        }
        form.append(
            file.field,
            new Blob([new Uint8Array(bytes)], {
                type: file.contentType ?? 'application/octet-stream'
            }),
            file.filename ?? file.path.split(/[\\/]/).pop()
        )
    }

    return form
}

/**
 * 构造请求。`connection` 提供 baseUrl / 默认头 / 鉴权。
 */
export function buildRequest(
    spec: RequestSpec,
    context: MappingContext,
    connection: ConnectionSpec
): BuiltRequest {
    const method = (spec.method ?? 'POST') as HttpMethod
    if (!methods.has(method)) {
        throw new VoiceError(`不支持的 method：${method}`, {
            errorClass: 'BAD_REQUEST',
            retryable: false
        })
    }

    const base = renderString(connection.baseUrl, context)
    const path = renderString(spec.path, context)
    const url = new URL(joinUrl(base, path))

    const auth = resolveAuth(connection.auth, context)

    const query: Record<string, unknown> = {
        ...(renderDeep(connection.query, context) as Record<string, unknown>)
    }
    Object.assign(
        query,
        renderDeep(spec.query, context) as Record<string, unknown>
    )
    if (spec.querySpread) {
        Object.assign(
            query,
            asObject(render(spec.querySpread, context), 'querySpread')
        )
    }
    Object.assign(query, auth.query)
    appendQuery(url, query)

    const headers: Record<string, string> = { ...auth.headers }
    const connectionHeaders = renderDeep(
        connection.headers ?? {},
        context
    ) as Record<string, unknown>
    for (const [key, value] of Object.entries(connectionHeaders)) {
        const text = String(value)
        if (text === '' || text === 'undefined' || text === 'null') continue
        headers[key] = text
    }
    const requestHeaders = renderDeep(
        spec.headers ?? {},
        context
    ) as Record<string, unknown>
    for (const [key, value] of Object.entries(requestHeaders)) {
        const text = String(value)
        if (text === '' || text === 'undefined' || text === 'null') continue
        headers[key] = text
    }
    if (spec.headersSpread) {
        const spread = asObject(
            render(spec.headersSpread, context),
            'headersSpread'
        )
        for (const [key, value] of Object.entries(spread)) {
            headers[key] = String(value)
        }
    }

    const bodyType: BodyType =
        spec.bodyType ?? (spec.files && spec.files.length ? 'multipart' : 'json')

    let body: BuiltRequest['body']
    let json: unknown

    if (method !== 'GET' && method !== 'DELETE') {
        if (bodyType === 'raw') {
            const raw = renderDeep(spec.body ?? '', context)
            body =
                typeof raw === 'string' ? raw : JSON.stringify(raw ?? '')
        } else {
            const explicit = renderBody(spec.body ?? {}, context)
            const explicitObject =
                explicit &&
                typeof explicit === 'object' &&
                !Array.isArray(explicit)
                    ? (explicit as Record<string, unknown>)
                    : {}
            const spread = spec.bodySpread
                ? asObject(render(spec.bodySpread, context), 'bodySpread')
                : {}

            // 参数合并是浅合并：显式字段优先
            const merged: Record<string, unknown> = {
                ...spread,
                ...explicitObject
            }

            if (bodyType === 'multipart') {
                const files = (spec.files ?? [])
                    .map((file) => renderDeep(file, context) as typeof file)
                    .filter(
                        (file) =>
                            typeof file.path === 'string' &&
                            file.path !== '' &&
                            file.path !== 'undefined' &&
                            file.path !== 'null'
                    )
                body = buildMultipart(merged, files)
            } else if (bodyType === 'form') {
                const form = new URLSearchParams()
                for (const [key, value] of Object.entries(merged)) {
                    if (value === undefined || value === null) continue
                    form.append(
                        key,
                        typeof value === 'object'
                            ? JSON.stringify(value)
                            : String(value)
                    )
                }
                body = form
                if (!hasHeader(headers, 'content-type')) {
                    headers['Content-Type'] =
                        'application/x-www-form-urlencoded'
                }
            } else {
                json = merged
                body = JSON.stringify(merged)
                if (!hasHeader(headers, 'content-type')) {
                    headers['Content-Type'] = 'application/json'
                }
            }
        }
    }

    return {
        method,
        url: url.toString(),
        headers,
        body,
        json,
        timeoutMs: pickTimeout(spec)
    }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
    return Object.keys(headers).some(
        (key) => key.toLowerCase() === name.toLowerCase()
    )
}

/** 用于日志的请求摘要（不含 headers 里的密钥） */
export function summarizeRequest(
    request: BuiltRequest
): { method: string; url: string; body?: JsonValue } {
    const url = new URL(request.url)
    for (const key of [...url.searchParams.keys()]) {
        if (/key|token|secret|password/i.test(key)) {
            url.searchParams.set(key, '***')
        }
    }
    return {
        method: request.method,
        url: url.toString(),
        body: request.json as JsonValue | undefined
    }
}
