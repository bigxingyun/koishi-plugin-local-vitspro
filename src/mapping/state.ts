/**
 * 适配器实例状态：`capture` 写入、表达式 `state.*` 读取、`cache` 去重。
 *
 * 每实例一份、内存内、重载即清空；键上限 100；不落盘、不打印。
 */
import type { JsonValue } from '../protocol/types'
import { getByPath } from './json-path'

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T
}

/** 只接受 JSON 值（undefined/函数/symbol 一律拒绝） */
function isJsonValue(value: unknown): value is JsonValue {
    if (value === null) return true
    const type = typeof value
    if (type === 'string' || type === 'boolean') return true
    if (type === 'number') return Number.isFinite(value as number)
    if (Array.isArray(value)) return value.every(isJsonValue)
    if (type === 'object') {
        return Object.values(value as Record<string, unknown>).every(isJsonValue)
    }
    return false
}

export class AdapterState {
    private readonly values = new Map<string, JsonValue>()

    constructor(private readonly maxKeys = 100) {}

    get(key: string): JsonValue | undefined {
        return this.values.get(key)
    }

    has(key: string): boolean {
        return this.values.has(key)
    }

    set(key: string, value: unknown): boolean {
        if (!key) return false
        if (value === undefined) {
            this.values.delete(key)
            return true
        }
        if (!isJsonValue(value)) return false
        if (!this.values.has(key) && this.values.size >= this.maxKeys) {
            return false
        }
        this.values.set(key, clone(value))
        return true
    }

    delete(key: string): void {
        this.values.delete(key)
    }

    /**
     * 从响应体按 `{ stateKey: '$.path' }` 抓值。
     * 路径不存在时忽略（返回 false），不抛错。
     */
    capture(
        mapping: Record<string, string> | undefined,
        payload: unknown
    ): boolean {
        if (!mapping) return false
        let captured = false
        for (const [key, path] of Object.entries(mapping)) {
            const value = getByPath(payload, path)
            if (value === undefined) continue
            if (this.set(key, value)) captured = true
        }
        return captured
    }

    snapshot(): Record<string, JsonValue> {
        const out: Record<string, JsonValue> = {}
        for (const [key, value] of this.values) out[key] = clone(value)
        return out
    }

    get size(): number {
        return this.values.size
    }

    clear(): void {
        this.values.clear()
    }
}

/** prepare 步骤的 cache 标记；命中即跳过该步 */
export class PrepareCache {
    private readonly keys = new Set<string>()

    has(key: string | undefined): boolean {
        return key !== undefined && this.keys.has(key)
    }

    add(key: string | undefined): void {
        if (key) this.keys.add(key)
    }

    clear(): void {
        this.keys.clear()
    }

    get size(): number {
        return this.keys.size
    }
}
