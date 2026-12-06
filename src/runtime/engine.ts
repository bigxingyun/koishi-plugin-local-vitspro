/**
 * 运行时装配：把 registry / loader / engine / transport 拼起来。
 *
 * 只做「Koishi 环境 → 核心」的胶水，不含业务分支；业务在 service / commands。
 */
import type { Context } from 'koishi'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import type { Config } from './config'
import {
    AdapterRegistry,
    type InstanceRecord,
    type SpeakerEntry
} from '../adapters/registry'
import { loadInstances } from '../adapters/loader'
import { compileAdapter } from '../adapters/compiler'
import { loadCodeAdapter } from '../adapters/code-adapter'
import { assertDefinition } from '../mapping/definition'
import { normalizeVoices } from '../mapping/voices'
import { mergeVoices } from '../mapping/voices'
import { migrateBackends, type MigratedInstance } from './migrate'
import { isWatchable, watchAdapterDir, type AdapterWatcher } from './watcher'
import { detectPresets, type ProbeCandidate } from './detect'
import { writeMigratedInstances } from './migrate-write'
import { createKoishiTransport } from './transport'
import type { AdapterHost, LoggerLike, Transport } from '../adapters/host'
import { silentLogger } from '../adapters/host'
import { VoiceEngine } from '../engine/orchestrator'
import { RequestQueue } from '../engine/queue'
import { CircuitBreaker } from '../engine/breaker'
import { LatencyEstimator } from '../engine/estimator'
import { RequestLog } from '../engine/request-log'
import { splitText } from '../engine/split'
import { createDeadline, disposeDeadline } from '../protocol/deadline'
import {
    type JsonObject,
    type Outcome,
    type VoiceDescriptor,
    type VoiceRequest
} from '../protocol/types'

export interface VoiceEntry {
    key: string
    name: string
    label: string
    languages: string[]
    instanceId: string
    voiceId: string
}

export interface SynthesizeInput {
    text: string
    /** 讲者 key / name / 参数档 id */
    speaker?: string
    params?: JsonObject
    session?: unknown
    platform?: string
    source: 'tool' | 'service' | 'command'
    deadlineMs?: number
    extras?: JsonObject
}

export interface SynthesizeResult {
    outcome: Outcome
    instanceId?: string
    adapterId?: string
    voiceKey?: string
}

export interface RuntimeStatus {
    instances: InstanceRecord[]
    voices: number
    warnings: string[]
    queue: ReturnType<RequestQueue['metrics']>
    breaker: ReturnType<CircuitBreaker['snapshot']>
}

let requestCounter = 0

function nextRequestId(): string {
    requestCounter = (requestCounter + 1) % 1_000_000
    return `svp-${Date.now().toString(36)}-${requestCounter.toString(36)}`
}

export interface VoiceRuntimeOptions {
    baseDir?: string
    presetDir?: string
    logger?: LoggerLike
    transport?: Transport
    version?: string
    host?: AdapterHost
}

export class VoiceRuntime {
    readonly registry = new AdapterRegistry()
    readonly engine: VoiceEngine
    readonly log: RequestLog
    readonly queue: RequestQueue
    readonly breaker: CircuitBreaker
    readonly estimator: LatencyEstimator

    private records: InstanceRecord[] = []
    private warnings: string[] = []
    private started = false
    private disposed = false
    private readonly host: AdapterHost
    private readonly presetDir: string
    private readonly adapterDir: string
    private readonly baseDir: string
    private readonly logger: LoggerLike
    private legacyRecords: InstanceRecord[] = []
    private legacyWarnings: string[] = []
    private watcher?: AdapterWatcher

    onVoicesChanged?: (voices: VoiceEntry[]) => void

    constructor(
        private readonly ctx: Context,
        private readonly config: Config,
        options: VoiceRuntimeOptions = {}
    ) {
        const baseDir = options.baseDir ?? ctx.baseDir ?? process.cwd()
        this.baseDir = baseDir
        this.adapterDir = resolve(baseDir, config.adapterDir)
        this.presetDir =
            options.presetDir ?? resolve(__dirname, '..', '..', 'presets')
        this.logger = options.logger ?? ((ctx as any).logger?.('vitspro') ?? silentLogger)

        this.host =
            options.host ?? {
                transport:
                    options.transport ??
                    createKoishiTransport((ctx as any).http),
                logger: this.logger,
                version: options.version ?? packageVersion(),
                now: Date.now
            }

        this.log = new RequestLog(config.log.ringSize)
        this.queue = new RequestQueue({
            maxConcurrent: config.queue.maxConcurrent,
            perInstance: config.queue.perInstance,
            timeoutMs: config.budget.queueMs
        })
        this.breaker = new CircuitBreaker({
            failureThreshold: config.breaker.failureThreshold,
            windowMs: config.breaker.windowMs,
            windowSize: config.breaker.windowSize,
            failureRate: config.breaker.failureRate,
            openMs: config.breaker.cooldownMs,
            authOpenMs: config.breaker.authCooldownMs,
            halfOpenLeaseMs: config.breaker.halfOpenLeaseMs
        })
        this.estimator = new LatencyEstimator({
            overheadMs: config.estimator.overheadMs,
            minMs: config.estimator.suggestMinMs,
            maxMs: config.estimator.suggestMaxMs,
            coldStartMs: config.budget.firstByteMs
        })

        this.engine = new VoiceEngine({
            logger: this.logger,
            log: this.log,
            queue: this.queue,
            breaker: this.breaker,
            resolve: (request) => {
                const selection = this.registry.resolve(
                    request,
                    this.config.defaultSpeaker
                )
                if (!selection?.instance.adapter) return undefined
                return {
                    key: selection.instance.id,
                    adapter: selection.instance.adapter,
                    stateful: selection.instance.capabilities?.stateful
                }
            },
            audio: {
                maxSeconds: config.audio.maxSeconds,
                oversize: config.audio.oversize,
                gapMs: config.audio.gapMs
            },
            maxTextChars: config.command.maxTextChars,
            split: (text) =>
                splitText(text, {
                    mode: config.split.mode,
                    allowFallback: config.split.allowFallback,
                    minSegmentChars: config.split.minSegmentChars,
                    maxSegmentChars: config.split.maxSegmentChars,
                    maxSegments: config.split.maxSegments
                }),
            queueTimeoutMs: config.budget.queueMs,
            segmentConcurrency: config.split.concurrency,
            retry: {
                attempts: config.retry.max + 1,
                baseMs: config.retry.baseMs,
                maxMs: config.retry.maxDelayMs,
                jitterMs: config.retry.jitterMs
            }
        })
    }

    /** 启动时加载一次；失败实例记录在 records 里，不阻塞启动 */
    start(): void {
        if (this.started) return
        this.started = true
        this.loadLegacy()
        this.reload('startup')
        this.startWatch()
        this.startAutoDetect()
    }

    /** 旧 `auto` 配置：后台探测一次，识别后追加实例（不在请求路径） */
    private startAutoDetect(): void {
        const auto = this.config.auto
        if (!auto?.enabled || !String(auto.url ?? '').trim()) return
        void this.detect(String(auto.url), auto.timeout ?? 1500)
            .then((candidates) => {
                const best = candidates.find((item) => item.ok)
                if (!best) {
                    this.logger.warn(
                        `[vitspro] 自动探测未识别 ${auto.url}：${candidates
                            .slice(0, 3)
                            .map((item) => `${item.definitionId}(${item.matched}/${item.total})`)
                            .join('，') || '没有可用的预设探针'}`
                    )
                    return
                }
                try {
                    const record = this.compileLegacy({
                        id: 'auto',
                        definitionId: best.definitionId,
                        label: String(auto.label ?? best.label),
                        enabled: true,
                        config: {
                            baseUrl: String(auto.url),
                            apiKey: String(auto.apiKey || auto.token || ''),
                            username: String(auto.username ?? ''),
                            password: String(auto.password ?? '')
                        },
                        voices: [],
                        autoPull: true,
                        source: 'legacy'
                    })
                    this.legacyRecords = [
                        ...this.legacyRecords.filter((item) => item.id !== 'auto'),
                        record
                    ]
                    this.reload('auto-detect')
                    void this.refreshVoices()
                    this.logger.info(
                        `[vitspro] 自动探测：${best.definitionId} · ${auto.url}`
                    )
                } catch (error) {
                    this.logger.warn(
                        `[vitspro] 自动探测结果无法加载：${(error as Error).message}`
                    )
                }
            })
            .catch((error) => {
                this.logger.warn(
                    `[vitspro] 自动探测失败：${(error as Error)?.message ?? error}`
                )
            })
    }

    /** 预设探针（vitsdebug detect / 自动探测） */
    async detect(
        url?: string,
        timeoutMs?: number
    ): Promise<ProbeCandidate[]> {
        const target = url ?? this.config.auto?.url
        if (!target) return []
        return detectPresets(
            this.presetDir,
            String(target),
            this.host,
            Math.max(100, timeoutMs ?? this.config.autoDetect.timeoutMs)
        )
    }

    /** 旧配置迁移（`vitsdebug migrate [--write]`） */
    migrate(write = false): {
        instances: MigratedInstance[]
        warnings: string[]
        files: string[]
    } {
        const result = migrateBackends(
            this.config.backendsSource === 'file'
                ? this.readLegacyFile()
                : this.config.backends
        )
        if (!write) {
            return { ...result, files: [] }
        }
        const written = writeMigratedInstances(this.adapterDir, result.instances)
        return {
            instances: result.instances,
            warnings: [...result.warnings, ...written.warnings],
            files: written.files
        }
    }

    private startWatch(): void {
        if (!this.config.adapterWatch) return
        if (!isWatchable(this.adapterDir)) return

        this.watcher = watchAdapterDir({
            dir: this.adapterDir,
            debounceMs: this.config.adapter.watchDebounceMs,
            pollMs: this.config.adapter.pollMs,
            logger: this.logger,
            onChange: (reason) => {
                this.reload(`watch:${reason}`)
                void this.refreshVoices().catch((error) => {
                    this.logger.warn(
                        `[vitspro] 热加载后刷新讲者失败：${(error as Error)?.message ?? error}`
                    )
                })
            }
        })
        this.logger.debug(
            `[vitspro] 适配器目录监听已启动（${this.watcher.mode}）：${this.adapterDir}`
        )
    }

    /**
     * 旧 `backends` 垫片：编译成内存实例，不写盘、不参与请求路径探测。
     * 0.3.0 删除。
     */
    loadLegacy(): string[] {
        const raw =
            this.config.backendsSource === 'file'
                ? this.readLegacyFile()
                : this.config.backends
        const { instances, warnings } = migrateBackends(raw)
        const records: InstanceRecord[] = []
        const errors: string[] = []

        for (const instance of instances) {
            try {
                records.push(this.compileLegacy(instance))
            } catch (error) {
                errors.push(
                    `${instance.id}: ${(error as Error).message ?? error}`
                )
            }
        }

        this.legacyRecords = records
        this.legacyWarnings = [...warnings, ...errors]
        return this.legacyWarnings
    }

    private compileLegacy(instance: MigratedInstance): InstanceRecord {
        const dir = join(this.presetDir, instance.definitionId)
        const jsonFile = join(dir, 'adapter.json')
        const codeFile = join(dir, 'adapter.js')

        let adapter
        let file: string

        if (existsSync(jsonFile)) {
            const definition = assertDefinition(
                JSON.parse(readFileSync(jsonFile, 'utf8'))
            )
            adapter = compileAdapter({
                definition,
                instanceId: instance.id,
                label: instance.label,
                config: instance.config,
                voices: instance.voices,
                voicesSource:
                    instance.autoPull === false ? 'manual' : undefined,
                timeouts: instance.timeoutMs
                    ? { firstByteMs: instance.timeoutMs }
                    : undefined,
                defaults: {
                    prepareMs: this.config.budget.prepareMs,
                    stepMs: this.config.budget.prepareStepMs,
                    firstByteMs: this.config.budget.firstByteMs
                },
                host: this.host
            })
            file = jsonFile
        } else if (existsSync(codeFile)) {
            adapter = loadCodeAdapter(
                codeFile,
                instance.id,
                instance.label,
                instance.config,
                this.host
            ).adapter
            file = codeFile
        } else {
            throw new Error(`缺少预设 ${instance.definitionId}`)
        }

        return {
            id: instance.id,
            definitionId: instance.definitionId,
            label: instance.label,
            source: 'legacy',
            status: 'active',
            enabled: true,
            file,
            adapter,
            capabilities: adapter.capabilities,
            voices: normalizeVoices(instance.voices)
        }
    }

    private readLegacyFile(): unknown[] {
        const file = resolve(
            this.baseDir,
            this.config.backendsFile || 'data/local-vitspro/config.yml'
        )
        try {
            const data = yaml.load(readFileSync(file, 'utf8'))
            if (Array.isArray(data)) return data
            if (
                data &&
                typeof data === 'object' &&
                Array.isArray((data as any).backends)
            ) {
                return (data as any).backends
            }
        } catch (error) {
            this.legacyWarnings.push(
                `读取旧后端文件失败：${(error as Error).message}`
            )
        }
        return []
    }

    reload(reason = 'manual'): {
        added: number
        removed: number
        invalid: number
    } {
        const previous = this.records
        const result = loadInstances({
            presetDir: this.presetDir,
            adapterDir: this.adapterDir,
            host: this.host,
            presets: this.config.enablePresets,
            allowCodeAdapters: this.config.allowCodeAdapters,
            defaults: {
                prepareMs: this.config.budget.prepareMs,
                stepMs: this.config.budget.prepareStepMs,
                firstByteMs: this.config.budget.firstByteMs
            }
        })

        // 坏文件保留旧版本：新配置 invalid 时沿用上一次 active 的实例
        const kept: string[] = []
        const records = result.records.map((record) => {
            if (record.status !== 'invalid') return record
            const old = previous.find(
                (item) => item.id === record.id && item.status === 'active'
            )
            if (!old) return record
            kept.push(record.id)
            return {
                ...old,
                stale: true,
                configFile: record.configFile ?? old.configFile,
                error: undefined
            }
        })
        const warnings = [...result.warnings]
        for (const id of kept) {
            const message = `${id}: 新配置无效，继续使用旧版本`
            warnings.push(message)
            this.logger.warn(`[vitspro] ${message}`)
        }

        this.records = [...records, ...this.legacyRecords]
        this.warnings = [...warnings, ...this.legacyWarnings]
        this.registry.swap(this.records)

        // 旧实例：未被复用的适配器要 dispose，避免定时器/状态泄漏
        const activeAdapters = new Set(
            [...result.records, ...this.legacyRecords]
                .map((record) => record.adapter)
                .filter((adapter): adapter is NonNullable<typeof adapter> =>
                    Boolean(adapter)
                )
        )
        for (const record of previous) {
            if (!record.adapter || activeAdapters.has(record.adapter)) continue
            void record.adapter.dispose?.()
        }

        const invalid = result.records.filter(
            (record) => record.status === 'invalid'
        ).length
        const added = result.records.filter(
            (record) =>
                record.status === 'active' &&
                !previous.some(
                    (old) =>
                        old.id === record.id && old.status === 'active'
                )
        ).length
        const removed = previous.filter(
            (old) =>
                old.status === 'active' &&
                !result.records.some(
                    (record) => record.id === old.id && record.status === 'active'
                )
        ).length

        this.logger.info(
            `[vitspro] 适配器已加载（${reason}）：${
                this.registry.active().length
            } 个实例，${this.voiceEntries().length} 个讲者${
                invalid ? `，${invalid} 个无效` : ''
            }`
        )
        this.onVoicesChanged?.(this.voiceEntries())

        return { added, removed, invalid }
    }

    /**
     * 拉取所有远端讲者列表（后台/显式刷新）。
     * 单个实例失败不影响其它实例；请求有独立超时，不占用户请求预算。
     */
    async refreshVoices(
        options: { timeoutMs?: number } = {}
    ): Promise<{ count: number; errors: string[] }> {
        const timeoutMs = options.timeoutMs ?? 8000
        const errors: string[] = []
        const active = this.registry.active()

        await Promise.all(
            active.map(async (record) => {
                const listVoices = record.adapter?.listVoices
                if (!listVoices) return
                try {
                    const listed = await withTimeout(
                        listVoices.call(record.adapter),
                        timeoutMs,
                        `listVoices:${record.id}`
                    )
                    if (listed.length) {
                        record.voices = mergeVoices(record.voices, listed)
                    }
                } catch (error) {
                    errors.push(
                        `${record.id}: ${(error as Error)?.message ?? error}`
                    )
                }
            })
        )

        this.registry.swap(this.records)
        this.onVoicesChanged?.(this.voiceEntries())
        return { count: this.voiceEntries().length, errors }
    }

    /** 讲者列表：每个语言一个 key（`label/name_LANG`） */
    voiceEntries(): VoiceEntry[] {        const entries: VoiceEntry[] = []
        for (const speaker of this.registry.speakers()) {
            const languages = speaker.voice.languages.length
                ? speaker.voice.languages
                : [undefined]
            for (const language of languages) {
                entries.push({
                    key: language
                        ? `${speaker.label}/${speaker.voice.name}_${language}`
                        : `${speaker.label}/${speaker.voice.name}`,
                    name: speaker.voice.name,
                    label: speaker.label,
                    languages: speaker.voice.languages,
                    instanceId: speaker.instanceId,
                    voiceId: speaker.voice.id
                })
            }
        }
        return entries
    }

    /** speaker_id（1 起）→ 讲者条目 */
    entryById(id: number | undefined): VoiceEntry | undefined {
        if (id === undefined) return undefined
        return this.voiceEntries()[id - 1]
    }

    findSpeaker(value: string | undefined): VoiceEntry | undefined {
        if (!value) return undefined
        const entries = this.voiceEntries()
        return (
            entries.find((entry) => entry.key === value) ??
            entries.find((entry) => entry.voiceId === value) ??
            entries.find((entry) => entry.name === value)
        )
    }

    resolveForSynthesis(input: SynthesizeInput): {
        instance?: InstanceRecord
        voice?: VoiceDescriptor
        entry?: VoiceEntry
    } {
        const entry = this.findSpeaker(input.speaker)
        if (entry) {
            const record = this.registry.get(entry.instanceId)
            const voice = record?.voices.find(
                (item) => item.id === entry.voiceId
            )
            return { instance: record, voice, entry }
        }

        const selection = this.registry.resolve(
            { voice: { id: input.speaker } },
            this.config.defaultSpeaker
        )
        if (selection?.voice) {
            const matched = this.voiceEntries().find(
                (item) =>
                    item.instanceId === selection.instance.id &&
                    item.voiceId === selection.voice!.id
            )
            return {
                instance: selection.instance,
                voice: selection.voice,
                entry: matched
            }
        }
        return {
            instance: selection?.instance,
            voice: selection?.voice
        }
    }

    async synthesize(input: SynthesizeInput): Promise<SynthesizeResult> {
        const selection = this.resolveForSynthesis(input)
        const params: JsonObject = {
            ...(selection.voice?.params ?? {}),
            ...(input.params ?? {})
        }

        const deadlineMs =
            input.deadlineMs ??
            (input.source === 'tool'
                ? this.config.budget.toolDeadlineMs
                : input.source === 'command'
                  ? this.config.budget.commandDeadlineMs
                  : this.config.budget.serviceDeadlineMs)

        const deadline = createDeadline(deadlineMs)
        const request: VoiceRequest = {
            protocol: 'svp/1',
            id: nextRequestId(),
            text: input.text,
            voice: {
                // 用完整 key 作为 id：跨实例同名参数档 id 也不会串
                id: selection.entry?.key ?? selection.voice?.id ?? input.speaker,
                name: selection.voice?.name,
                params
            },
            deadline,
            context: {
                source: input.source,
                platform: input.platform,
                session: input.session
            },
            extras: input.extras
        }

        try {
            const outcome = await this.engine.synthesize(request)
            return {
                outcome,
                instanceId: selection.instance?.id,
                adapterId: selection.instance?.definitionId,
                voiceKey: selection.entry?.key
            }
        } finally {
            disposeDeadline(deadline)
        }
    }

    status(): RuntimeStatus {
        return {
            instances: this.records,
            voices: this.voiceEntries().length,
            warnings: this.warnings,
            queue: this.queue.metrics(),
            breaker: this.breaker.snapshot()
        }
    }

    instances(): InstanceRecord[] {
        return this.records
    }

    loadWarnings(): string[] {
        return this.warnings
    }

    async dispose(): Promise<void> {
        if (this.disposed) return
        this.disposed = true
        this.watcher?.close()
        this.queue.drain()
        const adapters = new Set(
            this.records
                .map((record) => record.adapter)
                .filter((adapter): adapter is NonNullable<typeof adapter> =>
                    Boolean(adapter)
                )
        )
        for (const adapter of adapters) {
            try {
                await adapter.dispose?.()
            } catch (error) {
                this.logger.warn(
                    `[vitspro] dispose 失败：${(error as Error).message}`
                )
            }
        }
        this.records = []
        this.registry.swap([])
    }
}

function packageVersion(): string {
    try {
        const file = join(__dirname, '..', '..', 'package.json')
        if (!existsSync(file)) return '0.0.0'
        return JSON.parse(readFileSync(file, 'utf8')).version ?? '0.0.0'
    } catch {
        return '0.0.0'
    }
}

/** 给后台任务加独立超时；不传 signal（调用方自己取消） */
function withTimeout<T>(
    task: Promise<T>,
    ms: number,
    label: string
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`${label} 超时（${ms}ms）`)),
            ms
        )
        timer.unref?.()
        task.then(
            (value) => {
                clearTimeout(timer)
                resolve(value)
            },
            (error) => {
                clearTimeout(timer)
                reject(error)
            }
        )
    })
}
