/**
 * 新配置（SVP/1 运行时）。
 *
 * 原则：所有 magic number 都在这里，控制台只显示常用项；旧 `backends` 字段
 * 仅用于迁移，不参与请求路径，`0.3.0` 删除。
 */
import { Schema } from 'koishi'

export interface BudgetConfig {
    deadlineMs: number
    toolDeadlineMs: number
    serviceDeadlineMs: number
    commandDeadlineMs: number
    queueMs: number
    resolveMs: number
    prepareMs: number
    prepareStepMs: number
    prepareBlocking: boolean
    connectMs: number
    firstByteMs: number
    firstByteMinMs: number
    firstByteMaxMs: number
    idleMs: number
    reserveMs: number
}

export interface RetryConfig {
    max: number
    baseMs: number
    maxDelayMs: number
    jitterMs: number
}

export interface QueueConfig {
    maxConcurrent: number
    perInstance: number
}

export interface BreakerConfig {
    failureThreshold: number
    windowMs: number
    windowSize: number
    failureRate: number
    cooldownMs: number
    maxCooldownMs: number
    authCooldownMs: number
    halfOpenLeaseMs: number
}

export interface TextConfig {
    stripMarkdown: boolean
    stripEmoji: boolean
    newlineAs: 'space' | 'period'
    blockJoin: string
    extraTags: string[]
}

export interface SplitConfig {
    mode: 'none' | 'zh_period' | 'zh_comma' | 'en_period' | 'en_comma'
    allowFallback: boolean
    minSegmentChars: number
    maxSegmentChars: number
    maxSegments: number
    concurrency: number
}

export interface ToolCallConfig {
    minChars: number
    maxChars: number
}

export interface CommandConfig {
    maxTextChars: number
}

export interface AudioConfig {
    maxSeconds: number
    oversize: 'text' | 'multi'
    gapMs: number
    fadeMs: number
    normalizePeak: boolean
    transcode: 'off' | 'ffmpeg'
    ffmpegPath: string
    cache: 'off' | 'memory' | 'disk'
    cacheTtlMs: number
    cacheMaxEntries: number
    secondsPerChar: number
}

export interface EstimatorConfig {
    samples: number
    minSamples: number
    penaltyCap: number
    suggestMinMs: number
    suggestMaxMs: number
    factor: number
    overheadMs: number
}

export interface LogConfig {
    ringSize: number
}

export interface NoticeConfig {
    mode: 'session' | 'log' | 'off'
    intervalMs: number
}

export interface DegradeConfig {
    tool: 'error' | 'text'
    service: 'error' | 'text'
    command: 'error' | 'text'
}

export interface BenchConfig {
    enabled: boolean
    ladder: number[]
    repeat: number
}

export interface ChatlunaToolConfig {
    enabled: boolean
    name: string
    sendAudio: boolean
    authority: number
}

export interface ChatlunaV2Config {
    enabled: boolean
    order: number
    maxChars: number
}

export interface AutoDetectConfig {
    enabled: boolean
    timeoutMs: number
}

export interface AdapterConfig {
    watchDebounceMs: number
    pollMs: number
    voiceRefreshDebounceMs: number
    maxFileBytes: number
    maxSteps: number
    maxStateKeys: number
    disposeTimeoutMs: number
}

export interface VoicesConfig {
    ttlMs: number
    retryMs: number
    startupDelayMs: number
    maxBackoffMs: number
}

export interface LegacyConfig {
    /** 0.1.15 的后端数组；只用于迁移，不参与请求 */
    backends: any[]
    backendsSource: 'schema' | 'file'
    backendsFile: string
    auto?: any
    aggregate?: any
    timeout?: any
}

export interface Config
    extends LegacyConfig {
    adapterDir: string
    enablePresets: boolean
    adapterWatch: boolean
    allowCodeAdapters: boolean
    autoDetect: AutoDetectConfig
    adapter: AdapterConfig
    budget: BudgetConfig
    retry: RetryConfig
    queue: QueueConfig
    breaker: BreakerConfig
    text: TextConfig
    split: SplitConfig
    toolCall: ToolCallConfig
    command: CommandConfig
    audio: AudioConfig
    estimator: EstimatorConfig
    log: LogConfig
    notice: NoticeConfig
    degrade: DegradeConfig
    bench: BenchConfig
    chatlunaTool: ChatlunaToolConfig
    chatlunaV2: ChatlunaV2Config
    voices: VoicesConfig
    defaultSpeaker: string
}

const budget: BudgetConfig = {
    deadlineMs: 45_000,
    toolDeadlineMs: 30_000,
    serviceDeadlineMs: 45_000,
    commandDeadlineMs: 45_000,
    queueMs: 2000,
    resolveMs: 200,
    prepareMs: 10_000,
    prepareStepMs: 5000,
    prepareBlocking: true,
    connectMs: 3000,
    firstByteMs: 20_000,
    firstByteMinMs: 5000,
    firstByteMaxMs: 30_000,
    idleMs: 10_000,
    reserveMs: 200
}

const retry: RetryConfig = {
    max: 1,
    baseMs: 300,
    maxDelayMs: 2000,
    jitterMs: 200
}

const queue: QueueConfig = { maxConcurrent: 4, perInstance: 2 }

const breaker: BreakerConfig = {
    failureThreshold: 3,
    windowMs: 60_000,
    windowSize: 20,
    failureRate: 0.5,
    cooldownMs: 30_000,
    maxCooldownMs: 600_000,
    authCooldownMs: 300_000,
    halfOpenLeaseMs: 10_000
}

const text: TextConfig = {
    stripMarkdown: true,
    stripEmoji: true,
    newlineAs: 'space',
    blockJoin: '',
    extraTags: []
}

const split: SplitConfig = {
    mode: 'zh_period',
    allowFallback: true,
    minSegmentChars: 8,
    maxSegmentChars: 120,
    maxSegments: 8,
    concurrency: 2
}

const toolCall: ToolCallConfig = { minChars: 2, maxChars: 300 }
const command: CommandConfig = { maxTextChars: 2000 }

const audio: AudioConfig = {
    maxSeconds: 55,
    oversize: 'text',
    gapMs: 300,
    fadeMs: 0,
    normalizePeak: false,
    transcode: 'off',
    ffmpegPath: '',
    cache: 'off',
    cacheTtlMs: 3_600_000,
    cacheMaxEntries: 100,
    secondsPerChar: 0.18
}

const estimator: EstimatorConfig = {
    samples: 32,
    minSamples: 4,
    penaltyCap: 1.2,
    suggestMinMs: 5000,
    suggestMaxMs: 60_000,
    factor: 2,
    overheadMs: 800
}

const log: LogConfig = { ringSize: 100 }
const notice: NoticeConfig = { mode: 'session', intervalMs: 600_000 }
const degrade: DegradeConfig = { tool: 'error', service: 'text', command: 'text' }
const bench: BenchConfig = { enabled: true, ladder: [6, 12, 24], repeat: 2 }
const chatlunaTool: ChatlunaToolConfig = {
    enabled: false,
    name: 'vits_say',
    sendAudio: true,
    authority: 1
}
const chatlunaV2: ChatlunaV2Config = { enabled: true, order: 100, maxChars: 300 }

const autoDetect: AutoDetectConfig = { enabled: false, timeoutMs: 1500 }

const adapter: AdapterConfig = {
    watchDebounceMs: 250,
    pollMs: 5000,
    voiceRefreshDebounceMs: 500,
    maxFileBytes: 1_048_576,
    maxSteps: 8,
    maxStateKeys: 100,
    disposeTimeoutMs: 5000
}

const voices: VoicesConfig = {
    ttlMs: 60_000,
    retryMs: 5000,
    startupDelayMs: 5000,
    maxBackoffMs: 120_000
}

const legacy: LegacyConfig = {
    backends: [],
    backendsSource: 'schema',
    backendsFile: ''
}

const BudgetSchema = Schema.object({
    deadlineMs: Schema.natural()
        .min(1000)
        .max(300_000)
        .default(budget.deadlineMs)
        .description('单请求总预算（ms），应小于外层聊天超时'),
    toolDeadlineMs: Schema.natural()
        .min(1000)
        .max(300_000)
        .default(budget.toolDeadlineMs)
        .description('工具路径总预算'),
    serviceDeadlineMs: Schema.natural()
        .min(1000)
        .max(300_000)
        .default(budget.serviceDeadlineMs)
        .description('服务/渲染路径总预算'),
    commandDeadlineMs: Schema.natural()
        .min(1000)
        .max(300_000)
        .default(budget.commandDeadlineMs)
        .description('指令路径总预算'),
    queueMs: Schema.natural().min(0).max(60_000).default(budget.queueMs),
    resolveMs: Schema.natural().min(0).max(10_000).default(budget.resolveMs),
    prepareMs: Schema.natural().min(0).max(120_000).default(budget.prepareMs),
    prepareStepMs: Schema.natural()
        .min(0)
        .max(60_000)
        .default(budget.prepareStepMs),
    prepareBlocking: Schema.boolean()
        .default(budget.prepareBlocking)
        .description('预处理是否阻塞本次请求；关闭后首次直接走后端默认状态'),
    connectMs: Schema.natural().min(0).max(60_000).default(budget.connectMs),
    firstByteMs: Schema.natural()
        .min(1000)
        .max(180_000)
        .default(budget.firstByteMs),
    firstByteMinMs: Schema.natural()
        .min(1000)
        .max(60_000)
        .default(budget.firstByteMinMs),
    firstByteMaxMs: Schema.natural()
        .min(1000)
        .max(180_000)
        .default(budget.firstByteMaxMs),
    idleMs: Schema.natural().min(0).max(120_000).default(budget.idleMs),
    reserveMs: Schema.natural().min(0).max(5000).default(budget.reserveMs)
}).default(budget)

const RetrySchema = Schema.object({
    max: Schema.natural().min(0).max(5).default(retry.max).description('额外重试次数'),
    baseMs: Schema.natural().min(0).max(10_000).default(retry.baseMs),
    maxDelayMs: Schema.natural().min(0).max(60_000).default(retry.maxDelayMs),
    jitterMs: Schema.natural().min(0).max(5000).default(retry.jitterMs)
}).default(retry)

const QueueSchema = Schema.object({
    maxConcurrent: Schema.natural().min(1).max(64).default(queue.maxConcurrent),
    perInstance: Schema.natural().min(1).max(16).default(queue.perInstance)
}).default(queue)

const BreakerSchema = Schema.object({
    failureThreshold: Schema.natural()
        .min(1)
        .max(100)
        .default(breaker.failureThreshold),
    windowMs: Schema.natural().min(1000).max(600_000).default(breaker.windowMs),
    windowSize: Schema.natural().min(1).max(200).default(breaker.windowSize),
    failureRate: Schema.number().min(0).max(1).default(breaker.failureRate),
    cooldownMs: Schema.natural().min(1000).max(3_600_000).default(breaker.cooldownMs),
    maxCooldownMs: Schema.natural()
        .min(1000)
        .max(24 * 3_600_000)
        .default(breaker.maxCooldownMs),
    authCooldownMs: Schema.natural()
        .min(1000)
        .max(24 * 3_600_000)
        .default(breaker.authCooldownMs),
    halfOpenLeaseMs: Schema.natural()
        .min(100)
        .max(120_000)
        .default(breaker.halfOpenLeaseMs)
}).default(breaker)

const TextSchema = Schema.object({
    stripMarkdown: Schema.boolean().default(text.stripMarkdown),
    stripEmoji: Schema.boolean().default(text.stripEmoji),
    newlineAs: Schema.union(['space', 'period'])
        .default(text.newlineAs),
    blockJoin: Schema.string().default(text.blockJoin).description('多段文本拼接符'),
    extraTags: Schema.array(Schema.string())
        .default([])
        .description('额外要去掉的标签')
}).default(text)

const SplitSchema = Schema.object({
    mode: Schema.union(['none', 'zh_period', 'zh_comma', 'en_period', 'en_comma'])
        .default(split.mode),
    allowFallback: Schema.boolean().default(split.allowFallback),
    minSegmentChars: Schema.natural()
        .min(1)
        .max(200)
        .default(split.minSegmentChars),
    maxSegmentChars: Schema.natural()
        .min(4)
        .max(2000)
        .default(split.maxSegmentChars),
    maxSegments: Schema.natural().min(1).max(64).default(split.maxSegments),
    concurrency: Schema.natural().min(1).max(8).default(split.concurrency)
}).default(split)

const ToolCallSchema = Schema.object({
    minChars: Schema.natural().min(1).max(100).default(toolCall.minChars),
    maxChars: Schema.natural().min(1).max(10_000).default(toolCall.maxChars)
}).default(toolCall)

const CommandSchema = Schema.object({
    maxTextChars: Schema.natural()
        .min(1)
        .max(20_000)
        .default(command.maxTextChars)
}).default(command)

const AudioSchema = Schema.object({
    maxSeconds: Schema.number().min(1).max(600).default(audio.maxSeconds),
    oversize: Schema.union(['text', 'multi']).default(audio.oversize),
    gapMs: Schema.natural().min(0).max(5000).default(audio.gapMs),
    fadeMs: Schema.natural().min(0).max(5000).default(audio.fadeMs),
    normalizePeak: Schema.boolean().default(audio.normalizePeak),
    transcode: Schema.union(['off', 'ffmpeg']).default(audio.transcode),
    ffmpegPath: Schema.string().default(audio.ffmpegPath),
    cache: Schema.union(['off', 'memory', 'disk']).default(audio.cache),
    cacheTtlMs: Schema.natural().default(audio.cacheTtlMs),
    cacheMaxEntries: Schema.natural().default(audio.cacheMaxEntries),
    secondsPerChar: Schema.number()
        .min(0.01)
        .max(5)
        .default(audio.secondsPerChar)
}).default(audio)

const EstimatorSchema = Schema.object({
    samples: Schema.natural().min(4).max(512).default(estimator.samples),
    minSamples: Schema.natural().min(2).max(64).default(estimator.minSamples),
    penaltyCap: Schema.number().min(1).max(2).default(estimator.penaltyCap),
    suggestMinMs: Schema.natural().default(estimator.suggestMinMs),
    suggestMaxMs: Schema.natural().default(estimator.suggestMaxMs),
    factor: Schema.number().min(0.5).max(10).default(estimator.factor),
    overheadMs: Schema.natural().default(estimator.overheadMs)
}).default(estimator)

const LogSchema = Schema.object({
    ringSize: Schema.natural().min(10).max(2000).default(log.ringSize)
}).default(log)

const NoticeSchema = Schema.object({
    mode: Schema.union(['session', 'log', 'off']).default(notice.mode),
    intervalMs: Schema.natural().default(notice.intervalMs)
}).default(notice)

const DegradeSchema = Schema.object({
    tool: Schema.union(['error', 'text']).default(degrade.tool),
    service: Schema.union(['error', 'text']).default(degrade.service),
    command: Schema.union(['error', 'text']).default(degrade.command)
}).default(degrade)

const BenchSchema = Schema.object({
    enabled: Schema.boolean().default(bench.enabled),
    ladder: Schema.array(Schema.natural())
        .default(bench.ladder)
        .description('长度阶梯'),
    repeat: Schema.natural().min(1).max(10).default(bench.repeat)
}).default(bench)

const ChatlunaToolSchema = Schema.object({
    enabled: Schema.boolean().default(chatlunaTool.enabled),
    name: Schema.string().default(chatlunaTool.name),
    sendAudio: Schema.boolean().default(chatlunaTool.sendAudio),
    authority: Schema.natural().min(0).max(5).default(chatlunaTool.authority)
}).default(chatlunaTool)

const ChatlunaV2Schema = Schema.object({
    enabled: Schema.boolean().default(chatlunaV2.enabled),
    order: Schema.natural().min(0).max(10_000).default(chatlunaV2.order),
    maxChars: Schema.natural().min(1).max(10_000).default(chatlunaV2.maxChars)
}).default(chatlunaV2)

const AutoDetectSchema = Schema.object({
    enabled: Schema.boolean().default(autoDetect.enabled),
    timeoutMs: Schema.natural().min(100).max(10_000).default(autoDetect.timeoutMs)
}).default(autoDetect)

const AdapterSchema = Schema.object({
    watchDebounceMs: Schema.natural().default(adapter.watchDebounceMs),
    pollMs: Schema.natural().default(adapter.pollMs),
    voiceRefreshDebounceMs: Schema.natural().default(adapter.voiceRefreshDebounceMs),
    maxFileBytes: Schema.natural().default(adapter.maxFileBytes),
    maxSteps: Schema.natural().min(1).max(32).default(adapter.maxSteps),
    maxStateKeys: Schema.natural().min(1).max(1000).default(adapter.maxStateKeys),
    disposeTimeoutMs: Schema.natural().default(adapter.disposeTimeoutMs)
}).default(adapter)

const VoicesSchema = Schema.object({
    ttlMs: Schema.natural().default(voices.ttlMs),
    retryMs: Schema.natural().default(voices.retryMs),
    startupDelayMs: Schema.natural().default(voices.startupDelayMs),
    maxBackoffMs: Schema.natural().default(voices.maxBackoffMs)
}).default(voices)

export const name = 'local-vitspro'

/** 测试与代码适配器用的完整默认值（与 Schema 的 default 保持一致） */
export function defaultConfig(): Config {
    const value: Config = {
        adapterDir: 'data/local-vitspro/adapters',
        enablePresets: true,
        adapterWatch: true,
        allowCodeAdapters: false,
        autoDetect,
        adapter,
        budget,
        retry,
        queue,
        breaker,
        text,
        split,
        toolCall,
        command,
        audio,
        estimator,
        log,
        notice,
        degrade,
        bench,
        chatlunaTool,
        chatlunaV2,
        voices,
        defaultSpeaker: '',
        ...legacy
    }
    // 深拷贝：调用方可以安全改写
    return JSON.parse(JSON.stringify(value)) as Config
}

export const Config: Schema<Config> = Schema.intersect([
    Schema.object({
        adapterDir: Schema.string()
            .default('data/local-vitspro/adapters')
            .description('用户适配器目录（一目录一实例）'),
        enablePresets: Schema.boolean()
            .default(true)
            .description('启用内置预设（presets/）'),
        adapterWatch: Schema.boolean()
            .default(true)
            .description('监听适配器目录，改动后自动 reload'),
        allowCodeAdapters: Schema.boolean()
            .default(false)
            .description('允许 .js 代码适配器（有执行风险，默认关闭）'),
        autoDetect: AutoDetectSchema,
        defaultSpeaker: Schema.string()
            .default('')
            .description('默认讲者（label/name_LANG，可留空）')
    }),
    Schema.object({
        adapter: AdapterSchema,
        budget: BudgetSchema,
        retry: RetrySchema,
        queue: QueueSchema,
        breaker: BreakerSchema,
        text: TextSchema,
        split: SplitSchema,
        toolCall: ToolCallSchema,
        command: CommandSchema,
        audio: AudioSchema,
        estimator: EstimatorSchema,
        log: LogSchema,
        notice: NoticeSchema,
        degrade: DegradeSchema,
        bench: BenchSchema,
        chatlunaTool: ChatlunaToolSchema,
        chatlunaV2: ChatlunaV2Schema,
        voices: VoicesSchema
    }),
    Schema.object({
        // 旧字段：只用于迁移，不在控制台显示
        backends: Schema.array(Schema.any()).hidden().default([]),
        backendsSource: Schema.union(['schema', 'file'])
            .hidden()
            .default('schema'),
        backendsFile: Schema.string().hidden().default(''),
        auto: Schema.any().hidden(),
        aggregate: Schema.any().hidden(),
        timeout: Schema.any().hidden()
    })
])
