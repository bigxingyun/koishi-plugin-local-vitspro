/**
 * 请求日志：只保留结构化摘要，**不存文本内容、不存 headers/token**。
 *
 * - 环形缓冲（默认 100 条），超过容量丢最旧。
 * - 写入/读取都做防御性拷贝，调用方改不动内部记录。
 * - `recent()` / `last()` 按时间正序。
 * - 记录字段走白名单，运行时额外塞进来的 `text` / `headers` / `token`
 *   不会进入缓冲区（见 `cloneRecord`）。
 */
import type { ErrorClass, Reason } from '../protocol/types'

export type RequestOutcomeKind = 'audio' | 'text' | 'sent' | 'error' | 'pending'

export interface RequestStage {
    name: string
    ms: number
    outcome: string
}

export interface RequestRecord {
    id: string
    at: number
    source: 'tool' | 'service' | 'command'
    textChars: number
    instanceId?: string
    adapterId?: string
    voiceKey?: string
    stages: RequestStage[]
    attempts: number
    outcome: RequestOutcomeKind
    reason?: Reason
    errorClass?: ErrorClass
    totalMs?: number
}

const DEFAULT_CAPACITY = 100

export class RequestLog {
    private readonly capacity: number
    private readonly records: RequestRecord[] = []

    constructor(capacity = DEFAULT_CAPACITY) {
        this.capacity =
            Number.isFinite(capacity) && capacity >= 1
                ? Math.floor(capacity)
                : DEFAULT_CAPACITY
    }

    get size(): number {
        return this.records.length
    }

    record(record: RequestRecord): void {
        this.records.push(cloneRecord(record))
        const overflow = this.records.length - this.capacity
        if (overflow > 0) this.records.splice(0, overflow)
    }

    update(id: string, patch: Partial<RequestRecord>): void {
        const target = this.findMutable(id)
        if (!target) return
        applyPatch(target, patch)
    }

    /** 最后 n 条（时间正序），n 默认 1 */
    last(n = 1): RequestRecord[] {
        const count = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
        if (count === 0) return []
        return this.recent().slice(-count)
    }

    /** 全部记录（时间正序） */
    recent(): RequestRecord[] {
        return [...this.records]
            .sort((a, b) => a.at - b.at)
            .map((record) => cloneRecord(record))
    }

    find(id: string): RequestRecord | undefined {
        const target = this.findMutable(id)
        return target ? cloneRecord(target) : undefined
    }

    clear(): void {
        this.records.length = 0
    }

    /** 从新到旧找，重复 id 时返回最新那条的内部引用 */
    private findMutable(id: string): RequestRecord | undefined {
        for (let index = this.records.length - 1; index >= 0; index -= 1) {
            if (this.records[index].id === id) return this.records[index]
        }
        return undefined
    }
}

/** 白名单拷贝：运行时多出来的字段（text/headers/token…）一律丢弃 */
function cloneRecord(record: RequestRecord): RequestRecord {
    const clone: RequestRecord = {
        id: record.id,
        at: record.at,
        source: record.source,
        textChars: record.textChars,
        stages: Array.isArray(record.stages)
            ? record.stages.map(cloneStage)
            : [],
        attempts: record.attempts,
        outcome: record.outcome
    }

    if (record.instanceId !== undefined) clone.instanceId = record.instanceId
    if (record.adapterId !== undefined) clone.adapterId = record.adapterId
    if (record.voiceKey !== undefined) clone.voiceKey = record.voiceKey
    if (record.reason !== undefined) clone.reason = record.reason
    if (record.errorClass !== undefined) clone.errorClass = record.errorClass
    if (record.totalMs !== undefined) clone.totalMs = record.totalMs

    return clone
}

function cloneStage(stage: RequestStage): RequestStage {
    return { name: stage.name, ms: stage.ms, outcome: stage.outcome }
}

/**
 * 合并 patch：只认白名单字段；`stages` 是**替换**并做数组拷贝。
 * 未提供的字段（undefined）不会覆盖已有值。
 */
function applyPatch(target: RequestRecord, patch: Partial<RequestRecord>): void {
    if (patch.at !== undefined) target.at = patch.at
    if (patch.source !== undefined) target.source = patch.source
    if (patch.textChars !== undefined) target.textChars = patch.textChars
    if (patch.instanceId !== undefined) target.instanceId = patch.instanceId
    if (patch.adapterId !== undefined) target.adapterId = patch.adapterId
    if (patch.voiceKey !== undefined) target.voiceKey = patch.voiceKey
    if (patch.stages !== undefined) {
        target.stages = Array.isArray(patch.stages)
            ? patch.stages.map(cloneStage)
            : []
    }
    if (patch.attempts !== undefined) target.attempts = patch.attempts
    if (patch.outcome !== undefined) target.outcome = patch.outcome
    if (patch.reason !== undefined) target.reason = patch.reason
    if (patch.errorClass !== undefined) target.errorClass = patch.errorClass
    if (patch.totalMs !== undefined) target.totalMs = patch.totalMs
}
