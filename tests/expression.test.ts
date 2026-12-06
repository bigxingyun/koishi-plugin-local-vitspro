import { describe, expect, it } from 'vitest'

import {
    ExpressionError,
    evaluateExpression,
    isTruthy,
    parseExpression,
    type CompiledExpression,
    type ExpressionContext
} from '../src/mapping/expression'
import type { JsonValue } from '../src/protocol/types'

/** 一步求值（不抛错），带默认空 context。 */
function run(source: string, context: ExpressionContext = {}): JsonValue {
    return evaluateExpression(source, context)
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
/* 字面量                                                                      */
/* -------------------------------------------------------------------------- */

describe('字面量', () => {
    it('整数与小数', () => {
        expect(run('42')).toBe(42)
        expect(run('3.25')).toBe(3.25)
        expect(run('0')).toBe(0)
    })

    it('primary 允许前置负号，可叠加', () => {
        expect(run('-7')).toBe(-7)
        expect(run('-0.5')).toBe(-0.5)
        expect(run('- -3')).toBe(3)
    })

    it('布尔与 null', () => {
        expect(run('true')).toBe(true)
        expect(run('false')).toBe(false)
        expect(run('null')).toBeNull()
    })

    it('单引号与双引号字符串等价', () => {
        expect(run("'abc'")).toBe('abc')
        expect(run('"abc"')).toBe('abc')
        expect(run("'\"quoted\"'")).toBe('"quoted"')
    })

    it('字符串转义只支持 \\\\ \\\' \\" \\n \\t', () => {
        expect(run("'a\\nb\\tc'")).toBe('a\nb\tc')
        expect(run("'a\\'b'")).toBe("a'b")
        expect(run("'a\\\"b'")).toBe('a"b')
        expect(run("'a\\\\b'")).toBe('a\\b')
    })

    it('字符串里的中文与 emoji 原样保留', () => {
        expect(run("'你好😀'")).toBe('你好😀')
    })
})

/* -------------------------------------------------------------------------- */
/* 优先级与括号                                                                */
/* -------------------------------------------------------------------------- */

describe('优先级与括号', () => {
    it('&& 优先于 ||', () => {
        expect(run('true || false && false')).toBe(true)
        expect(run('(true || false) && false')).toBe(false)
    })

    it('! 优先于 &&', () => {
        expect(run('!false && true')).toBe(true)
        expect(run('!(false && true)')).toBe(true)
    })

    it('比较优先于 &&', () => {
        expect(run('1 == 1 && 2 > 1')).toBe(true)
    })

    it('加法优先于比较', () => {
        expect(run('1 + 2 == 3')).toBe(true)
        expect(run('1 + 2 > 2')).toBe(true)
    })

    it('括号改变求值顺序', () => {
        expect(run('!(1 == 2)')).toBe(true)
        expect(run('(1 + 2) + 3')).toBe(6)
    })

    it('过滤器绑定最紧，可链式书写', () => {
        expect(run("'  AbC  ' | trim | lower")).toBe('abc')
        expect(run("'a' | upper | concat('!')")).toBe('A!')
    })
})

/* -------------------------------------------------------------------------- */
/* 短路                                                                        */
/* -------------------------------------------------------------------------- */

describe('短路', () => {
    it('|| 返回第一个真值', () => {
        expect(run("'' || 'default'")).toBe('default')
        expect(run("'x' || 'y'")).toBe('x')
        expect(run('null || 0 || 2')).toBe(2)
    })

    it('&& 返回第一个假值', () => {
        expect(run("0 && 'x'")).toBe(0)
        expect(run("'' && 'x'")).toBe('')
        expect(run("'a' && 'b'")).toBe('b')
    })

    it('模板常见写法 params.x || 默认值 可用', () => {
        expect(run("params.x || 'default'", { params: {} })).toBe('default')
        expect(run("params.x || 'default'", { params: { x: 0 } })).toBe(
            'default'
        )
        expect(run("params.x || 'default'", { params: { x: 'v' } })).toBe('v')
    })

    it('短路结果保持原类型', () => {
        expect(run('false && true')).toBe(false)
        expect(run("0 || ''")).toBe('')
    })
})

/* -------------------------------------------------------------------------- */
/* 比较                                                                        */
/* -------------------------------------------------------------------------- */

describe('比较', () => {
    it('数字关系比较', () => {
        expect(run('2 > 1')).toBe(true)
        expect(run('1 >= 1')).toBe(true)
        expect(run('2 <= 1')).toBe(false)
        expect(run('1 < 2')).toBe(true)
    })

    it('字符串关系比较', () => {
        expect(run("'a' < 'b'")).toBe(true)
        expect(run("'abc' >= 'abc'")).toBe(true)
        expect(run("'b' <= 'a'")).toBe(false)
    })

    it('同类型值相等', () => {
        expect(run('1 == 1')).toBe(true)
        expect(run("'x' == 'x'")).toBe(true)
        expect(run('true == true')).toBe(true)
        expect(run('1 != 2')).toBe(true)
    })

    it('类型不同一律不相等，不抛错', () => {
        expect(run("1 == '1'")).toBe(false)
        expect(run('0 == false')).toBe(false)
        expect(run('null == 0')).toBe(false)
        expect(run("'1' != 1")).toBe(true)
    })

    it('null 只等于 null', () => {
        expect(run('null == null')).toBe(true)
        expect(run('null != null')).toBe(false)
    })

    it('对象与数组使用深比较', () => {
        expect(run('{a: 1} == {a: 1}')).toBe(true)
        expect(run('{a: 1, b: 2} == {b: 2, a: 1}')).toBe(true)
        expect(run('{a: [1]} == {a: [1]}')).toBe(true)
        expect(run('[1, [2, 3]] == [1, [2, 3]]')).toBe(true)
        expect(run('{a: 1} == {a: 2}')).toBe(false)
        expect(run('{a: 1} == {a: 1, b: 2}')).toBe(false)
        expect(run('[1] == [1, 2]')).toBe(false)
        expect(run('{a: 1} == [1]')).toBe(false)
    })

    it('!= 是深比较取反', () => {
        expect(run('{a: 1} != {a: 2}')).toBe(true)
        expect(run('{a: 1} != {a: 1}')).toBe(false)
    })

    it('关系比较不支持对象 / 类型不匹配', () => {
        expect(run('{a: 1} < {a: 2}')).toBe(false)
        expect(run('null < 1')).toBe(false)
        expect(run("1 < '2'")).toBe(false)
        expect(run('true > false')).toBe(false)
    })
})

/* -------------------------------------------------------------------------- */
/* 真值                                                                        */
/* -------------------------------------------------------------------------- */

describe('真值', () => {
    it('假值集合：false / null / undefined / 0 / "" / 空数组 / 空对象', () => {
        expect(isTruthy(false)).toBe(false)
        expect(isTruthy(null)).toBe(false)
        expect(isTruthy(undefined)).toBe(false)
        expect(isTruthy(0)).toBe(false)
        expect(isTruthy('')).toBe(false)
        expect(isTruthy([])).toBe(false)
        expect(isTruthy({})).toBe(false)
    })

    it('真值集合：非 0 数字 / 非空串 / 非空容器', () => {
        expect(isTruthy(true)).toBe(true)
        expect(isTruthy(1)).toBe(true)
        expect(isTruthy(-1)).toBe(true)
        expect(isTruthy('0')).toBe(true)
        expect(isTruthy(' ')).toBe(true)
        expect(isTruthy([0])).toBe(true)
        expect(isTruthy({ a: null })).toBe(true)
    })

    it('NaN 视为假', () => {
        expect(isTruthy(Number.NaN)).toBe(false)
    })

    it('! 使用同一套真值语义', () => {
        expect(run('![]')).toBe(true)
        expect(run('!{}')).toBe(true)
        expect(run('!0')).toBe(true)
        expect(run("!'0'")).toBe(false)
        expect(run('!!1')).toBe(true)
    })
})

/* -------------------------------------------------------------------------- */
/* 路径                                                                        */
/* -------------------------------------------------------------------------- */

describe('路径', () => {
    it('嵌套对象取值', () => {
        expect(run('user.profile.name', { user: { profile: { name: 'Ada' } } }))
            .toBe('Ada')
    })

    it('数组下标', () => {
        expect(run('list[1]', { list: [10, 20] })).toBe(20)
        expect(run("list['0']", { list: ['z'] })).toBe('z')
    })

    it('带引号的键', () => {
        expect(run("m['x-y']", { m: { 'x-y': 1 } })).toBe(1)
    })

    it('缺键返回 null', () => {
        expect(run('user.missing', { user: {} })).toBeNull()
        expect(run('user.profile.name', {})).toBeNull()
        expect(run('list[5]', { list: [1] })).toBeNull()
    })

    it('路径中途是 null / 标量时返回 null', () => {
        expect(run('user.name', { user: null })).toBeNull()
        expect(run('user.name', { user: 'text' })).toBeNull()
        expect(run('n.x', { n: 42 })).toBeNull()
    })

    it('只读 own property，原型链属性读不到', () => {
        expect(run("user['constructor']", { user: {} })).toBeNull()
        expect(run("user['toString']", { user: {} })).toBeNull()
        expect(run("user['__proto__']", { user: {} })).toBeNull()
    })

    it('裸标识符不被当作内置全局', () => {
        expect(run('process')).toBeNull()
        expect(run('process.env')).toBeNull()
        expect(run('globalThis')).toBeNull()
        expect(run('require')).toBeNull()
    })

    it('变量由 context 提供（如 now）', () => {
        expect(run('now', { now: 1700000000000 })).toBe(1700000000000)
        expect(run('now + 1', { now: 41 })).toBe(42)
    })

    it('context 里的 undefined 与缺键一样返回 null', () => {
        expect(run('a', { a: undefined })).toBeNull()
    })
})

/* -------------------------------------------------------------------------- */
/* 容器字面量                                                                  */
/* -------------------------------------------------------------------------- */

describe('对象与数组字面量', () => {
    it('对象字面量（标识符键与字符串键）', () => {
        expect(run('{a: 1, "b": "x", \'c d\': true}')).toEqual({
            a: 1,
            b: 'x',
            'c d': true
        })
    })

    it('允许尾逗号', () => {
        expect(run('{a: 1,}')).toEqual({ a: 1 })
        expect(run('[1, 2,]')).toEqual([1, 2])
    })

    it('空对象与空数组', () => {
        expect(run('{}')).toEqual({})
        expect(run('[]')).toEqual([])
    })

    it('数组字面量可混合类型并嵌套', () => {
        expect(run('[1, "a", true, null, [2]]')).toEqual([
            1,
            'a',
            true,
            null,
            [2]
        ])
    })

    it('对象字面量可嵌套并参与深比较', () => {
        expect(run('{a: {b: 2}} == {a: {b: 2}}')).toBe(true)
    })
})

/* -------------------------------------------------------------------------- */
/* 加法                                                                        */
/* -------------------------------------------------------------------------- */

describe('加法', () => {
    it('只做数字加法', () => {
        expect(run('1 + 2 + 3')).toBe(6)
        expect(run('1 + -2')).toBe(-1)
        expect(run('0.5 + 0.25')).toBe(0.75)
    })

    it('任一操作数不是 number 就返回 null（不做字符串拼接）', () => {
        expect(run("'1' + 1")).toBeNull()
        expect(run("1 + '1'")).toBeNull()
        expect(run('1 + null')).toBeNull()
        expect(run('true + 1')).toBeNull()
        expect(run('{} + 1')).toBeNull()
    })
})

/* -------------------------------------------------------------------------- */
/* 过滤器                                                                      */
/* -------------------------------------------------------------------------- */

describe('过滤器', () => {
    it('default：空值回退', () => {
        expect(run("null | default('d')")).toBe('d')
        expect(run("'' | default('d')")).toBe('d')
        expect(run("'v' | default('d')")).toBe('v')
        expect(run('missing | default(0)')).toBe(0)
    })

    it('coalesce：第一个非 null/undefined 值', () => {
        expect(run('null | coalesce(null, 0, 1)')).toBe(0)
        expect(run('null | coalesce(null, null)')).toBeNull()
        expect(run("'' | coalesce('x')")).toBe('')
    })

    it('if：三元，参数全部先求值', () => {
        expect(run("true | if('y', 'n')")).toBe('y')
        expect(run("false | if('y', 'n')")).toBe('n')
        expect(run("0 | if(1, 2)")).toBe(2)
    })

    it('map：按字符串化后的值查表', () => {
        expect(run("'a' | map({'a': 1, b: 2})")).toBe(1)
        expect(run("'z' | map({'a': 1})")).toBeNull()
        expect(run("1 | map({'1': 'one'})")).toBe('one')
    })

    it('lower / upper / trim', () => {
        expect(run("'ABC' | lower")).toBe('abc')
        expect(run("'abc' | upper")).toBe('ABC')
        expect(run("'  a  ' | trim")).toBe('a')
    })

    it('replace：字面量替换，全部替换', () => {
        expect(run("'a-b-c' | replace('-', '+')")).toBe('a+b+c')
        expect(run("'abc' | replace('', 'x')")).toBeNull()
    })

    it('concat：字符串拼接，null 视为空串', () => {
        expect(run("'a' | concat('b', null, 1, true)")).toBe('ab1true')
    })

    it('join：数组连接', () => {
        expect(run("[1, 2, 3] | join('-')")).toBe('1-2-3')
        expect(run('[1, null, 3] | join("-")')).toBe('1--3')
        expect(run("'not array' | join('-')")).toBeNull()
    })

    it('split：字符串切分（空分隔符按 code point）', () => {
        expect(run("'a/b/c' | split('/')")).toEqual(['a', 'b', 'c'])
        expect(run("'你好' | split('')")).toEqual(['你', '好'])
    })

    it('pick：只保留给定键（字符串或数组）', () => {
        expect(run("{a: 1, b: 2} | pick(['a'])")).toEqual({ a: 1 })
        expect(run("{a: 1, b: 2} | pick('b')")).toEqual({ b: 2 })
        expect(run("{a: 1, b: 2} | pick(['a', 'b', 'c'])")).toEqual({
            a: 1,
            b: 2
        })
    })

    it('omit：去掉给定键，仅对对象生效', () => {
        expect(run("{a: 1, b: 2} | omit('a')")).toEqual({ b: 2 })
        expect(run("[1, 2] | omit('a')")).toBeNull()
        expect(run("'text' | omit('a')")).toBeNull()
    })

    it('basename / dirname / extname：自己处理 / 与 \\\\', () => {
        expect(run("'/a/b/c.mp3' | basename")).toBe('c.mp3')
        expect(run("'C:\\\\a\\\\b.mp3' | basename")).toBe('b.mp3')
        expect(run("'/a/b/c.mp3' | dirname")).toBe('/a/b')
        expect(run("'a/b' | dirname")).toBe('a')
        expect(run("'/a/b/c.mp3' | extname")).toBe('.mp3')
        expect(run("'a/b' | extname")).toBe('')
    })

    it('urlencode：encodeURIComponent', () => {
        expect(run("'a b/中' | urlencode")).toBe('a%20b%2F%E4%B8%AD')
    })

    it('base64：UTF-8 字符串编码', () => {
        expect(run("'你好' | base64")).toBe('5L2g5aW9')
    })

    it('json：紧凑 JSON', () => {
        expect(run('{a: 1, b: [2, 3]} | json')).toBe('{"a":1,"b":[2,3]}')
        expect(run('null | json')).toBe('null')
    })

    it('number：类型转换', () => {
        expect(run("'42' | number")).toBe(42)
        expect(run("' 3.5 ' | number")).toBe(3.5)
        expect(run("'abc' | number")).toBeNull()
        expect(run('true | number')).toBe(1)
        expect(run('null | number')).toBeNull()
    })

    it('string：类型转换', () => {
        expect(run('42 | string')).toBe('42')
        expect(run('true | string')).toBe('true')
        expect(run('null | string')).toBe('')
        expect(run('{a: 1} | string')).toBe('{"a":1}')
    })

    it('boolean：按 DSL 真值转换', () => {
        expect(run("'x' | boolean")).toBe(true)
        expect(run("'' | boolean")).toBe(false)
        expect(run('[] | boolean')).toBe(false)
        expect(run('1 | boolean')).toBe(true)
    })

    it('truncate：按 code point 截断，CJK/emoji 安全', () => {
        expect(run("'你好世界' | truncate(2)")).toBe('你好')
        expect(run("'😀😀😀' | truncate(2)")).toBe('😀😀')
        expect(run("'abc' | truncate(10)")).toBe('abc')
        expect(run("'abc' | truncate(0)")).toBe('')
    })

    it('过滤器遇到类型不匹配返回 null 而不抛错', () => {
        expect(run('42 | lower')).toBeNull()
        expect(run('null | split(1)')).toBeNull()
        expect(run('1 | truncate("x")')).toBeNull()
    })
})

/* -------------------------------------------------------------------------- */
/* 安全限制                                                                    */
/* -------------------------------------------------------------------------- */

describe('安全限制', () => {
    it('禁止 __proto__ / constructor / prototype 作为标识符', () => {
        expect(() => parseExpression('__proto__')).toThrow(ExpressionError)
        expect(() => parseExpression('constructor')).toThrow(ExpressionError)
        expect(() => parseExpression('prototype')).toThrow(ExpressionError)
        expect(() => parseExpression('a.__proto__')).toThrow(ExpressionError)
        expect(() => parseExpression('a.constructor')).toThrow(ExpressionError)
        expect(() => parseExpression('a.prototype')).toThrow(ExpressionError)
    })

    it('对象字面量里的 __proto__ 只生成自有属性，不污染原型', () => {
        expect(run('{__proto__: {polluted: true}} | json')).toBe(
            '{"__proto__":{"polluted":true}}'
        )
        expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    })

    it('超长源码（> 2000 字符）直接拒绝', () => {
        const error = expectError(() =>
            parseExpression('1 + '.repeat(600) + '1')
        )
        expect(error.position).toBe(0)
    })

    it('嵌套超过 20 层直接拒绝', () => {
        expect(() =>
            parseExpression('('.repeat(30) + '1' + ')'.repeat(30))
        ).toThrow(ExpressionError)
    })

    it('拒绝 eval / new Function 式的语法', () => {
        expect(() => parseExpression('eval("1")')).toThrow(ExpressionError)
        expect(() => parseExpression('new Function("return 1")')).toThrow(
            ExpressionError
        )
    })
})

/* -------------------------------------------------------------------------- */
/* 语法错误                                                                    */
/* -------------------------------------------------------------------------- */

describe('语法错误与位置', () => {
    it('未知过滤器在解析期报错并带位置', () => {
        const error = expectError(() => parseExpression("'a' | nope"))
        expect(error.position).toBe(6)
    })

    it('运算符后缺少操作数', () => {
        const error = expectError(() => parseExpression('1 +'))
        expect(error.position).toBe(3)
    })

    it('括号未闭合', () => {
        const error = expectError(() => parseExpression('(1 + 2'))
        expect(error.position).toBe(6)
    })

    it('多余的记号', () => {
        const error = expectError(() => parseExpression('1 2'))
        expect(error.position).toBe(2)
    })

    it('v1 没有减法运算符', () => {
        const error = expectError(() => parseExpression('1 - 2'))
        expect(error.position).toBe(2)
    })

    it('字符串未闭合', () => {
        expect(() => parseExpression("'abc")).toThrow(ExpressionError)
    })

    it('不支持的转义', () => {
        expect(() => parseExpression("'a\\u0041'")).toThrow(ExpressionError)
    })

    it('空表达式', () => {
        expect(() => parseExpression('')).toThrow(ExpressionError)
        expect(() => parseExpression('   ')).toThrow(ExpressionError)
    })
})

/* -------------------------------------------------------------------------- */
/* 编译产物与缓存                                                              */
/* -------------------------------------------------------------------------- */

describe('编译产物与缓存', () => {
    it('CompiledExpression 暴露 source 且可重复求值', () => {
        const compiled: CompiledExpression = parseExpression('a + 1')
        expect(compiled.source).toBe('a + 1')
        expect(compiled.evaluate({ a: 1 })).toBe(2)
        expect(compiled.evaluate({ a: 41 })).toBe(42)
    })

    it('parseExpression 每次返回独立实例', () => {
        expect(parseExpression('1')).not.toBe(parseExpression('1'))
    })

    it('evaluateExpression 的缓存只按 source，不掺入 context', () => {
        expect(evaluateExpression('name', { name: 'a' })).toBe('a')
        expect(evaluateExpression('name', { name: 'b' })).toBe('b')
        expect(evaluateExpression('name', {})).toBeNull()
    })

    it('求值期不抛错：缺值 / 类型不匹配都是 null', () => {
        expect(() => evaluateExpression('missing.deep.path')).not.toThrow()
        expect(evaluateExpression('missing.deep.path')).toBeNull()
        expect(evaluateExpression("'x' + 1")).toBeNull()
    })
})
