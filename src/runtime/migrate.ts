/**
 * 0.1.15 `backends` 配置 → SVP 实例（垫片，0.3.0 删除）。
 *
 * 只做字段搬运：
 * - 厂商字段名只出现在这个文件里（核心与预设仍然不认识它们）
 * - 讲者原字段整体塞进 `params`，保证「不丢键」
 * - 不网络探测；auto 交给上层后台识别
 */
import type { JsonObject } from '../protocol/types'

export type LegacyType =
    | 'vits-simple-api'
    | 'GPT-SoVITS2'
    | 'gsv-api'
    | 'fish-audio'
    | 'qq-voice'

export interface MigratedInstance {
    /** 生成的实例 id */
    id: string
    definitionId: string
    label: string
    enabled: boolean
    config: JsonObject
    voices: Array<{
        name: string
        id?: string
        languages: string[]
        params: JsonObject
    }>
    /** false = 旧配置 autoPullSpeaker=false，只用手动讲者 */
    autoPull?: boolean
    /** 旧配置的后端级超时 */
    timeoutMs?: number
    /** 来源说明，写进 vitsdebug adapters */
    source: 'legacy'
}

export interface MigrateResult {
    instances: MigratedInstance[]
    warnings: string[]
}

const TYPE_ALIASES: Record<string, LegacyType> = {
    'vits-simple-api': 'vits-simple-api',
    vits: 'vits-simple-api',
    vits_simple_api: 'vits-simple-api',
    'simple-api': 'vits-simple-api',
    'gpt-sovits2': 'GPT-SoVITS2',
    'gpt-sovits': 'GPT-SoVITS2',
    gpt_sovits: 'GPT-SoVITS2',
    'gpt-sovits-v2': 'GPT-SoVITS2',
    'gpt-sovits-v1': 'GPT-SoVITS2',
    sovits: 'GPT-SoVITS2',
    'gsv-api': 'gsv-api',
    gsv: 'gsv-api',
    'gsv-v1': 'gsv-api',
    'fish-audio': 'fish-audio',
    fish: 'fish-audio',
    fish_audio: 'fish-audio',
    'qq-voice': 'qq-voice',
    qq: 'qq-voice',
    qq_voice: 'qq-voice'
}

export function canonicalType(type: unknown): LegacyType | undefined {
    if (typeof type !== 'string') return undefined
    return TYPE_ALIASES[type.trim().toLowerCase()]
}

/** 缺少 type 时按特征字段反推（与 0.1.15 一致的顺序） */
export function inferLegacyType(
    item: Record<string, unknown>
): LegacyType | undefined {
    const speakers = Array.isArray(item.speakers) ? item.speakers : []
    const firstSpeaker = (speakers[0] ?? {}) as Record<string, unknown>
    const config = (item.config ?? {}) as Record<string, unknown>

    const isGpt =
        item.apiVersion != null ||
        item.gpt_weights != null ||
        item.sovits_weights != null ||
        config.text_split_method != null ||
        config.speech_speed != null ||
        firstSpeaker.gpt_weights != null ||
        firstSpeaker.sovits_weights != null ||
        firstSpeaker.ref_audio_path != null ||
        firstSpeaker.text_lang != null

    if (isGpt) return 'GPT-SoVITS2'
    if (item.accountId != null) return 'qq-voice'
    if (item.baseUrl != null || firstSpeaker.reference_id != null) {
        return 'fish-audio'
    }
    if (item.url != null && /\/v1(\/|$)/.test(String(item.url))) return 'gsv-api'
    if (item.url != null) return 'vits-simple-api'
    return undefined
}

function asObject(value: unknown): JsonObject {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return value as JsonObject
}

function clean(value: unknown): JsonObject {
    try {
        const json = JSON.parse(JSON.stringify(value))
        return json && typeof json === 'object' && !Array.isArray(json)
            ? json
            : {}
    } catch {
        return {}
    }
}

function languagesOf(speaker: Record<string, unknown>): string[] {
    const raw = speaker.languages ?? speaker.lang
    if (!Array.isArray(raw)) return []
    return raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => (item.length === 2 ? item.toUpperCase() : item))
}

/**
 * 把一个后端摊平成实例：config（连接/密钥）+ voices（参数档）。
 */
export function migrateBackend(
    raw: unknown,
    index: number
): MigratedInstance | { warning: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { warning: `第 ${index + 1} 个后端：不是对象，已跳过` }
    }

    const item = { ...(raw as Record<string, unknown>) }
    const type = canonicalType(item.type) ?? inferLegacyType(item)
    if (!type) {
        return {
            warning: `第 ${index + 1} 个后端：无法识别类型，已跳过`
        }
    }
    if (item.enabled === false) {
        return { warning: `第 ${index + 1} 个后端（${type}）：已禁用，跳过` }
    }

    const label = String(item.label ?? type)
    const id = `legacy-${index + 1}`
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    const baseUrl =
        typeof item.baseUrl === 'string' && item.baseUrl.trim()
            ? item.baseUrl.trim()
            : undefined

    if (
        (type === 'vits-simple-api' ||
            type === 'GPT-SoVITS2' ||
            type === 'gsv-api') &&
        !url
    ) {
        return { warning: `第 ${index + 1} 个后端（${type}）：缺少 url，已跳过` }
    }



    const backendConfig = asObject(item.config)
    const speakers = Array.isArray(item.speakers) ? item.speakers : []
    const voices = speakers
        .filter(
            (speaker): speaker is Record<string, unknown> =>
                Boolean(speaker) && typeof speaker === 'object'
        )
        .map((speaker) => {
            const { name, languages, lang, ...rest } = speaker
            const params: JsonObject = clean({
                ...backendConfig,
                ...rest
            })
            if (type === 'vits-simple-api' && params.type == null) {
                params.type = 'VITS'
            }
            return {
                name: String(name ?? 'unknown'),
                id: String(name ?? 'unknown'),
                languages: languagesOf(speaker),
                params
            }
        })

    let config: JsonObject
    let definitionId: string

    switch (type) {
        case 'vits-simple-api':
            definitionId = 'vits-simple-api'
            config = clean({
                baseUrl: url,
                apiKey: item.apiKey,
                username: item.username,
                password: item.password
            })
            break
        case 'GPT-SoVITS2':
            definitionId =
                item.apiVersion === 'v1' ? 'gpt-sovits-v1' : 'gpt-sovits-v2'
            config = clean({ baseUrl: url })
            break
        case 'gsv-api':
            definitionId = 'gsv-api'
            config = clean({
                baseUrl: url,
                apiKey: item.apiKey,
                authMode: item.authMode,
                format: item.format,
                language: item.language
            })
            break
        case 'fish-audio':
            if (!item.apiKey) {
                return {
                    warning: `第 ${index + 1} 个后端（fish-audio）：缺少 apiKey，已跳过`
                }
            }
            definitionId = 'fish-audio'
            config = clean({ baseUrl, apiKey: item.apiKey })
            break
        case 'qq-voice':
            definitionId = 'qq-voice'
            config = clean({ accountId: item.accountId })
            break
        default:
            return { warning: `第 ${index + 1} 个后端：暂不支持，已跳过` }
    }

    const instance: MigratedInstance = {
        id,
        definitionId,
        label,
        enabled: true,
        config,
        voices,
        autoPull: item.autoPullSpeaker === false ? false : true,
        source: 'legacy'
    }

    // 实例级超时覆盖
    if (typeof item.timeout === 'number' && item.timeout > 0) {
        instance.timeoutMs = item.timeout
    }

    return instance
}

export function migrateBackends(raw: unknown[] | undefined): MigrateResult {
    const list = Array.isArray(raw) ? raw : []
    const instances: MigratedInstance[] = []
    const warnings: string[] = []

    list.forEach((item, index) => {
        const result = migrateBackend(item, index)
        if ('warning' in result) warnings.push(result.warning)
        else instances.push(result)
    })

    return { instances, warnings }
}
