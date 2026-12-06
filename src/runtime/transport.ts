/**
 * 把 Koishi 的 `ctx.http` 适配成核心 `Transport`。
 *
 * 核心只依赖接口；这里处理 axios 风格抛错（非 2xx 会 reject）与响应体归一。
 */
import type {
    Transport,
    TransportRequest,
    TransportResponse
} from '../adapters/host'

interface KoishiHttpLike {
    get(url: string, config?: Record<string, any>): Promise<any>
    post(url: string, data?: any, config?: Record<string, any>): Promise<any>
}

function toBytes(data: unknown): Uint8Array {
    if (data instanceof Uint8Array) return data
    if (data instanceof ArrayBuffer) return new Uint8Array(data)
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (typeof data === 'string') return Buffer.from(data, 'binary')
    if (data && typeof data === 'object' && 'data' in (data as any)) {
        return toBytes((data as any).data)
    }
    return Buffer.alloc(0)
}

export function createKoishiTransport(http: KoishiHttpLike): Transport {
    async function send(options: TransportRequest): Promise<TransportResponse> {
        const config: Record<string, any> = {
            headers: options.headers,
            timeout: options.timeoutMs,
            responseType: options.responseType === 'arraybuffer' ? 'arraybuffer' : 'json',
            signal: options.signal
        }

        try {
            const data =
                options.method === 'GET'
                    ? await http.get(options.url, config)
                    : await http.post(options.url, options.body, config)

            return {
                status: 200,
                headers: {},
                data
            }
        } catch (error: any) {
            const response = error?.response
            if (response) {
                return {
                    status: Number(response.status ?? 500),
                    headers: response.headers ?? {},
                    data: response.data
                }
            }
            throw error
        }
    }

    return {
        request: send,
        async download(url, options) {
            const config = {
                headers: options.headers,
                timeout: options.timeoutMs,
                responseType: 'arraybuffer',
                signal: options.signal
            }
            try {
                const data = await http.get(url, config)
                return {
                    bytes: toBytes(data),
                    contentType: undefined as string | undefined
                }
            } catch (error: any) {
                if (error?.response) {
                    return {
                        bytes: toBytes(error.response.data),
                        contentType: error.response.headers?.['content-type']
                    }
                }
                throw error
            }
        }
    }
}

/** 下载响应体 → 字节（供测试/代码适配器复用） */
export { toBytes }
