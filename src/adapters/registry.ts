/**
 * 实例注册表：内存中的只读快照 + 讲者索引。
 *
 * 热加载时整体 `swap()`（原子替换），在途请求继续持有旧适配器引用。
 */
import type {
    Capabilities,
    VoiceAdapter,
    VoiceDescriptor,
    VoiceRequest
} from '../protocol/types'

export type InstanceSource = 'preset' | 'local' | 'code' | 'legacy'
export type InstanceStatus = 'active' | 'invalid' | 'disabled' | 'skipped'

export interface InstanceRecord {
    id: string
    definitionId: string
    label: string
    source: InstanceSource
    status: InstanceStatus
    /** 实例配置里的 enabled */
    enabled: boolean
    /** 定义来自本地还是内置预设 */
    definitionSource?: 'local' | 'preset'
    /** 定义/配置文件路径（诊断用） */
    file?: string
    configFile?: string
    error?: string
    /** true = 文件坏了，沿用旧版本 */
    stale?: boolean
    adapter?: VoiceAdapter
    capabilities?: Capabilities
    voices: VoiceDescriptor[]
}

export interface SpeakerEntry {
    /** `label/name_LANG`，与 0.1.15 的控制台选项一致 */
    key: string
    instanceId: string
    label: string
    voice: VoiceDescriptor
}

export interface ResolvedVoice {
    instance: InstanceRecord
    voice?: VoiceDescriptor
}

/** `label/name_LANG`；没有语言时 `label/name` */
export function speakerKey(
    label: string,
    voice: VoiceDescriptor,
    language?: string
): string {
    const name = voice.name || voice.id
    const lang = language ?? voice.languages[0]
    return lang ? `${label}/${name}_${lang}` : `${label}/${name}`
}

export class AdapterRegistry {
    private records: InstanceRecord[] = []
    private byId = new Map<string, InstanceRecord>()
    private speakerIndex: SpeakerEntry[] = []

    get size(): number {
        return this.records.length
    }

    /** 原子替换整份快照 */
    swap(records: InstanceRecord[]): void {
        this.records = [...records]
        this.byId = new Map(records.map((record) => [record.id, record]))
        this.speakerIndex = []

        for (const record of [...records].sort((a, b) => a.id.localeCompare(b.id))) {
            if (record.status !== 'active' || !record.enabled) continue
            for (const voice of record.voices) {
                this.speakerIndex.push({
                    key: speakerKey(record.label, voice),
                    instanceId: record.id,
                    label: record.label,
                    voice
                })
            }
        }
    }

    get(id: string): InstanceRecord | undefined {
        return this.byId.get(id)
    }

    all(): InstanceRecord[] {
        return this.records
    }

    active(): InstanceRecord[] {
        return this.records.filter(
            (record) => record.status === 'active' && record.enabled
        )
    }

    speakers(): SpeakerEntry[] {
        return this.speakerIndex
    }

    findSpeaker(value: string | undefined): SpeakerEntry | undefined {
        if (!value) return undefined
        const needle = value.trim()
        if (!needle) return undefined

        return (
            this.speakerIndex.find((entry) => entry.key === needle) ??
            this.speakerIndex.find((entry) => entry.voice.id === needle) ??
            this.speakerIndex.find((entry) => entry.voice.name === needle) ??
            this.speakerIndex.find(
                (entry) =>
                    entry.voice.name.toLowerCase() === needle.toLowerCase()
            )
        )
    }

    /**
     * 请求 → 实例/参数档。
     *
     * 顺序：实例 id → 讲者 key/name/id → defaultSpeaker → 第一个 active 实例。
     */
    resolve(
        request: VoiceRequest | { voice?: { id?: string; name?: string } },
        defaultSpeaker?: string
    ): ResolvedVoice | undefined {
        const voice = request.voice

        if (voice?.id) {
            const record = this.byId.get(voice.id)
            if (record && record.status === 'active' && record.enabled) {
                return { instance: record }
            }
        }

        const direct =
            this.findSpeaker(voice?.id) ?? this.findSpeaker(voice?.name)
        if (direct) {
            const instance = this.byId.get(direct.instanceId)
            if (instance) return { instance, voice: direct.voice }
        }

        const fallbackSpeaker = this.findSpeaker(defaultSpeaker)
        if (fallbackSpeaker) {
            const instance = this.byId.get(fallbackSpeaker.instanceId)
            if (instance) return { instance, voice: fallbackSpeaker.voice }
        }

        const first = this.active()[0]
        return first ? { instance: first } : undefined
    }
}
