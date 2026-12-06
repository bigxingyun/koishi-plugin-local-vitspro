/**
 * 传输与宿主：核心不直接依赖 HTTP 库，也不依赖 Koishi。
 *
 * 运行时把 `ctx.http` 适配成 `Transport`；测试用假 Transport。
 * 所有请求都必须接受 `AbortSignal`，否则超时无法真正取消。
 */
import type { JsonValue } from '../protocol/types'

export interface LoggerLike {
    debug(...args: unknown[]): void
    info(...args: unknown[]): void
    warn(...args: unknown[]): void
    error(...args: unknown[]): void
}

export type ResponseType = 'json' | 'arraybuffer' | 'text'

export interface TransportRequest {
    method: string
    url: string
    headers: Record<string, string>
    body?: string | URLSearchParams | FormData
    responseType: ResponseType
    /** 阶段超时；实现方应同时监听 signal */
    timeoutMs?: number
    signal: AbortSignal
}

export interface TransportResponse {
    status: number
    headers: Record<string, string>
    data: unknown
}

export interface Transport {
    request(options: TransportRequest): Promise<TransportResponse>
    download?(
        url: string,
        options: {
            headers: Record<string, string>
            timeoutMs?: number
            signal: AbortSignal
        }
    ): Promise<{ bytes: Uint8Array; contentType?: string }>
}

export interface AdapterHost {
    transport: Transport
    logger: LoggerLike
    /** 适配器协议版本，供表达式 `host.version` 使用 */
    version: string
    now(): number
    /** 读取文件（multipart 上传）；测试可禁用 */
    readFile?(path: string): Uint8Array
}

export const silentLogger: LoggerLike = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
}

/** 记录调用的假 Transport，供单测/验收使用 */
export interface RecordedTransportCall {
    method: string
    url: string
    headers: Record<string, string>
    body?: unknown
    responseType: ResponseType
}

export function createStubTransport(
    handler: (
        call: RecordedTransportCall,
        index: number
    ) => TransportResponse | Promise<TransportResponse>
): { transport: Transport; calls: RecordedTransportCall[] } {
    const calls: RecordedTransportCall[] = []

    const transport: Transport = {
        async request(options) {
            const call: RecordedTransportCall = {
                method: options.method,
                url: options.url,
                headers: options.headers,
                body: options.body,
                responseType: options.responseType
            }
            calls.push(call)
            if (options.signal.aborted) {
                const error = new Error('aborted')
                error.name = 'AbortError'
                throw error
            }
            return handler(call, calls.length - 1)
        },
        async download(url, options) {
            calls.push({
                method: 'GET',
                url,
                headers: options.headers,
                responseType: 'arraybuffer'
            })
            const response = await handler(
                {
                    method: 'GET',
                    url,
                    headers: options.headers,
                    responseType: 'arraybuffer'
                },
                calls.length - 1
            )
            return {
                bytes: response.data as Uint8Array,
                contentType: response.headers?.['content-type']
            }
        }
    }

    return { transport, calls }
}

/** 把未知数据收敛成 JSON 值（日志用） */
export function toJson(value: unknown): JsonValue {
    try {
        return JSON.parse(JSON.stringify(value)) as JsonValue
    } catch {
        return null
    }
}
