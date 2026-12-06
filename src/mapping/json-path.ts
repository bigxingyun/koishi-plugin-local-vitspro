/**
 * 极简 JSON 路径读取：支持 `$.a.b[0]`、`a.b`、`$`。
 * 只读，不存在返回 undefined；不做表达式求值。
 */
export function getByPath(value: unknown, path: string | undefined): unknown {
    if (path === undefined || path === '' || path === '$') return value

    const normalized = path.startsWith('$') ? path.slice(1) : path
    const tokens: Array<string | number> = []
    const pattern = /\.?([^.[\]]+)|\[(\d+)\]|\["([^"]*)"\]|\['([^']*)'\]/g
    let match: RegExpExecArray | null

    while ((match = pattern.exec(normalized))) {
        if (match[2] !== undefined) tokens.push(Number(match[2]))
        else if (match[3] !== undefined) tokens.push(match[3])
        else if (match[4] !== undefined) tokens.push(match[4])
        else tokens.push(match[1])
    }

    let current: unknown = value
    for (const token of tokens) {
        if (current === null || current === undefined) return undefined
        if (typeof token === 'number') {
            if (!Array.isArray(current)) return undefined
            current = current[token]
        } else {
            if (typeof current !== 'object') return undefined
            if (!Object.prototype.hasOwnProperty.call(current, token)) {
                return undefined
            }
            current = (current as Record<string, unknown>)[token]
        }
    }
    return current
}
