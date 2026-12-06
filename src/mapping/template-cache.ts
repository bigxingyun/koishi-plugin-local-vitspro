/**
 * 模板编译缓存：适配器文件在加载时已校验过语法，运行期按 source 复用编译结果。
 * 上限 1024 条，超过直接清空（适配器定义的模板数量远小于此）。
 */
import type { JsonValue } from '../protocol/types'
import type { ExpressionContext } from './expression'
import { compileTemplate, type CompiledTemplate } from './template'

const cache = new Map<string, CompiledTemplate>()
const MAX_CACHE = 1024

export function getTemplate(source: string): CompiledTemplate {
    let compiled = cache.get(source)
    if (compiled) return compiled

    if (cache.size >= MAX_CACHE) cache.clear()
    compiled = compileTemplate(source)
    cache.set(source, compiled)
    return compiled
}

export function render(source: string, context: ExpressionContext): JsonValue {
    if (!source.includes('{{')) return source
    return getTemplate(source).render(context)
}

export function renderString(
    source: string,
    context: ExpressionContext,
    fallback = ''
): string {
    const value = render(source, context)
    if (value === null || value === undefined) return fallback
    if (typeof value === 'string') return value
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
}

/** 测试/诊断用 */
export function templateCacheSize(): number {
    return cache.size
}

export function clearTemplateCache(): void {
    cache.clear()
}
