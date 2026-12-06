import { describe, expect, it } from 'vitest'
import {
    RequestLog,
    type RequestRecord,
    type RequestStage
} from '../src/engine/request-log'

function stage(name: string, ms = 1): RequestStage {
    return { name, ms, outcome: 'ok' }
}

function makeRecord(
    id: string,
    at = 1000,
    patch: Partial<RequestRecord> = {}
): RequestRecord {
    return {
        id,
        at,
        source: 'tool',
        textChars: 12,
        stages: [],
        attempts: 1,
        outcome: 'pending',
        ...patch
    }
}

describe('RequestLog 缓冲与读取', () => {
    it('超过容量丢最旧记录', () => {
        const log = new RequestLog(3)

        for (let index = 1; index <= 5; index += 1) {
            log.record(makeRecord(`r${index}`, index))
        }

        expect(log.size).toBe(3)
        expect(log.recent().map((record) => record.id)).toEqual([
            'r3',
            'r4',
            'r5'
        ])
    })

    it('默认容量 100', () => {
        const log = new RequestLog()

        for (let index = 1; index <= 105; index += 1) {
            log.record(makeRecord(`r${index}`, index))
        }

        expect(log.size).toBe(100)
        expect(log.recent()[0].id).toBe('r6')
        expect(log.recent()[99].id).toBe('r105')
    })

    it('last(n) 返回最后 n 条，last() 默认 1 条，last(0) 为空', () => {
        const log = new RequestLog()
        for (let index = 1; index <= 5; index += 1) {
            log.record(makeRecord(`r${index}`, index))
        }

        expect(log.last(2).map((record) => record.id)).toEqual(['r4', 'r5'])
        expect(log.last().map((record) => record.id)).toEqual(['r5'])
        expect(log.last(0)).toEqual([])
        expect(log.last(99)).toHaveLength(5)
    })

    it('recent() 按时间正序（与插入顺序无关）', () => {
        const log = new RequestLog()
        log.record(makeRecord('late', 300))
        log.record(makeRecord('early', 100))
        log.record(makeRecord('middle', 200))

        expect(log.recent().map((record) => record.id)).toEqual([
            'early',
            'middle',
            'late'
        ])
    })

    it('空日志的读取返回空结果', () => {
        const log = new RequestLog()

        expect(log.size).toBe(0)
        expect(log.recent()).toEqual([])
        expect(log.last(3)).toEqual([])
        expect(log.find('nope')).toBeUndefined()
    })

    it('find 能找到记录，找不到返回 undefined', () => {
        const log = new RequestLog()
        log.record(makeRecord('a', 1000))
        log.record(makeRecord('b', 2000))

        expect(log.find('a')?.textChars).toBe(12)
        expect(log.find('b')?.at).toBe(2000)
        expect(log.find('c')).toBeUndefined()
    })
})

describe('RequestLog update', () => {
    it('合并字段并替换 stages', () => {
        const log = new RequestLog()
        log.record(
            makeRecord('r1', 1000, {
                stages: [stage('resolve', 2)],
                voiceKey: 'voice:a/1',
                instanceId: 'a'
            })
        )

        log.update('r1', {
            outcome: 'audio',
            totalMs: 1234,
            attempts: 2,
            stages: [stage('synth', 100)]
        })

        const record = log.find('r1')!
        expect(record.outcome).toBe('audio')
        expect(record.totalMs).toBe(1234)
        expect(record.attempts).toBe(2)
        expect(record.stages).toEqual([stage('synth', 100)])
        // 未提供的字段保持原值
        expect(record.at).toBe(1000)
        expect(record.textChars).toBe(12)
        expect(record.instanceId).toBe('a')
        expect(record.voiceKey).toBe('voice:a/1')
    })

    it('update 的 stages 做数组拷贝，外部修改不影响记录', () => {
        const log = new RequestLog()
        log.record(makeRecord('r1'))

        const stages = [stage('a', 1)]
        log.update('r1', { stages })
        stages.push(stage('b', 2))
        stages[0].ms = 999

        const record = log.find('r1')!
        expect(record.stages).toHaveLength(1)
        expect(record.stages[0].ms).toBe(1)
    })

    it('update 不存在的 id 不抛错，也不改变 size', () => {
        const log = new RequestLog()
        log.record(makeRecord('r1'))

        expect(() => log.update('missing', { outcome: 'error' })).not.toThrow()
        expect(log.size).toBe(1)
        expect(log.find('r1')?.outcome).toBe('pending')
    })

    it('update 丢弃白名单之外的字段', () => {
        const log = new RequestLog()
        log.record(makeRecord('r1'))

        log.update('r1', {
            outcome: 'text',
            text: '机密内容',
            headers: { authorization: 'Bearer token-abc' }
        } as Partial<RequestRecord>)

        const record = log.find('r1')!
        expect(record.outcome).toBe('text')
        expect((record as any).text).toBeUndefined()
        expect((record as any).headers).toBeUndefined()
    })
})

describe('RequestLog 隐私与防御性拷贝', () => {
    it('只存文本字数，不存文本 / headers / token', () => {
        const log = new RequestLog()
        log.record({
            ...makeRecord('secret', 1000, { textChars: 5 }),
            text: '机密内容',
            headers: { authorization: 'Bearer token-abc' },
            token: 'token-abc'
        } as RequestRecord)

        const record = log.find('secret')!
        expect(record.textChars).toBe(5)
        expect((record as any).text).toBeUndefined()
        expect((record as any).headers).toBeUndefined()
        expect((record as any).token).toBeUndefined()

        const serialized = JSON.stringify(log.recent())
        expect(serialized).not.toContain('机密内容')
        expect(serialized).not.toContain('token-abc')
    })

    it('record 防御性拷贝输入对象与 stages 数组', () => {
        const log = new RequestLog()
        const stages = [stage('resolve', 2)]
        const input = makeRecord('r1', 1000, { stages })

        log.record(input)

        input.textChars = 999
        input.outcome = 'error'
        input.stages.push(stage('mutated', 3))
        input.attempts = 7

        const record = log.find('r1')!
        expect(record.textChars).toBe(12)
        expect(record.outcome).toBe('pending')
        expect(record.attempts).toBe(1)
        expect(record.stages).toEqual([stage('resolve', 2)])
    })

    it('find / recent 返回拷贝，改不动内部记录', () => {
        const log = new RequestLog()
        log.record(makeRecord('r1', 1000, { stages: [stage('a', 1)] }))

        const found = log.find('r1')!
        found.textChars = 0
        found.stages.push(stage('b', 2))

        log.recent()[0].outcome = 'error'

        const again = log.find('r1')!
        expect(again.textChars).toBe(12)
        expect(again.stages).toHaveLength(1)
        expect(again.outcome).toBe('pending')
    })

    it('clear 后日志为空，可继续写入', () => {
        const log = new RequestLog()
        log.record(makeRecord('r1'))
        log.record(makeRecord('r2', 2000))

        log.clear()
        expect(log.size).toBe(0)
        expect(log.recent()).toEqual([])

        log.record(makeRecord('r3', 3000))
        expect(log.size).toBe(1)
        expect(log.find('r3')?.id).toBe('r3')
    })
})
