/**
 * 模板：`{{ expr }}` 插值层，表达式引擎来自 ./expression。
 *
 * 语义（冻结）：
 * - 整个字符串**恰好**是一个 `{{ expr }}`（前后只允许空白）→ 保留表达式原类型；
 * - 否则把所有 `{{ expr }}` 替换成字符串形式（null → 空串，对象/数组 → 紧凑 JSON，
 *   number/boolean → String()）；
 * - 没有 `{{ }}` → 原样返回字符串，`dynamic === false`；
 * - 未闭合的 `{{`、空表达式、表达式语法错误 → 编译期抛 `ExpressionError`；
 * - `{{` 与 `}}` 之间允许换行；表达式内部字符串里的 `}}` 不当作结束符
 *   （扫描时跟踪引号状态与反斜杠转义）。
 *
 * 只 import `../protocol/types` 的类型、./expression 与 Node 标准库。
 */

import type { JsonValue } from '../protocol/types'
import {
    ExpressionError,
    parseExpression,
    type CompiledExpression,
    type ExpressionContext
} from './expression'

/* -------------------------------------------------------------------------- */
/* 公共类型                                                                    */
/* -------------------------------------------------------------------------- */

export interface CompiledTemplate {
    readonly source: string
    /** 是否包含 {{ }} */
    readonly dynamic: boolean
    render(context: ExpressionContext): JsonValue
}

/* -------------------------------------------------------------------------- */
/* 片段                                                                        */
/* -------------------------------------------------------------------------- */

interface TextPart {
    readonly kind: 'text'
    readonly value: string
}

interface ExpressionPart {
    readonly kind: 'expression'
    readonly compiled: CompiledExpression
}

type Part = TextPart | ExpressionPart

/* -------------------------------------------------------------------------- */
/* 扫描                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 从 `from` 开始找结束的 `}}`。
 *
 * 单/双引号内（含 `\\` 转义）的 `}}` 不算结束，因此
 * `{{ '}}' }}`、`{{ "a}}b" }}` 都能正确闭合。找不到返回 -1。
 */
function findClose(source: string, from: number): number {
    let index = from
    let quote: string | null = null

    while (index < source.length) {
        const char = source[index]

        if (quote !== null) {
            if (char === '\\') {
                index += 2
                continue
            }
            if (char === quote) quote = null
            index += 1
            continue
        }

        if (char === '"' || char === "'") {
            quote = char
            index += 1
            continue
        }

        if (char === '}' && source[index + 1] === '}') return index

        index += 1
    }

    return -1
}

/* -------------------------------------------------------------------------- */
/* 渲染值 → 字符串                                                             */
/* -------------------------------------------------------------------------- */

function stringifyValue(value: JsonValue | undefined): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number') {
        return Number.isFinite(value) ? String(value) : ''
    }
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    try {
        return JSON.stringify(value) ?? ''
    } catch {
        return ''
    }
}

/* -------------------------------------------------------------------------- */
/* 编译产物                                                                    */
/* -------------------------------------------------------------------------- */

class CompiledTemplateImpl implements CompiledTemplate {
    readonly source: string
    readonly dynamic: boolean
    private readonly parts: readonly Part[]
    /** 整串就是单个占位时，直接返回表达式的原类型 */
    private readonly whole: CompiledExpression | null

    constructor(
        source: string,
        dynamic: boolean,
        parts: readonly Part[],
        whole: CompiledExpression | null
    ) {
        this.source = source
        this.dynamic = dynamic
        this.parts = parts
        this.whole = whole
    }

    render(context: ExpressionContext): JsonValue {
        if (this.whole !== null) return this.whole.evaluate(context)

        let output = ''
        for (const part of this.parts) {
            output +=
                part.kind === 'text'
                    ? part.value
                    : stringifyValue(part.compiled.evaluate(context))
        }
        return output
    }
}

/* -------------------------------------------------------------------------- */
/* 对外入口                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 编译模板；未闭合 `{{`、空表达式、表达式语法错误都抛 `ExpressionError`。
 * 错误 position 已换算成模板源码下标。
 */
export function compileTemplate(source: string): CompiledTemplate {
    const parts: Part[] = []
    let index = 0

    while (index < source.length) {
        const open = source.indexOf('{{', index)
        if (open < 0) {
            parts.push({ kind: 'text', value: source.slice(index) })
            break
        }

        if (open > index) {
            parts.push({ kind: 'text', value: source.slice(index, open) })
        }

        const close = findClose(source, open + 2)
        if (close < 0) {
            throw new ExpressionError('模板中的 "{{" 未闭合', open)
        }

        const raw = source.slice(open + 2, close)
        const expression = raw.trim()
        if (expression === '') {
            throw new ExpressionError('模板占位表达式为空', open)
        }

        const expressionPosition = open + 2 + (raw.length - raw.trimStart().length)

        let compiled: CompiledExpression
        try {
            compiled = parseExpression(expression)
        } catch (error) {
            if (error instanceof ExpressionError) {
                // 把表达式内相对下标换算成模板源码下标，方便定位到 adapter.json。
                throw new ExpressionError(
                    error.message,
                    expressionPosition + (error.position ?? 0)
                )
            }
            throw error
        }

        parts.push({ kind: 'expression', compiled })
        index = close + 2
    }

    const expressions = parts.filter(
        (part): part is ExpressionPart => part.kind === 'expression'
    )
    const dynamic = expressions.length > 0

    if (!dynamic) {
        return new CompiledTemplateImpl(
            source,
            false,
            [{ kind: 'text', value: source }],
            null
        )
    }

    const onlyWhitespaceOutside =
        expressions.length === 1 &&
        parts.every(
            (part) => part.kind === 'expression' || part.value.trim() === ''
        )

    return new CompiledTemplateImpl(
        source,
        true,
        parts,
        onlyWhitespaceOutside ? expressions[0].compiled : null
    )
}

/** 编译缓存：key 只有模板源码，与 context 无关。 */
const templateCache = new Map<string, CompiledTemplate>()
const TEMPLATE_CACHE_LIMIT = 256

/** 一步渲染（带编译缓存）。 */
export function renderTemplate(
    source: string,
    context: ExpressionContext
): JsonValue {
    let compiled = templateCache.get(source)
    if (compiled === undefined) {
        compiled = compileTemplate(source)
        if (templateCache.size >= TEMPLATE_CACHE_LIMIT) {
            const oldest = templateCache.keys().next()
            if (!oldest.done) templateCache.delete(oldest.value)
        }
        templateCache.set(source, compiled)
    }
    return compiled.render(context)
}
