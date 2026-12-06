/**
 * 旧 `Pipeline` 的兼容门面（仅过渡期存在，P4 收口时删掉）。
 *
 * commands / chatluna 仍按 0.1.15 的方法名调用；内部全部走 `VoiceRuntime`。
 */
import type { Config } from './config'
import { VoiceRuntime, type VoiceEntry as RuntimeVoiceEntry } from './engine'
import { toDegradeCode, VitsDegradeError, toTextElement, type ElementLike } from './finish'
import { normalize } from '../engine/text/normalize'
import { speakableLength } from '../engine/text/length'
import { isEffectivelyEmpty } from '../engine/text/normalize'
import { splitText } from '../engine/split'
import { decidePlan, degradeActionFor } from '../engine/text/plan'
import type {
    AggregateMode,
    Source,
    SynthesizeOptions,
    VoiceEntry
} from '../types'
import type { LoggerLike } from '../types'
import type { DegradeCode } from './finish'

/** 与 0.1.15 相同的诊断结构（commands 依赖这些字段） */
export interface BackendStatus {
    label: string
    type: string
    speakers: number
    state: string
    failures: number
    estimate: { a: number; b: number; samples: number; source: string }
    suggestedTimeout: number
}

export interface BenchReport {
    label: string
    points: Array<{
        chars: number
        medianMs: number
        samples: number
        failed: number
    }>
    a: number
    b: number
    suggestedTimeout: number
    samples: number
    state: string
    skipped?: string
}

export interface SayOptions {
    input: string
    speaker_id?: number
    session?: any
    source?: Source
    aggregate?: AggregateMode
}

export interface FacadeDeps {
    runtime: VoiceRuntime
    config: Config
    logger: LoggerLike
}

let voiceIdCounter = 0

export class RuntimePipeline {
    private enabled = true
    private voicesCache: VoiceEntry[] = []
    private loaded = false
    private lastLoad = 0
    private loading?: Promise<VoiceEntry[]>

    onVoicesChanged?: (voices: VoiceEntry[]) => void

    constructor(private readonly deps: FacadeDeps) {
        this.deps.runtime.onVoicesChanged = () => {
            this.syncVoices(true)
        }
    }

    get runtime(): VoiceRuntime {
        return this.deps.runtime
    }

    get config(): Config {
        return this.deps.config
    }

    private textOptions() {
        const text = this.deps.config.text
        return {
            stripMarkdown: text.stripMarkdown,
            stripEmoji: text.stripEmoji,
            newlineAs: text.newlineAs,
            extraTags: text.extraTags,
            blockJoin: text.blockJoin
        }
    }

    // ---------------------------------------------------------------------
    // 讲者
    // ---------------------------------------------------------------------

    private syncVoices(notify = false): VoiceEntry[] {
        const records = new Map(
            this.deps.runtime.instances().map((record) => [record.id, record])
        )
        voiceIdCounter = 0
        this.voicesCache = this.deps.runtime.voiceEntries().map((entry) => {
            voiceIdCounter += 1
            const record = records.get(entry.instanceId)
            return {
                id: voiceIdCounter,
                key: entry.key,
                name: entry.name,
                language: entry.languages[0],
                backendLabel: entry.label,
                backend: {
                    type: record?.definitionId as any,
                    label: entry.label
                } as any,
                speaker: {
                    name: entry.name,
                    id: entry.voiceId,
                    languages: entry.languages
                } as any
            }
        })
        if (notify) this.onVoicesChanged?.(this.voicesCache)
        return this.voicesCache
    }

    getVoices(): VoiceEntry[] {
        return this.voicesCache
    }

    needsRefresh(): boolean {
        return !this.loaded
    }

    async ensureVoices(force = false): Promise<VoiceEntry[]> {
        const now = Date.now()
        if (
            !force &&
            this.loaded &&
            now - this.lastLoad < this.deps.config.voices.ttlMs
        ) {
            return this.voicesCache
        }
        if (this.loading) return this.loading

        this.loading = (async () => {
            try {
                const result = await this.deps.runtime.refreshVoices({
                    timeoutMs: Math.max(1000, this.deps.config.budget.connectMs * 2)
                })
                if (result.errors.length) {
                    this.deps.logger.warn(
                        `[vitspro] 讲者刷新部分失败：${result.errors
                            .slice(0, 3)
                            .join('；')}`
                    )
                }
            } catch (error) {
                this.deps.logger.warn(
                    `[vitspro] 讲者刷新失败：${(error as Error)?.message ?? error}`
                )
            }
            this.loaded = this.voicesCache.length > 0
            this.lastLoad = Date.now()
            this.syncVoices(true)
            this.loading = undefined
            return this.voicesCache
        })()

        return this.loading
    }

    async refreshVoices(): Promise<VoiceEntry[]> {
        return this.ensureVoices(true)
    }

    async resolveVoice(
        speakerId?: number,
        speakerName?: string
    ): Promise<VoiceEntry | undefined> {
        const voices = await this.ensureVoices()
        if (voices.length === 0) return undefined

        if (speakerId != null && speakerId > 0) {
            const byId = voices.find((voice) => voice.id === speakerId)
            if (byId) return byId
        }

        const wanted = speakerName ?? this.deps.config.defaultSpeaker
        if (wanted) {
            const found = matchVoice(voices, wanted)
            if (found) return found
        }

        return voices[0]
    }

    private async resolveVoiceWithRetry(
        speakerId?: number,
        speakerName?: string
    ): Promise<VoiceEntry | undefined> {
        const voice = await this.resolveVoice(speakerId, speakerName)
        if (voice) return voice
        await this.ensureVoices(true)
        return this.resolveVoice(speakerId, speakerName)
    }

    // ---------------------------------------------------------------------
    // 开关
    // ---------------------------------------------------------------------

    setEnabled(value: boolean): void {
        this.enabled = value
    }

    isEnabled(): boolean {
        return this.enabled
    }

    reset(backendLabel?: string): void {
        this.deps.runtime.breaker.reset()
        this.deps.runtime.estimator.reset()
        this.deps.logger.info(
            backendLabel
                ? `[vitspro] 已重置 ${backendLabel} 的熔断与测速样本`
                : '[vitspro] 已重置熔断与测速样本'
        )
    }

    // ---------------------------------------------------------------------
    // 合成
    // ---------------------------------------------------------------------

    async say(options: SayOptions): Promise<ElementLike> {
        const normalized = normalize(options.input, this.textOptions())
        const source: Source =
            options.source ?? (normalized.hadMarkup ? 'tool' : 'service')
        const voice = await this.resolveVoiceWithRetry(options.speaker_id)
        return this.synthesizeNormalized(
            normalized.text,
            source,
            voice,
            options.session
        )
    }

    async synthesize(
        text: string,
        options: SynthesizeOptions = {}
    ): Promise<ElementLike> {
        const normalized = normalize(text, this.textOptions())
        const source: Source = options.source ?? 'command'
        const voice = await this.resolveVoiceWithRetry(
            undefined,
            options.speaker
        )
        return this.synthesizeNormalized(
            normalized.text,
            source,
            voice,
            options.session
        )
    }

    private async synthesizeNormalized(
        text: string,
        source: Source,
        voice: VoiceEntry | undefined,
        session: any
    ): Promise<ElementLike> {
        const chars = speakableLength(text)
        const decision = decidePlan(source, chars, isEffectivelyEmpty(text), {
            minChars: this.deps.config.toolCall.minChars,
            maxChars: this.deps.config.toolCall.maxChars,
            maxTextChars: this.deps.config.command.maxTextChars
        })

        if (decision.action === 'text') {
            return this.degrade(text, source, decision.reason!)
        }
        if (!this.enabled) {
            return this.degrade(text, source, 'DISABLED')
        }
        if (!voice) {
            return this.degrade(text, source, 'NO_SPEAKER')
        }
        if (
            chars * this.deps.config.audio.secondsPerChar >
            this.deps.config.audio.maxSeconds
        ) {
            return this.degrade(text, source, 'TOO_LONG')
        }

        try {
            const result = await this.deps.runtime.synthesize({
                text,
                speaker: voice.key,
                session,
                source,
                deadlineMs:
                    source === 'tool'
                        ? this.deps.config.budget.toolDeadlineMs
                        : source === 'command'
                          ? this.deps.config.budget.commandDeadlineMs
                          : this.deps.config.budget.serviceDeadlineMs
            })

            const outcome = result.outcome
            if (outcome.kind === 'audio') {
                if (
                    outcome.partial &&
                    degradeActionFor(source, this.deps.config.degrade) === 'error'
                ) {
                    // 保持 0.1.15 的 all-or-nothing 语义：工具路径失败要抛错
                    throw new VitsDegradeError(
                        'ALL_SEGMENTS_FAILED',
                        text
                    )
                }
                const element = toAudioElement(outcome.audio)
                if (outcome.extra?.length && session?.send) {
                    for (const asset of outcome.extra) {
                        void Promise.resolve(session.send(toAudioElement(asset))).catch(() => undefined)
                    }
                }
                return element
            }

            if (outcome.kind === 'sent') {
                return toTextElement('')
            }

            const code =
                outcome.kind === 'text'
                    ? toDegradeCode(outcome.reason)
                    : 'BACKEND_ERROR'
            return this.degrade(text, source, code)
        } catch (error) {
            if (error instanceof VitsDegradeError) throw error
            this.deps.logger.warn(
                `[vitspro] 合成失败：${(error as Error)?.message ?? error}`
            )
            return this.degrade(text, source, 'BACKEND_ERROR')
        }
    }

    private degrade(text: string, source: Source, code: DegradeCode): ElementLike {
        const action = degradeActionFor(source, this.deps.config.degrade)
        if (action === 'error') {
            throw new VitsDegradeError(code, text)
        }
        return toTextElement(text)
    }

    // ---------------------------------------------------------------------
    // 诊断（vitsdebug / vitsbench）
    // ---------------------------------------------------------------------

    async explain(text: string, speakerId?: number) {
        const normalized = normalize(text, this.textOptions())
        const source: Source = normalized.hadMarkup ? 'tool' : 'service'
        const chars = speakableLength(normalized.text)
        const decision = decidePlan(
            source,
            chars,
            isEffectivelyEmpty(normalized.text),
            {
                minChars: this.deps.config.toolCall.minChars,
                maxChars: this.deps.config.toolCall.maxChars,
                maxTextChars: this.deps.config.command.maxTextChars
            }
        )
        const voice = await this.resolveVoice(speakerId)

        return {
            raw: text,
            text: normalized.text,
            hadMarkup: normalized.hadMarkup,
            unknownTags: normalized.unknownTags,
            source,
            chars,
            decision,
            segments: splitText(normalized.text, {
                mode: this.deps.config.split.mode,
                allowFallback: this.deps.config.split.allowFallback,
                minSegmentChars: this.deps.config.split.minSegmentChars,
                maxSegmentChars: this.deps.config.split.maxSegmentChars,
                maxSegments: this.deps.config.split.maxSegments
            }),
            voice: voice ? voice.key : null,
            timeout: this.deps.config.budget.firstByteMs
        }
    }

    async status(): Promise<BackendStatus[]> {
        await this.ensureVoices()
        const snapshot = this.deps.runtime.breaker.snapshot()
        return this.deps.runtime
            .instances()
            .filter((record) => record.status === 'active' && record.enabled)
            .map((record) => {
                const key = `instance:${record.id}`
                const state = snapshot.find((item) => item.key === key)
                return {
                    label: record.label,
                    type: record.definitionId as any,
                    speakers: record.voices.length,
                    state: state?.state ?? 'closed',
                    failures: 0,
                    estimate: {
                        a: this.deps.config.estimator.overheadMs,
                        b: 0,
                        samples: this.deps.runtime.estimator.sampleCount(key),
                        source: 'svp'
                    },
                    suggestedTimeout: this.deps.runtime.estimator.suggestTimeoutMs(
                        key,
                        { chars: 60 }
                    )
                }
            })
    }

    async probe(label?: string) {
        const reports = []
        for (const record of this.deps.runtime.instances()) {
            if (record.status !== 'active' || !record.adapter) continue
            if (label && record.label !== label && record.id !== label) continue
            const started = Date.now()
            try {
                const voices = record.adapter.listVoices
                    ? await record.adapter.listVoices()
                    : record.voices
                reports.push({
                    label: record.label,
                    type: record.definitionId as any,
                    requested: Boolean(record.adapter.listVoices),
                    url: record.file,
                    status: undefined as number | undefined,
                    ok: true,
                    ms: Date.now() - started,
                    count: voices.length,
                    sample: voices.slice(0, 5).map((voice) => voice.name),
                    hint:
                        voices.length === 0
                            ? '没有讲者：检查后端模型/角色是否已加载'
                            : undefined
                })
            } catch (error) {
                reports.push({
                    label: record.label,
                    type: record.definitionId as any,
                    requested: true,
                    url: record.file,
                    status: undefined as number | undefined,
                    ok: false,
                    ms: Date.now() - started,
                    count: 0,
                    error: (error as Error)?.message ?? String(error)
                })
            }
        }
        return reports
    }

    async detect(): Promise<any> {
        return undefined
    }

    getAutoResult(): any {
        return undefined
    }

    async bench(
        backendLabel?: string,
        speaker?: string,
        repeat?: number
    ): Promise<BenchReport[]> {
        const times = Math.max(1, repeat ?? this.deps.config.bench.repeat)
        const reports: BenchReport[] = []

        for (const record of this.deps.runtime.instances()) {
            if (record.status !== 'active') continue
            if (backendLabel && record.label !== backendLabel) continue

            // 每个实例用自己的第一个讲者，避免 -s 缺省时全打到默认实例
            const ownVoice = this.deps.runtime
                .voiceEntries()
                .find((entry) => entry.instanceId === record.id)
            const targetSpeaker = speaker ?? ownVoice?.key

            const points = []
            for (const chars of this.deps.config.bench.ladder) {
                const samples: number[] = []
                let failed = 0
                for (let index = 0; index < times; index += 1) {
                    const started = Date.now()
                    const result = await this.deps.runtime.synthesize({
                        text: '测'.repeat(chars),
                        speaker: targetSpeaker,
                        source: 'command',
                        deadlineMs: this.deps.config.budget.commandDeadlineMs
                    })
                    if (result.outcome.kind === 'audio') {
                        samples.push(Date.now() - started)
                    } else {
                        failed += 1
                    }
                }
                samples.sort((a, b) => a - b)
                points.push({
                    chars,
                    medianMs: samples.length
                        ? samples[Math.floor(samples.length / 2)]
                        : 0,
                    samples: samples.length,
                    failed
                })
            }

            reports.push({
                label: record.label,
                points,
                a: this.deps.config.estimator.overheadMs,
                b: 0,
                suggestedTimeout: this.deps.config.budget.firstByteMs,
                samples: points.reduce((sum, point) => sum + point.samples, 0),
                state: 'closed'
            })
        }

        return reports
    }
}

function matchVoice(voices: VoiceEntry[], wanted: string): VoiceEntry | undefined {
    const needle = wanted.trim()
    if (!needle) return undefined
    return (
        voices.find((voice) => voice.key === needle) ??
        voices.find((voice) => String(voice.id) === needle) ??
        voices.find((voice) => voice.name === needle) ??
        voices.find(
            (voice) => voice.name.toLowerCase() === needle.toLowerCase()
        ) ??
        voices.find((voice) => voice.key.includes(needle))
    )
}

function toAudioElement(asset: { bytes: Uint8Array; format: { container: string } }): ElementLike {
    const mime =
        asset.format.container === 'mp3'
            ? 'audio/mpeg'
            : asset.format.container === 'ogg'
              ? 'audio/ogg'
              : asset.format.container === 'flac'
                ? 'audio/flac'
                : 'audio/wav'
    return {
        type: 'audio',
        attrs: {
            src: `data:${mime};base64,${Buffer.from(asset.bytes).toString('base64')}`
        }
    }
}

export type { ElementLike }
export { toDegradeCode }
