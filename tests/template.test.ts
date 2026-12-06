import { describe, expect, it } from 'vitest'

import { ExpressionError, type ExpressionContext } from '../src/mapping/expression'
import { compileTemplate, renderTemplate } from '../src/mapping/template'
import type { JsonValue } from '../src/protocol/types'

function render(
    source: string,
    context: ExpressionContext = {}
): JsonValue {
    return renderTemplate(source, context)
}

/** 断言抛 ExpressionError 并把它返回，便于检查 position。 */
function expectError(action: () => unknown): ExpressionError {
    try {
        action()
    } catch (error) {
        if (error instanceof ExpressionError) return error
        throw error
    }
    throw new Error('期望抛出 ExpressionError，但没有抛错')
}

/* -------------------------------------------------------------------------- */
/* 整串占位：保留原类型                                                        */
/* -------------------------------------------------------------------------- */

describe('整串占位保留类型', () => {
    it('数字占位返回 number，而不是字符串', () => {
        expect(render('{{ speed }}', { speed: 1.5 })).toBe(1.5)
        expect(render('{{ n }}', { n: 0 })).toBe(0)
    })

    it('布尔占位返回 boolean', () => {
        expect(render('{{ flag }}', { flag: false })).toBe(false)
    })

    it('null 占位返回 null', () => {
        expect(render('{{ v }}', { v: null })).toBeNull()
        expect(render('{{ missing }}')).toBeNull()
    })

    it('对象与数组占位保留结构', () => {
        expect(render('{{ v }}', { v: { a: 1, b: [2] } })).toEqual({
            a: 1,
            b: [2]
        })
        expect(render('{{ v }}', { v: [1, 'a'] })).toEqual([1, 'a'])
    })

    it('占位前后只有空白仍算整串占位', () => {
        expect(render('  {{ v }}  ', { v: 42 })).toBe(42)
        expect(render('\n{{ v }}\n', { v: { a: 1 } })).toEqual({ a: 1 })
    })
})

/* -------------------------------------------------------------------------- */
/* 拼接                                                                        */
/* -------------------------------------------------------------------------- */

describe('多占位拼接', () => {
    it('多个占位拼接成字符串', () => {
        expect(render('{{ a }}-{{ b }}', { a: 'x', b: 'y' })).toBe('x-y')
        expect(render('{{a}}{{b}}', { a: 1, b: 2 })).toBe('12')
    })

    it('同一表达式多次出现', () => {
        expect(render('{{a}}-{{a}}', { a: 'x' })).toBe('x-x')
    })

    it('null 占位在拼接中是空串', () => {
        expect(render('a{{ v }}b', { v: null })).toBe('ab')
        expect(render('a{{ missing }}b')).toBe('ab')
    })

    it('对象占位在拼接中是紧凑 JSON', () => {
        expect(render('x={{ v }}', { v: { a: 1, b: [2, 3] } })).toBe(
            'x={"a":1,"b":[2,3]}'
        )
    })

    it('数组占位在拼接中是 JSON', () => {
        expect(render('v={{ v }}', { v: [1, 2] })).toBe('v=[1,2]')
    })

    it('number 与 boolean 用 String() 拼接', () => {
        expect(render('{{ n }},{{ b }}', { n: 3, b: false })).toBe('3,false')
    })

    it('过滤器链在模板中可用', () => {
        expect(render('{{ user.name | upper }}', { user: { name: 'amy' } }))
            .toBe('AMY')
        expect(render('{{ v | json }}', { v: { a: 1 } })).toBe('{"a":1}')
    })
})

/* -------------------------------------------------------------------------- */
/* 无占位                                                                      */
/* -------------------------------------------------------------------------- */

describe('没有占位', () => {
    it('原样返回字符串，dynamic 为 false', () => {
        const compiled = compileTemplate('hello world')
        expect(compiled.dynamic).toBe(false)
        expect(compiled.render({})).toBe('hello world')
    })

    it('单个花括号不是占位', () => {
        const compiled = compileTemplate('{a} 与 }} 都不算')
        expect(compiled.dynamic).toBe(false)
        expect(compiled.render({})).toBe('{a} 与 }} 都不算')
    })

    it('空模板返回空串', () => {
        expect(render('')).toBe('')
    })
})

/* -------------------------------------------------------------------------- */
/* 扫描细节                                                                    */
/* -------------------------------------------------------------------------- */

describe('占位扫描', () => {
    it('引号内的 }} 不当作结束', () => {
        expect(render("{{ '}}' }}")).toBe('}}')
        expect(render("x{{ '}}' }}y")).toBe('x}}y')
        expect(render('{{ "a}}b" }}')).toBe('a}}b')
    })

    it('占位内允许换行', () => {
        expect(render('{{\n  a\n  || b\n}}', { a: null, b: 2 })).toBe(2)
    })

    it('dynamic 反映是否含占位', () => {
        expect(compileTemplate('{{a}}').dynamic).toBe(true)
        expect(compileTemplate('x{{a}}y').dynamic).toBe(true)
        expect(compileTemplate('plain').dynamic).toBe(false)
    })
})

/* -------------------------------------------------------------------------- */
/* 编译期错误                                                                  */
/* -------------------------------------------------------------------------- */

describe('编译期错误', () => {
    it('未闭合的 {{ 报错并指向起始位置', () => {
        const error = expectError(() => compileTemplate('a {{ b'))
        expect(error.position).toBe(2)
    })

    it('空表达式报错', () => {
        expect(expectError(() => compileTemplate('{{}}')).position).toBe(0)
        expect(expectError(() => compileTemplate('{{   }}')).position).toBe(0)
        expect(expectError(() => compileTemplate('x{{ }}y')).position).toBe(1)
    })

    it('占位内语法错误的位置换算到模板源码', () => {
        const error = expectError(() => compileTemplate('{{ 1 + }}'))
        expect(error.position).toBe(6)
    })

    it('未闭合与语法错误都抛 ExpressionError', () => {
        expect(() => compileTemplate('{{ a ')).toThrow(ExpressionError)
        expect(() => compileTemplate('{{ a | nope }}')).toThrow(ExpressionError)
    })
})
