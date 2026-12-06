/**
 * 受限表达式 DSL（v1，语法冻结）。
 *
 * 目的：让声明式适配器（`adapter.json`）在**不执行任意代码**的前提下做少量
 * 取值、判真、拼接与类型转换。因此这里刻意只实现一个极小的表达式子集：
 *
 * - 无函数定义、无循环、无正则、无赋值、无网络/文件/环境变量读取；
 * - 不用 `eval` / `new Function`：手写词法 + 递归下降 + AST 解释；
 * - 路径只读 own property，`__proto__` / `constructor` / `prototype`
 *   作为标识符直接拒绝，dunder 键通过 `Object.defineProperty` 写入，
 *   从根上避免原型污染；
 * - 求值期**不抛错**：缺值、类型不匹配一律收敛为 `null` / `false`；
 * - 语法错误、未知过滤器、超限在 `parseExpression` 阶段抛 `ExpressionError`，
 *   这样适配器文件在加载时就能被拒绝。
 *
 * 语法（v1 冻结，不要扩张）：
 *
 * ```text
 * expr      := or
 * or        := and ("||" and)*
 * and       := not ("&&" not)*
 * not       := "!" not | cmp
 * cmp       := add (("==" | "!=" | ">" | ">=" | "<" | "<=") add)?
 * add       := filtered ("+" filtered)*
 * filtered  := primary ("|" filter)*
 * primary   := literal | path | "(" expr ")"
 * literal   := string | number | boolean | null | object | array
 * filter    := ident ("(" arg ("," arg)* ")")?
 * arg       := expr
 * path      := ident ("." ident | "[" string | number "]")*
 * ```
 *
 * 过滤器写在管道里，左侧的值作为过滤器的**第一个参数**隐式传入：
 * `'  hi ' | trim | upper` 等价于 `upper(trim('  hi '))`，
 * `x | replace('a', 'b')` 等价于 `replace(x, 'a', 'b')`。
 *
 * 注意 v1 **没有**减法/乘法/除法运算符：`-` 只作一元负号（`-5`、`-x`），
 * `a - b` 是语法错误。需要数值组合时请在上层或后续版本解决。
 *
 * 只依赖 `../protocol/types` 的类型与 Node 标准库；不 import koishi，
 * 也不 import 旧核心代码。
 */

import { Buffer } from 'node:buffer'

import type { JsonObject, JsonValue } from '../protocol/types'

/* -------------------------------------------------------------------------- */
/* 错误与公共类型                                                              */
/* -------------------------------------------------------------------------- */

/** 表达式语法/加载期错误。`position` 为出错字符的下标（可能缺失）。 */
export class ExpressionError extends Error {
    readonly position?: number

    constructor(message: string, position?: number) {
        super(message)
        this.name = 'ExpressionError'
        this.position = position
    }
}

/**
 * 表达式作用域：扁平变量表。
 *
 * 约定 `context.now`、`context.params` 之类由调用方按需提供；
 * DSL 自身不提供任何全局变量（`process`/`globalThis` 这类名字读不到东西，
 * 因为只查 own property，自然返回 `null`）。
 */
export interface ExpressionContext {
    [key: string]: JsonValue | undefined
}

/** 已编译表达式。`evaluate` 保证不抛错。 */
export interface CompiledExpression {
    readonly source: string
    evaluate(context: ExpressionContext): JsonValue
}

/* -------------------------------------------------------------------------- */
/* 安全上限                                                                    */
/* -------------------------------------------------------------------------- */

const MAX_SOURCE_LENGTH = 2000
const MAX_NODES = 2000
const MAX_DEPTH = 20
const MAX_STRING_LENGTH = 10000

/** 不允许作为标识符出现：既防原型污染，也防误读内置属性。 */
const FORBIDDEN_IDENTIFIERS: ReadonlySet<string> = new Set([
    '__proto__',
    'constructor',
    'prototype'
])

/* -------------------------------------------------------------------------- */
/* 词法                                                                        */
/* -------------------------------------------------------------------------- */

type TokenKind = 'number' | 'string' | 'ident' | 'punct' | 'eof'

interface Token {
    readonly kind: TokenKind
    /** number 为原始文本，其余为语义值 */
    readonly value: string
    readonly position: number
    /** kind === 'number' 时的数值 */
    readonly numeric?: number
}

const TWO_CHAR_PUNCT = ['||', '&&', '==', '!=', '>=', '<='] as const
const ONE_CHAR_PUNCT = '!<>+|()[]{},:.-'

function isDigit(char: string | undefined): boolean {
    return char !== undefined && char >= '0' && char <= '9'
}

function isIdentStart(char: string | undefined): boolean {
    if (char === undefined) return false
    return (
        (char >= 'A' && char <= 'Z') ||
        (char >= 'a' && char <= 'z') ||
        char === '_'
    )
}

function isIdentPart(char: string | undefined): boolean {
    return isIdentStart(char) || isDigit(char)
}

function isWhitespace(char: string): boolean {
    return char === ' ' || char === '\t' || char === '\n' || char === '\r'
}

function tokenize(source: string): Token[] {
    const tokens: Token[] = []
    let index = 0

    while (index < source.length) {
        const char = source[index]

        if (isWhitespace(char)) {
            index += 1
            continue
        }

        if (char === '"' || char === "'") {
            const start = index
            const quote = char
            let text = ''
            let closed = false
            index += 1

            while (index < source.length) {
                const current = source[index]

                if (current === '\\') {
                    const next = source[index + 1]
                    if (next === undefined) {
                        throw new ExpressionError('字符串以反斜杠结尾', index)
                    }
                    if (next === '\\') text += '\\'
                    else if (next === "'") text += "'"
                    else if (next === '"') text += '"'
                    else if (next === 'n') text += '\n'
                    else if (next === 't') text += '\t'
                    else {
                        // 转义白名单是冻结的：\uXXXX 之类一律拒绝。
                        throw new ExpressionError(
                            `不支持的转义 \\${next}`,
                            index
                        )
                    }
                    index += 2
                    continue
                }

                if (current === quote) {
                    closed = true
                    index += 1
                    break
                }

                text += current
                index += 1
            }

            if (!closed) {
                throw new ExpressionError('字符串未闭合', start)
            }
            if (text.length > MAX_STRING_LENGTH) {
                throw new ExpressionError(
                    `字符串字面量超过 ${MAX_STRING_LENGTH} 字符`,
                    start
                )
            }

            tokens.push({ kind: 'string', value: text, position: start })
            continue
        }

        if (isDigit(char)) {
            const start = index
            while (isDigit(source[index])) index += 1
            if (source[index] === '.') {
                if (!isDigit(source[index + 1])) {
                    throw new ExpressionError('小数点后缺少数字', index)
                }
                index += 1
                while (isDigit(source[index])) index += 1
            }
            const raw = source.slice(start, index)
            tokens.push({
                kind: 'number',
                value: raw,
                position: start,
                numeric: Number(raw)
            })
            continue
        }

        if (isIdentStart(char)) {
            const start = index
            while (isIdentPart(source[index])) index += 1
            tokens.push({
                kind: 'ident',
                value: source.slice(start, index),
                position: start
            })
            continue
        }

        const pair = source.slice(index, index + 2)
        if ((TWO_CHAR_PUNCT as readonly string[]).includes(pair)) {
            tokens.push({ kind: 'punct', value: pair, position: index })
            index += 2
            continue
        }

        if (ONE_CHAR_PUNCT.includes(char)) {
            tokens.push({ kind: 'punct', value: char, position: index })
            index += 1
            continue
        }

        throw new ExpressionError(`非法字符 "${char}"`, index)
    }

    tokens.push({ kind: 'eof', value: '', position: source.length })
    return tokens
}

/* -------------------------------------------------------------------------- */
/* AST                                                                         */
/* -------------------------------------------------------------------------- */

type CompareOp = '==' | '!=' | '>' | '>=' | '<' | '<='
const COMPARISON_OPS: readonly CompareOp[] = ['==', '!=', '>', '>=', '<', '<=']

type Node =
    | { readonly kind: 'literal'; readonly value: JsonValue }
    | {
          readonly kind: 'path'
          readonly name: string
          readonly segments: readonly (string | number)[]
      }
    | { readonly kind: 'list'; readonly items: readonly Node[] }
    | {
          readonly kind: 'record'
          readonly entries: readonly { key: string; value: Node }[]
      }
    | { readonly kind: 'negate'; readonly operand: Node }
    | { readonly kind: 'not'; readonly operand: Node }
    | {
          readonly kind: 'logic'
          readonly op: '||' | '&&'
          readonly left: Node
          readonly right: Node
      }
    | {
          readonly kind: 'compare'
          readonly op: CompareOp
          readonly left: Node
          readonly right: Node
      }
    | { readonly kind: 'add'; readonly left: Node; readonly right: Node }
    | {
          readonly kind: 'filter'
          readonly name: string
          readonly subject: Node
          readonly args: readonly Node[]
      }

/* -------------------------------------------------------------------------- */
/* 语法分析                                                                    */
/* -------------------------------------------------------------------------- */

class Parser {
    private readonly tokens: Token[]
    private index = 0
    private nodeCount = 0
    private depth = 0

    constructor(source: string) {
        this.tokens = tokenize(source)
    }

    parse(): Node {
        const root = this.parseExpression()
        const token = this.peek()
        if (token.kind !== 'eof') {
            throw new ExpressionError(`意外的记号 "${token.value}"`, token.position)
        }
        return root
    }

    /* ---------------------------------------------------------------- 工具 */

    private peek(offset = 0): Token {
        const position = this.index + offset
        return this.tokens[Math.min(position, this.tokens.length - 1)]
    }

    private next(): Token {
        const token = this.peek()
        if (token.kind !== 'eof') this.index += 1
        return token
    }

    private matchPunct(value: string): boolean {
        const token = this.peek()
        if (token.kind !== 'punct' || token.value !== value) return false
        this.index += 1
        return true
    }

    private expectPunct(value: string): void {
        const token = this.peek()
        if (token.kind !== 'punct' || token.value !== value) {
            throw new ExpressionError(
                `期望 "${value}"，实际${token.kind === 'eof' ? '表达式结束' : `为 "${token.value}"`}`,
                token.position
            )
        }
        this.index += 1
    }

    /** 记录 AST 节点数，防止构造出过大的树。 */
    private track<T extends Node>(node: T): T {
        this.nodeCount += 1
        if (this.nodeCount > MAX_NODES) {
            throw new ExpressionError(
                `表达式节点数超过 ${MAX_NODES}`,
                this.peek().position
            )
        }
        return node
    }

    /** 递归进入下一层：同时做深度限制。 */
    private nested<T>(run: () => T): T {
        this.depth += 1
        if (this.depth > MAX_DEPTH) {
            throw new ExpressionError(
                `表达式嵌套超过 ${MAX_DEPTH} 层`,
                this.peek().position
            )
        }
        try {
            return run()
        } finally {
            this.depth -= 1
        }
    }

    private assertSafeIdentifier(name: string, position: number): void {
        if (FORBIDDEN_IDENTIFIERS.has(name)) {
            throw new ExpressionError(`不允许的标识符 "${name}"`, position)
        }
    }

    /* ------------------------------------------------------------ 优先级 */

    private parseExpression(): Node {
        return this.parseOr()
    }

    private parseOr(): Node {
        let left = this.parseAnd()
        while (this.matchPunct('||')) {
            const right = this.parseAnd()
            left = this.track({ kind: 'logic', op: '||', left, right })
        }
        return left
    }

    private parseAnd(): Node {
        let left = this.parseNot()
        while (this.matchPunct('&&')) {
            const right = this.parseNot()
            left = this.track({ kind: 'logic', op: '&&', left, right })
        }
        return left
    }

    private parseNot(): Node {
        if (this.matchPunct('!')) {
            const operand = this.nested(() => this.parseNot())
            return this.track({ kind: 'not', operand })
        }
        return this.parseComparison()
    }

    private parseComparison(): Node {
        const left = this.parseAdd()
        const token = this.peek()
        if (token.kind === 'punct') {
            const op = token.value as CompareOp
            if (COMPARISON_OPS.includes(op)) {
                this.index += 1
                const right = this.parseAdd()
                return this.track({ kind: 'compare', op, left, right })
            }
        }
        return left
    }

    private parseAdd(): Node {
        let left = this.parseFiltered()
        while (this.matchPunct('+')) {
            const right = this.parseFiltered()
            left = this.track({ kind: 'add', left, right })
        }
        return left
    }

    private parseFiltered(): Node {
        let subject = this.parsePrimary()
        while (this.matchPunct('|')) {
            const name = this.parseFilterName()
            const args: Node[] = []
            if (this.matchPunct('(')) {
                if (!this.matchPunct(')')) {
                    args.push(this.nested(() => this.parseExpression()))
                    while (this.matchPunct(',')) {
                        args.push(this.nested(() => this.parseExpression()))
                    }
                    this.expectPunct(')')
                }
            }
            subject = this.track({ kind: 'filter', name, subject, args })
        }
        return subject
    }

    private parseFilterName(): string {
        const token = this.next()
        if (token.kind !== 'ident') {
            throw new ExpressionError('期望过滤器名', token.position)
        }
        if (!Object.hasOwn(FILTERS, token.value)) {
            throw new ExpressionError(`未知过滤器 "${token.value}"`, token.position)
        }
        return token.value
    }

    /* ------------------------------------------------------------ primary */

    private parsePrimary(): Node {
        const token = this.peek()

        if (token.kind === 'punct') {
            if (token.value === '-') {
                this.index += 1
                const operand = this.nested(() => this.parsePrimary())
                return this.track({ kind: 'negate', operand })
            }
            if (token.value === '(') {
                this.index += 1
                const inner = this.nested(() => this.parseExpression())
                this.expectPunct(')')
                return inner
            }
            if (token.value === '[') return this.parseList()
            if (token.value === '{') return this.parseRecord()
        }

        if (token.kind === 'number') {
            this.index += 1
            return this.track({ kind: 'literal', value: token.numeric ?? 0 })
        }

        if (token.kind === 'string') {
            this.index += 1
            return this.track({ kind: 'literal', value: token.value })
        }

        if (token.kind === 'ident') {
            if (token.value === 'true') {
                this.index += 1
                return this.track({ kind: 'literal', value: true })
            }
            if (token.value === 'false') {
                this.index += 1
                return this.track({ kind: 'literal', value: false })
            }
            if (token.value === 'null') {
                this.index += 1
                return this.track({ kind: 'literal', value: null })
            }
            return this.parsePath()
        }

        throw new ExpressionError(
            token.kind === 'eof'
                ? '表达式意外结束'
                : `意外的记号 "${token.value}"`,
            token.position
        )
    }

    private parsePath(): Node {
        const head = this.next()
        if (head.kind !== 'ident') {
            throw new ExpressionError('期望标识符', head.position)
        }
        this.assertSafeIdentifier(head.value, head.position)

        const segments: (string | number)[] = []

        for (;;) {
            if (this.matchPunct('.')) {
                const segment = this.next()
                if (segment.kind !== 'ident') {
                    throw new ExpressionError('期望属性名', segment.position)
                }
                this.assertSafeIdentifier(segment.value, segment.position)
                segments.push(segment.value)
                continue
            }

            if (this.matchPunct('[')) {
                const key = this.next()
                if (key.kind === 'string') {
                    segments.push(key.value)
                    this.expectPunct(']')
                    continue
                }
                if (key.kind === 'number') {
                    const numeric = key.numeric ?? 0
                    if (!Number.isInteger(numeric) || numeric < 0) {
                        throw new ExpressionError(
                            '数组下标必须是非负整数',
                            key.position
                        )
                    }
                    segments.push(numeric)
                    this.expectPunct(']')
                    continue
                }
                throw new ExpressionError('下标必须是字符串或数字', key.position)
            }

            break
        }

        return this.track({ kind: 'path', name: head.value, segments })
    }

    private parseList(): Node {
        this.expectPunct('[')
        const items: Node[] = []

        if (!this.matchPunct(']')) {
            for (;;) {
                items.push(this.nested(() => this.parseExpression()))
                if (this.matchPunct(',')) {
                    if (this.matchPunct(']')) break
                    continue
                }
                this.expectPunct(']')
                break
            }
        }

        return this.track({ kind: 'list', items })
    }

    private parseRecord(): Node {
        this.expectPunct('{')
        const entries: { key: string; value: Node }[] = []

        if (!this.matchPunct('}')) {
            for (;;) {
                const token = this.next()
                let key: string
                if (token.kind === 'ident' || token.kind === 'string') {
                    key = token.value
                } else {
                    throw new ExpressionError(
                        '对象键必须是标识符或字符串',
                        token.position
                    )
                }

                this.expectPunct(':')
                const value = this.nested(() => this.parseExpression())
                entries.push({ key, value })

                if (this.matchPunct(',')) {
                    if (this.matchPunct('}')) break
                    continue
                }
                this.expectPunct('}')
                break
            }
        }

        return this.track({ kind: 'record', entries })
    }
}

/* -------------------------------------------------------------------------- */
/* 求值                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 布尔真值：`false / null / undefined / 0 / "" / 空数组 / 空对象` 为假。
 *
 * 与 JS 的唯一差别：空数组/空对象在这里是**假**（JSON 声明式的直觉），
 * 其余（非 0 数字、非空串、非空容器）为真。NaN 也当假。
 */
export function isTruthy(value: JsonValue | undefined): boolean {
    if (value === null || value === undefined) return false
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value)
    if (typeof value === 'string') return value.length > 0
    if (Array.isArray(value)) return value.length > 0
    return Object.keys(value).length > 0
}

function resolvePath(
    context: ExpressionContext,
    name: string,
    segments: readonly (string | number)[]
): JsonValue {
    if (!Object.hasOwn(context, name)) return null

    let current: JsonValue | undefined = context[name]

    for (const segment of segments) {
        if (current === null || current === undefined) return null
        if (typeof current !== 'object') return null

        const key = typeof segment === 'number' ? String(segment) : segment
        if (!Object.hasOwn(current, key)) return null

        const record = current as unknown as Record<string, JsonValue | undefined>
        const next = record[key]
        if (next === undefined) return null
        current = next
    }

    return current === undefined ? null : current
}

function deepEqual(left: JsonValue, right: JsonValue): boolean {
    if (left === right) return true
    if (left === null || right === null) return false
    if (typeof left !== typeof right) return false

    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right)) return false
        if (left.length !== right.length) return false
        for (let index = 0; index < left.length; index += 1) {
            if (!deepEqual(left[index], right[index])) return false
        }
        return true
    }

    if (typeof left === 'object') {
        const leftRecord = left
        const rightRecord = right as JsonObject
        const leftKeys = Object.keys(leftRecord)
        const rightKeys = Object.keys(rightRecord)
        if (leftKeys.length !== rightKeys.length) return false

        for (const key of leftKeys) {
            if (!Object.hasOwn(rightRecord, key)) return false
            const leftValue = leftRecord[key]
            const rightValue = rightRecord[key]
            if (!deepEqual(leftValue, rightValue)) return false
        }
        return true
    }

    return false
}

/**
 * 把 `-1 / 0 / 1` 的比较结果翻译成关系运算符。
 * 数值与字符串共用，避免对 `number | string` 直接做 `<`。
 */
function compareOrder(op: CompareOp, order: number): boolean {
    switch (op) {
        case '>':
            return order > 0
        case '>=':
            return order >= 0
        case '<':
            return order < 0
        case '<=':
            return order <= 0
        default:
            return false
    }
}

function compareValues(
    op: CompareOp,
    left: JsonValue,
    right: JsonValue
): boolean {
    if (op === '==' || op === '!=') {
        const equal = deepEqual(left, right)
        return op === '==' ? equal : !equal
    }

    // 关系比较只对同类型的 number / string 有定义；
    // 类型不同（含对象、boolean、null）一律 false，绝不抛错。
    if (typeof left === 'number' && typeof right === 'number') {
        return compareOrder(op, left - right)
    }
    if (typeof left === 'string' && typeof right === 'string') {
        const order = left < right ? -1 : left > right ? 1 : 0
        return compareOrder(op, order)
    }
    return false
}

function defineValue(target: JsonObject, key: string, value: JsonValue): void {
    // 用 defineProperty 而不是 `target[key] = value`：
    // 即使 key 是 "__proto__"，也只会生成普通自有属性，不会改原型。
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    })
}

function evaluateNode(node: Node, context: ExpressionContext): JsonValue {
    switch (node.kind) {
        case 'literal':
            return node.value

        case 'path':
            return resolvePath(context, node.name, node.segments)

        case 'list':
            return node.items.map((item) => evaluateNode(item, context))

        case 'record': {
            const record: JsonObject = {}
            for (const entry of node.entries) {
                defineValue(record, entry.key, evaluateNode(entry.value, context))
            }
            return record
        }

        case 'negate': {
            const value = evaluateNode(node.operand, context)
            return typeof value === 'number' && Number.isFinite(value)
                ? -value
                : null
        }

        case 'not':
            return !isTruthy(evaluateNode(node.operand, context))

        case 'logic': {
            const left = evaluateNode(node.left, context)
            if (node.op === '||') {
                return isTruthy(left) ? left : evaluateNode(node.right, context)
            }
            return isTruthy(left) ? evaluateNode(node.right, context) : left
        }

        case 'compare': {
            const left = evaluateNode(node.left, context)
            const right = evaluateNode(node.right, context)
            return compareValues(node.op, left, right)
        }

        case 'add': {
            const left = evaluateNode(node.left, context)
            const right = evaluateNode(node.right, context)
            if (typeof left !== 'number' || typeof right !== 'number') {
                return null
            }
            const sum = left + right
            return Number.isFinite(sum) ? sum : null
        }

        case 'filter': {
            const subject = evaluateNode(node.subject, context)
            const args = node.args.map((arg) => evaluateNode(arg, context))
            return applyFilter(node.name, subject, args)
        }
    }
}

/* -------------------------------------------------------------------------- */
/* 过滤器                                                                      */
/* -------------------------------------------------------------------------- */

type Filter = (
    subject: JsonValue,
    args: readonly (JsonValue | undefined)[]
) => JsonValue

function isBlank(value: JsonValue | undefined): boolean {
    return value === null || value === undefined || value === ''
}

/** 展示/拼接用字符串化：null 视为空串，对象用紧凑 JSON。 */
function toDisplayString(value: JsonValue | undefined): string {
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

/** `map` 的键：字符串原样，其余按紧凑字符串化（null 记为 "null"）。 */
function lookupKey(value: JsonValue | undefined): string {
    if (typeof value === 'string') return value
    if (value === null || value === undefined) return 'null'
    return toDisplayString(value)
}

function asRecord(value: JsonValue | undefined): JsonObject | null {
    if (value === null || value === undefined) return null
    if (typeof value !== 'object') return null
    if (Array.isArray(value)) return null
    return value
}

/** `pick`/`omit` 的键：单个字符串、字符串数组或多个字符串参数。 */
function collectKeys(args: readonly (JsonValue | undefined)[]): string[] | null {
    const keys: string[] = []
    for (const arg of args) {
        if (typeof arg === 'string') {
            keys.push(arg)
            continue
        }
        if (Array.isArray(arg)) {
            for (const item of arg) {
                if (typeof item !== 'string') return null
                keys.push(item)
            }
            continue
        }
        return null
    }
    return keys
}

function copyRecord(
    source: JsonObject,
    keep: (key: string) => boolean
): JsonObject {
    const result: JsonObject = {}
    for (const key of Object.keys(source)) {
        if (!keep(key)) continue
        defineValue(result, key, source[key])
    }
    return result
}

function asStringFilter(transform: (text: string) => string): Filter {
    return (subject) => (typeof subject === 'string' ? transform(subject) : null)
}

function isSeparator(char: string | undefined): boolean {
    return char === '/' || char === '\\'
}

function basenameOf(input: string): string {
    let end = input.length
    while (end > 0 && isSeparator(input[end - 1])) end -= 1
    if (end === 0) return ''

    let start = end
    while (start > 0 && !isSeparator(input[start - 1])) start -= 1
    return input.slice(start, end)
}

function dirnameOf(input: string): string {
    if (input === '') return ''

    let end = input.length
    while (end > 0 && isSeparator(input[end - 1])) end -= 1
    if (end === 0) return '/'

    let cut = end
    while (cut > 0 && !isSeparator(input[cut - 1])) cut -= 1
    if (cut === 0) return '.'

    let dirEnd = cut
    while (dirEnd > 1 && isSeparator(input[dirEnd - 1])) dirEnd -= 1
    return input.slice(0, dirEnd)
}

function extnameOf(input: string): string {
    const base = basenameOf(input)
    const dot = base.lastIndexOf('.')
    if (dot <= 0) return ''
    return base.slice(dot)
}

const FILTERS: Record<string, Filter | undefined> = {
    /** 空值（null / undefined / ''）回退到第二个参数；无参数时回退为 null。 */
    default: (subject, args) => (isBlank(subject) ? (args[0] ?? null) : subject),

    /** 返回第一个非 null/undefined 的值。 */
    coalesce: (subject, args) => {
        for (const value of [subject, ...args]) {
            if (value !== null && value !== undefined) return value
        }
        return null
    },

    /** 管道值当条件：`cond | if(a, b)`。参数全部先求值，无副作用。 */
    if: (subject, args) => (isTruthy(subject) ? (args[0] ?? null) : (args[1] ?? null)),

    /** 按字符串化的值查表，未命中返回 null。 */
    map: (subject, args) => {
        const table = asRecord(args[0])
        if (table === null) return null
        const key = lookupKey(subject)
        if (!Object.hasOwn(table, key)) return null
        return table[key]
    },

    lower: asStringFilter((text) => text.toLowerCase()),
    upper: asStringFilter((text) => text.toUpperCase()),
    trim: asStringFilter((text) => text.trim()),

    /** 字面量替换，全部替换；search 为空串时返回 null（避免无意义死循环语义）。 */
    replace: (subject, args) => {
        if (typeof subject !== 'string') return null
        const search = args[0]
        const replacement = args[1]
        if (typeof search !== 'string' || typeof replacement !== 'string') {
            return null
        }
        if (search === '') return null
        return subject.split(search).join(replacement)
    },

    /** 字符串拼接：null/undefined 视为空串。 */
    concat: (subject, args) =>
        [subject, ...args].map((item) => toDisplayString(item)).join(''),

    /** 数组连接成字符串；默认分隔符 ','。 */
    join: (subject, args) => {
        if (!Array.isArray(subject)) return null
        const separator = args[0] ?? ','
        if (typeof separator !== 'string') return null
        return subject.map((item) => toDisplayString(item)).join(separator)
    },

    /** 字符串按分隔符切分；空分隔符按 code point 切分。 */
    split: (subject, args) => {
        if (typeof subject !== 'string') return null
        const separator = args[0] ?? ''
        if (typeof separator !== 'string') return null
        if (separator === '') return Array.from(subject)
        return subject.split(separator)
    },

    /** 只保留给定键，仅对对象生效。 */
    pick: (subject, args) => {
        const record = asRecord(subject)
        const keys = collectKeys(args)
        if (record === null || keys === null) return null
        const selected = new Set(keys)
        return copyRecord(record, (key) => selected.has(key))
    },

    /** 去掉给定键，仅对对象生效。 */
    omit: (subject, args) => {
        const record = asRecord(subject)
        const keys = collectKeys(args)
        if (record === null || keys === null) return null
        const removed = new Set(keys)
        return copyRecord(record, (key) => !removed.has(key))
    },

    basename: (subject) =>
        typeof subject === 'string' ? basenameOf(subject) : null,

    dirname: (subject) =>
        typeof subject === 'string' ? dirnameOf(subject) : null,

    extname: (subject) =>
        typeof subject === 'string' ? extnameOf(subject) : null,

    /** encodeURIComponent；孤立代理项会抛错，这里收敛为 null。 */
    urlencode: (subject) => {
        try {
            return encodeURIComponent(toDisplayString(subject))
        } catch {
            return null
        }
    },

    /** UTF-8 字符串 → base64。 */
    base64: (subject) =>
        Buffer.from(toDisplayString(subject), 'utf8').toString('base64'),

    /** 紧凑 JSON。 */
    json: (subject) => {
        try {
            return JSON.stringify(subject) ?? 'null'
        } catch {
            return null
        }
    },

    /** 类型转换：number；不可转化返回 null。 */
    number: (subject) => {
        if (typeof subject === 'number') {
            return Number.isFinite(subject) ? subject : null
        }
        if (typeof subject === 'boolean') return subject ? 1 : 0
        if (typeof subject === 'string') {
            const text = subject.trim()
            if (text === '') return null
            const parsed = Number(text)
            return Number.isFinite(parsed) ? parsed : null
        }
        return null
    },

    /** 类型转换：string（null 视为空串，对象用紧凑 JSON）。 */
    string: (subject) => toDisplayString(subject),

    /** 类型转换：boolean（DSL 真值语义）。 */
    boolean: (subject) => isTruthy(subject),

    /** 按 code point 截断，CJK/emoji 安全；n 非法时返回 null。 */
    truncate: (subject, args) => {
        if (typeof subject !== 'string') return null
        const limit = args[0]
        if (typeof limit !== 'number' || !Number.isFinite(limit)) return null
        const size = Math.max(0, Math.floor(limit))
        return Array.from(subject).slice(0, size).join('')
    }
}

function applyFilter(
    name: string,
    subject: JsonValue,
    args: readonly (JsonValue | undefined)[]
): JsonValue {
    const filter = FILTERS[name]
    if (filter === undefined) return null
    try {
        return filter(subject, args)
    } catch {
        // 过滤器必须是纯函数且不抛错：任何意外都收敛为 null。
        return null
    }
}

/* -------------------------------------------------------------------------- */
/* 编译产物                                                                    */
/* -------------------------------------------------------------------------- */

class ParsedExpression implements CompiledExpression {
    readonly source: string
    private readonly root: Node

    constructor(source: string, root: Node) {
        this.source = source
        this.root = root
    }

    evaluate(context: ExpressionContext): JsonValue {
        try {
            return evaluateNode(this.root, context ?? {})
        } catch {
            // 求值期绝不向调用方抛错。
            return null
        }
    }
}

/* -------------------------------------------------------------------------- */
/* 对外入口                                                                    */
/* -------------------------------------------------------------------------- */

/** 编译表达式；语法/安全限制错误抛 `ExpressionError`（带 position）。 */
export function parseExpression(source: string): CompiledExpression {
    if (typeof source !== 'string') {
        throw new ExpressionError('表达式必须是字符串', 0)
    }
    if (source.length > MAX_SOURCE_LENGTH) {
        throw new ExpressionError(
            `表达式长度超过 ${MAX_SOURCE_LENGTH} 字符`,
            0
        )
    }

    const root = new Parser(source).parse()
    return new ParsedExpression(source, root)
}

/** 编译缓存：key 只有 source，绝不掺入 context。 */
const compiledCache = new Map<string, CompiledExpression>()
const COMPILED_CACHE_LIMIT = 256

function compileCached(source: string): CompiledExpression {
    const cached = compiledCache.get(source)
    if (cached !== undefined) return cached

    const compiled = parseExpression(source)
    if (compiledCache.size >= COMPILED_CACHE_LIMIT) {
        const oldest = compiledCache.keys().next()
        if (!oldest.done) compiledCache.delete(oldest.value)
    }
    compiledCache.set(source, compiled)
    return compiled
}

/** 一步求值（带编译缓存）。求值期不会抛错。 */
export function evaluateExpression(
    source: string,
    context: ExpressionContext
): JsonValue {
    return compileCached(source).evaluate(context)
}
