/**
 * 讲者映射：远端列表 / 手动默认档 → `VoiceDescriptor`。
 *
 * 不解释厂商字段；未声明的字段统统进 `params`，保证「反向带回」不丢信息。
 */
import type { JsonObject, VoiceDescriptor } from '../protocol/types'
import type { ListVoicesSpec, VoiceInput } from './definition'
import { getByPath } from './json-path'
import { renderDeep } from './request'
import type { MappingContext } from './request'

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeLanguages(input: unknown): string[] {
    if (!Array.isArray(input)) return []
    const out: string[] = []
    for (const item of input) {
        if (typeof item !== 'string') continue
        const value = item.trim()
        if (!value) continue
        const normalized = value.length === 2 ? value.toUpperCase() : value
        if (!out.includes(normalized)) out.push(normalized)
    }
    return out
}

function normalizeGender(
    value: unknown
): VoiceDescriptor['gender'] | undefined {
    if (value === 'male' || value === 'female' || value === 'neutral') {
        return value
    }
    return undefined
}

function toParams(value: unknown): JsonObject | undefined {
    if (!isObject(value)) return undefined
    try {
        // 只保留 JSON 可序列化内容
        return JSON.parse(JSON.stringify(value)) as JsonObject
    } catch {
        return undefined
    }
}

/** 手动/预设里的参数档 */
export function normalizeVoices(
    inputs: VoiceInput[] | undefined,
    fallbackLanguages: string[] = []
): VoiceDescriptor[] {
    if (!Array.isArray(inputs)) return []

    const out: VoiceDescriptor[] = []
    for (const input of inputs) {
        if (!isObject(input)) continue
        const name = String(input.name ?? input.id ?? '').trim()
        if (!name) continue
        const id = String(input.id ?? name).trim()
        const descriptor: VoiceDescriptor = {
            id,
            name,
            languages: normalizeLanguages(input.languages).length
                ? normalizeLanguages(input.languages)
                : fallbackLanguages
        }
        if (input.displayName) descriptor.displayName = String(input.displayName)
        if (Array.isArray(input.styles) && input.styles.length) {
            descriptor.styles = input.styles.map(String)
        }
        if (input.sampleUrl) descriptor.sampleUrl = String(input.sampleUrl)
        const gender = normalizeGender(input.gender)
        if (gender) descriptor.gender = gender
        const params = toParams(input.params)
        if (params) descriptor.params = params
        out.push(descriptor)
    }
    return out
}

/**
 * 远端列表 → 描述符。`map` 存在时按模板逐项渲染（上下文含 `item`/`index`）；
 * 否则按通用字段名猜测，未识别字段全部塞进 `params`。
 */
export function mapRemoteVoices(
    payload: unknown,
    response: NonNullable<ListVoicesSpec['response']> | undefined,
    context: MappingContext,
    fallbackLanguages: string[] = []
): VoiceDescriptor[] {
    const raw = getByPath(payload, response?.list ?? '$')
    let items: unknown[] = []

    if (Array.isArray(raw)) {
        items = raw
    } else if (Array.isArray(getByPath(payload, '$.data'))) {
        items = getByPath(payload, '$.data') as unknown[]
    } else if (isObject(raw)) {
        // 分组列表：{ VITS: [...], BERT-VITS2: [...] }，把组名放进 params.group
        for (const [group, value] of Object.entries(raw)) {
            if (!Array.isArray(value)) continue
            for (const item of value) {
                if (isObject(item)) items.push({ ...item, group })
            }
        }
    }

    const out: VoiceDescriptor[] = []
    items.forEach((item, index) => {
        if (!isObject(item)) return
        if (item.enabled === false) return
        if (item.status === 'disabled') return

        let mapped: Record<string, unknown>
        if (response?.map && Object.keys(response.map).length) {
            const rendered = renderDeep(response.map, {
                ...context,
                item: item as never,
                index
            })
            mapped = isObject(rendered) ? rendered : {}
        } else {
            mapped = { ...item }
        }

        const name = String(
            mapped.name ?? mapped.displayName ?? mapped.id ?? ''
        ).trim()
        if (!name) return

        const descriptor: VoiceDescriptor = {
            id: String(mapped.id ?? name).trim(),
            name,
            languages: normalizeLanguages(
                mapped.languages ?? mapped.lang ?? mapped.language
            )
        }

        if (descriptor.languages.length === 0) {
            descriptor.languages = [...fallbackLanguages]
        }

        if (mapped.displayName) descriptor.displayName = String(mapped.displayName)
        const styles = mapped.styles ?? mapped.emotions
        if (Array.isArray(styles) && styles.length) {
            descriptor.styles = styles.map(String)
        }
        if (mapped.sampleUrl) descriptor.sampleUrl = String(mapped.sampleUrl)
        const gender = normalizeGender(mapped.gender)
        if (gender) descriptor.gender = gender

        const params = toParams(mapped.params ?? item)
        if (params) descriptor.params = params

        descriptor.raw = item
        out.push(descriptor)
    })

    return out
}

/**
 * 合并参数档：预设默认值 < 实例 voices < 远端列表 < 选中档。
 * 同 `id` 合并（后者覆盖前者），`params` 浅合并。
 */
export function mergeVoices(
    ...groups: Array<VoiceDescriptor[] | undefined>
): VoiceDescriptor[] {
    const order: string[] = []
    const map = new Map<string, VoiceDescriptor>()

    for (const group of groups) {
        if (!group) continue
        for (const voice of group) {
            const key = voiceKeyOf(voice)
            const existing = map.get(key)
            if (!existing) {
                order.push(key)
                map.set(key, { ...voice })
                continue
            }
            map.set(key, {
                ...existing,
                ...voice,
                languages: voice.languages.length
                    ? voice.languages
                    : existing.languages,
                params:
                    existing.params || voice.params
                        ? { ...(existing.params ?? {}), ...(voice.params ?? {}) }
                        : undefined
            })
        }
    }

    return order.map((key) => map.get(key)!)
}

export function voiceKeyOf(voice: VoiceDescriptor): string {
    return String(voice.id ?? voice.name)
}
