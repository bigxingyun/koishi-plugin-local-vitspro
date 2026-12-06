/**
 * 编排器：一条请求从进入到出结果的唯一路径。
 *
 * 责任：解析实例 → 熔断 → 排队 → prepare → 分段合成 → 音频合成/上限 → Outcome。
 * 不负责：Koishi 集成、文本清洗、讲者注册（那些在 runtime）。
 */
import {
    errorOutcome,
    reasonForError,
    textOutcome,
    toVoiceError,
    VoiceError,
    type JsonObject,
    type Outcome,
    type Reason,
    type VoiceAdapter,
    type VoiceRequest,
    type VoiceResult
} from '../protocol/types'
import { composeAudio } from '../audio/compose'
import { totalDurationMs } from '../audio/limits'
import { CircuitBreaker } from './breaker'
import { LatencyEstimator } from './estimator'
import { QueueFullError, RequestQueue } from './queue'
import {
    RequestLog,
    type RequestRecord,
    type RequestStage
} from './request-log'
import { abortDeadline } from '../protocol/deadline'
import { withRetry, type RetryPolicy } from './retry'
import { SerialGate } from './serial'
import type { LoggerLike } from '../adapters/host'

export interface InstanceHandle {
    /** 实例 id（目录名） */
    key: string
    adapter: VoiceAdapter
    /** 有服务端状态：整条请求串行 */
    stateful?: boolean
}

export interface EngineAudioOptions {
    maxSeconds: number
    oversize: 'text' | 'multi'
    gapMs?: number
}

export interface VoiceEngineOptions {
    logger: LoggerLike
    resolve: (request: VoiceRequest) => InstanceHandle | undefined
    log?: RequestLog
    queue?: RequestQueue
    breaker?: CircuitBreaker
    estimator?: LatencyEstimator
    audio?: EngineAudioOptions
    /** 文本上限；超过直接 TOO_LONG_TEXT */
    maxTextChars?: number
    /** 分段器；默认不切分 */
    split?: (text: string) => string[]
    segmentConcurrency?: number
    now?: () => number
    /** 队列等待上限，默认 2000ms */
    queueTimeoutMs?: number
    /** 覆盖默认重试策略（config.retry） */
    retry?: Partial<RetryPolicy>
}

const DEFAULT_AUDIO: EngineAudioOptions = {
    maxSeconds: 55,
    oversize: 'text',
    gapMs: 300
}

const EMPTY_LOG = new RequestLog(100)

export class VoiceEngine {
    private readonly locks = new Map<string, SerialGate>()
    private readonly now: () => number

    constructor(private readonly options: VoiceEngineOptions) {
        this.now = options.now ?? Date.now
    }

    private get log(): RequestLog {
        return this.options.log ?? EMPTY_LOG
    }

    private get audio(): EngineAudioOptions {
        return this.options.audio ?? DEFAULT_AUDIO
    }

    async synthesize(request: VoiceRequest): Promise<Outcome> {
        const started = this.now()
        const stages: RequestStage[] = []
        let attempts = 0
        let lastError: VoiceError | undefined

        this.log.record({
            id: request.id,
            at: started,
            source: request.context.source,
            textChars: request.text.length,
            stages,
            attempts: 0,
            outcome: 'pending'
        })

        const finish = (
            outcome: Outcome,
            patch: Partial<RequestRecord> = {}
        ): Outcome => {
            const reason =
                outcome.kind === 'text' || outcome.kind === 'error'
                    ? outcome.reason
                    : undefined
            this.log.update(request.id, {
                ...patch,
                stages: [...stages],
                attempts,
                outcome: outcome.kind,
                reason,
                errorClass:
                    outcome.kind === 'error'
                        ? outcome.error.errorClass
                        : patch.errorClass,
                totalMs: this.now() - started
            })
            return outcome
        }

        if (!request.text.trim()) {
            return finish(textOutcome(request.text, 'EMPTY_TEXT'))
        }

        const maxChars = this.options.maxTextChars
        if (maxChars && request.text.length > maxChars) {
            return finish(textOutcome(request.text, 'TOO_LONG_TEXT'))
        }

        const handle = this.options.resolve(request)
        if (!handle) {
            return finish(textOutcome(request.text, 'NO_VOICE'))
        }

        const instanceId = handle.key
        const adapter = handle.adapter
        const breakerKey = `instance:${instanceId}`

        if (this.options.breaker) {
            const state = this.options.breaker.check(breakerKey, started)
            if (!state.allowed) {
                return finish(textOutcome(request.text, 'CIRCUIT_OPEN'), {
                    instanceId,
                    adapterId: adapter.definitionId,
                    voiceKey: request.voice?.id
                })
            }
        }

        let ticket: { release(): void } | undefined
        const queue = this.options.queue
        if (queue) {
            const queueStart = this.now()
            const waitBudget = Math.max(
                0,
                Math.min(
                    this.options.queueTimeoutMs ?? 2000,
                    request.deadline.remaining() - 1000
                )
            )
            try {
                ticket = await queue.acquire(instanceId, {
                    stateful: handle.stateful ?? adapter.capabilities.stateful,
                    timeoutMs: waitBudget
                })
            } catch (error) {
                const reason: Reason =
                    error instanceof QueueFullError ? 'QUEUE_FULL' : reasonForError(error)
                stages.push({
                    name: 'queue',
                    ms: this.now() - queueStart,
                    outcome: reason
                })
                return finish(textOutcome(request.text, reason), {
                    instanceId,
                    adapterId: adapter.definitionId
                })
            }
            stages.push({
                name: 'queue',
                ms: this.now() - queueStart,
                outcome: 'ok'
            })
        }

        const run = async (): Promise<Outcome> => {
            // prepare
            if (adapter.prepare) {
                const prepareStart = this.now()
                try {
                    await this.withDeadline(request, adapter.prepare(request))
                    stages.push({
                        name: 'prepare',
                        ms: this.now() - prepareStart,
                        outcome: 'ok'
                    })
                } catch (error) {
                    const reason = this.prepareReason(error, request)
                    stages.push({
                        name: 'prepare',
                        ms: this.now() - prepareStart,
                        outcome: reason
                    })
                    lastError =
                        error instanceof VoiceError
                            ? error
                            : toVoiceError(error, { errorClass: 'UNKNOWN' })
                    // prepare 失败不进入合成
                    return textOutcome(request.text, reason)
                }
            }

            const segments = this.splitText(request.text)
            const stateful =
                handle.stateful ?? adapter.capabilities.stateful === true
            const concurrency = stateful
                ? 1
                : Math.max(
                      1,
                      Math.min(
                          this.options.segmentConcurrency ?? 1,
                          segments.length
                      )
                  )

            const slots: Array<{
                result?: VoiceResult
                error?: VoiceError
            }> = new Array(segments.length)
            let cursor = 0

            const worker = async (): Promise<void> => {
                while (true) {
                    const index = cursor
                    cursor += 1
                    if (index >= segments.length) return

                    const segment = segments[index]
                    const segmentRequest: VoiceRequest = {
                        ...request,
                        id: `${request.id}#${index + 1}`,
                        text: segment
                    }
                    const segmentStart = this.now()
                    try {
                        const result = await this.withDeadline(
                            request,
                            withRetry(
                                async (attempt) => {
                                    attempts = Math.max(attempts, attempt)
                                    return adapter.synthesize(segmentRequest)
                                },
                                {
                                    policy: this.options.retry,
                                    deadline: request.deadline,
                                    onRetry: (info) => {
                                        stages.push({
                                            name: `retry:${info.attempt}`,
                                            ms: info.delayMs,
                                            outcome: info.error.errorClass
                                        })
                                    }
                                }
                            )
                        )
                        slots[index] = { result }
                        stages.push({
                            name: `segment:${index + 1}`,
                            ms: this.now() - segmentStart,
                            outcome: 'ok'
                        })
                    } catch (error) {
                        const voiceError =
                            error instanceof VoiceError
                                ? error
                                : toVoiceError(error, {
                                      errorClass: 'UNKNOWN'
                                  })
                        slots[index] = { error: voiceError }
                        stages.push({
                            name: `segment:${index + 1}`,
                            ms: this.now() - segmentStart,
                            outcome: voiceError.errorClass
                        })
                    }
                }
            }

            await Promise.all(
                Array.from(
                    { length: Math.min(concurrency, segments.length) },
                    () => worker()
                )
            )

            const results = slots
                .filter((slot) => slot.result)
                .map((slot) => slot.result!)
            lastError = slots.find((slot) => slot.error)?.error

            if (results.some((result) => result.sent)) {
                return { kind: 'sent' }
            }

            if (results.length === 0) {
                // 后端故障统一走「可降级文字」，由出口按来源决定抛错还是回文字
                return textOutcome(request.text, this.reasonOf(lastError, request))
            }

            const assets = results.map((result, index) => ({
                bytes: result.audio,
                format: result.format,
                source: { instanceId, segment: index + 1 }
            }))

            let composed
            try {
                composed = composeAudio(assets, {
                    gapMs: this.audio.gapMs,
                    maxSeconds: this.audio.maxSeconds
                })
            } catch (error) {
                throw new VoiceError('音频合成失败', {
                    errorClass: 'EMPTY',
                    retryable: false,
                    cause: error
                })
            }

            const duration = totalDurationMs(composed.assets)
            const exceeded =
                duration !== undefined &&
                duration > this.audio.maxSeconds * 1000

            if (
                composed.mode === 'multi' &&
                exceeded &&
                this.audio.oversize === 'text'
            ) {
                return textOutcome(request.text, 'TOO_LONG_AUDIO')
            }

            const [first, ...rest] = composed.assets
            if (!first) {
                return textOutcome(request.text, 'ALL_SEGMENTS_FAILED')
            }

            return {
                kind: 'audio',
                audio: {
                    bytes: composed.bytes ?? first.bytes,
                    format: composed.format ?? first.format
                },
                extra: composed.mode === 'multi' ? rest : undefined,
                partial: results.length < segments.length
            }
        }

        let outcome: Outcome
        try {
            const lockKey = instanceId
            outcome =
                handle.stateful ?? adapter.capabilities.stateful
                    ? await this.lockFor(lockKey).run(run)
                    : await run()
        } catch (error) {
            const reason = this.reasonOf(error, request)
            lastError =
                error instanceof VoiceError
                    ? error
                    : toVoiceError(error, { errorClass: 'UNKNOWN' })
            outcome = textOutcome(request.text, reason)
        } finally {
            ticket?.release()
        }

        // 熔断记账
        if (this.options.breaker) {
            if (outcome.kind === 'audio' || outcome.kind === 'sent') {
                this.options.breaker.success(breakerKey, this.now())
            } else if (outcome.kind === 'error') {
                this.options.breaker.failure(breakerKey, outcome.error, this.now())
            } else if (outcome.kind === 'text') {
                const notFailure: Reason[] = [
                    'CANCELLED',
                    'DEADLINE',
                    'QUEUE_FULL',
                    'CIRCUIT_OPEN',
                    'TOO_LONG_AUDIO',
                    'TOO_LONG_TEXT',
                    'EMPTY_TEXT',
                    'TOO_SHORT',
                    'DISABLED',
                    'NO_VOICE'
                ]
                const failure = !notFailure.includes(outcome.reason)
                if (failure) {
                    this.options.breaker.failure(
                        breakerKey,
                        lastError ?? new VoiceError(outcome.reason),
                        this.now()
                    )
                }
            }
        }

        if (lastError && outcome.kind === 'text') {
            stages.push({
                name: 'error',
                ms: 0,
                outcome: `${lastError.errorClass}: ${lastError.message.slice(0, 120)}`
            })
        }

        return finish(outcome, {
            instanceId,
            adapterId: adapter.definitionId,
            voiceKey: request.voice?.id,
            errorClass: lastError?.errorClass
        })
    }

    private splitText(text: string): string[] {
        if (!this.options.split) return [text]
        try {
            const segments = this.options.split(text)
            return segments.length ? segments : [text]
        } catch {
            return [text]
        }
    }

    private lockFor(key: string): SerialGate {
        let gate = this.locks.get(key)
        if (!gate) {
            gate = new SerialGate()
            this.locks.set(key, gate)
        }
        return gate
    }

    /**
     * 即使适配器忽略 signal，也必须按时返回；同时把取消映射成正确的 reason。
     */
    private async withDeadline<T>(
        request: VoiceRequest,
        task: Promise<T>
    ): Promise<T> {
        const deadline = request.deadline
        if (deadline.signal.aborted) {
            throw this.cancelledError(request)
        }

        let timer: ReturnType<typeof setTimeout> | undefined
        let onAbort: (() => void) | undefined
        const cleanup = () => {
            if (timer) clearTimeout(timer)
            if (onAbort) {
                deadline.signal.removeEventListener('abort', onAbort)
            }
        }

        const guard = new Promise<never>((_, reject) => {
            onAbort = () => reject(this.cancelledError(request))
            deadline.signal.addEventListener('abort', onAbort, { once: true })
            timer = setTimeout(() => {
                if (deadline.remaining() <= 0) {
                    abortDeadline(deadline, 'deadline')
                }
                reject(this.cancelledError(request))
            }, Math.max(0, deadline.remaining()))
            timer.unref?.()
        })

        try {
            return await Promise.race([task, guard])
        } finally {
            cleanup()
        }
    }

    private cancelledError(request: VoiceRequest): VoiceError {
        if (request.deadline.reason === 'caller') {
            return new VoiceError('调用方已取消', {
                errorClass: 'CANCELLED',
                retryable: false
            })
        }
        if (request.deadline.reason === 'dispose') {
            return new VoiceError('插件正在卸载', {
                errorClass: 'CANCELLED',
                retryable: false
            })
        }
        return new VoiceError('请求超出总预算', {
            errorClass: 'TIMEOUT',
            retryable: false,
            hint: 'deadlineMs 已到期'
        })
    }

    private prepareReason(error: unknown, request: VoiceRequest): Reason {
        if (request.deadline.signal.aborted) {
            return this.reasonOf(error, request)
        }
        const voiceError = toVoiceError(error)
        if (
            voiceError.errorClass === 'TIMEOUT' ||
            voiceError.errorClass === 'CANCELLED'
        ) {
            return voiceError.errorClass === 'CANCELLED'
                ? 'CANCELLED'
                : 'PREPARE_TIMEOUT'
        }
        return 'PREPARE_FAILED'
    }

    private reasonOf(error: unknown, request: VoiceRequest): Reason {
        if (request.deadline.signal.aborted) {
            return request.deadline.reason === 'caller' ||
                request.deadline.reason === 'dispose'
                ? 'CANCELLED'
                : 'DEADLINE'
        }
        return reasonForError(error)
    }
}

/** 守卫 promise settle 后解除监听（避免长期挂着） */
function guardCleanup(
    guard: Promise<unknown>,
    cleanup: () => void
): Promise<void> {
    return guard.then(
        () => cleanup(),
        () => cleanup()
    )
}

/** 供调试/验收：把请求参数档原样取出 */
export function paramsOf(request: VoiceRequest): JsonObject {
    return request.voice?.params ?? {}
}
