/**
 * 声明式适配器编译器：`adapter.json` + 实例配置 → `VoiceAdapter`。
 *
 * 这里是「插件不认识厂商字段」的落点：它只认 derive / prepare / synthesize
 * 三种声明，以及 state / cache 两种实例内状态。
 */
import type {
    AdapterDefinition,
    PrepareStep,
    RequestSpec,
    VoiceInput
} from '../mapping/definition'
import {
    type AdapterTimeouts,
    type TimeoutDefaults
} from './types'
import {
    VoiceError,
    type Capabilities,
    type JsonObject,
    type JsonValue,
    type VoiceAdapter,
    type VoiceDescriptor,
    type VoiceRequest,
    type VoiceResult
} from '../protocol/types'
import { AdapterState, PrepareCache } from '../mapping/state'
import {
    buildRequest,
    summarizeRequest,
    type BuiltRequest,
    type MappingContext
} from '../mapping/request'
import { parseResponse } from '../mapping/response'
import { mapError } from '../mapping/errors'
import {
    mapRemoteVoices,
    mergeVoices,
    normalizeVoices
} from '../mapping/voices'
import { isTruthy } from '../mapping/expression'
import { render, renderString } from '../mapping/template-cache'
import type { AdapterHost, TransportResponse } from './host'
import { SerialGate } from '../engine/serial'

export interface CompileAdapterOptions {
    definition: AdapterDefinition
    /** 实例 id（目录名） */
    instanceId: string
    label?: string
    config?: JsonObject
    /** 实例自己的参数档；覆盖定义里的默认档 */
    voices?: VoiceInput[]
    /** 覆盖定义的 voices.source（旧配置 autoPullSpeaker=false → manual） */
    voicesSource?: 'manual' | 'remote' | 'both'
    timeouts?: AdapterTimeouts
    defaults?: Partial<TimeoutDefaults>
    host: AdapterHost
}

const DEFAULT_TIMEOUTS: TimeoutDefaults = {
    prepareMs: 10_000,
    stepMs: 5_000,
    firstByteMs: 30_000
}

const RESERVE_MS = 200

function cancelled(request: VoiceRequest): VoiceError {
    const deadline = request.deadline
    if (deadline.reason === 'dispose') {
        return new VoiceError('插件正在卸载', {
            errorClass: 'CANCELLED',
            retryable: false
        })
    }
    if (deadline.reason === 'caller') {
        return new VoiceError('调用方已取消', {
            errorClass: 'CANCELLED',
            retryable: false
        })
    }
    return new VoiceError('请求超出总预算', {
        errorClass: 'TIMEOUT',
        retryable: false,
        hint: 'deadline 已到期'
    })
}

function ensureNotAborted(request: VoiceRequest): void {
    if (request.deadline.signal.aborted || request.deadline.remaining() <= 0) {
        throw cancelled(request)
    }
}

function decodeBody(data: unknown): unknown {
    if (data instanceof Uint8Array) {
        return Buffer.from(data).toString('utf8').slice(0, 500)
    }
    if (Buffer.isBuffer(data)) return data.toString('utf8').slice(0, 500)
    return data
}

function isSuccess(status: number): boolean {
    return status >= 200 && status < 300
}

/**
 * 计算一次请求的映射上下文。`derive` 结果按声明顺序累积。
 */
function buildContext(
    request: VoiceRequest,
    definition: AdapterDefinition,
    config: JsonObject,
    state: AdapterState,
    host: AdapterHost,
    params: JsonObject,
    derived: JsonObject
): MappingContext {
    const context: MappingContext = {
        text: request.text,
        voice: {
            id: request.voice?.id ?? null,
            name: request.voice?.name ?? null,
            params
        },
        params,
        language: request.language ?? null,
        style: request.style ?? null,
        speed: request.speed ?? null,
        format: request.format
            ? ({ ...request.format } as JsonObject)
            : null,
        config,
        state: state.snapshot(),
        derived,
        host: { version: host.version, requestId: request.id },
        now: host.now()
    }
    return context
}

function evaluateDerive(
    definition: AdapterDefinition,
    base: MappingContext
): JsonObject {
    const derived: JsonObject = {}
    const spec = definition.profile?.derive
    if (!spec) return derived

    for (const [key, template] of Object.entries(spec)) {
        const value = render(template, { ...base, derived })
        derived[key] = value as JsonValue
    }
    return derived
}

export function compileAdapter(options: CompileAdapterOptions): VoiceAdapter {
    const { definition, instanceId, host } = options
    const config: JsonObject = options.config ?? {}
    const label = options.label ?? definition.label
    const timeouts = {
        ...DEFAULT_TIMEOUTS,
        ...options.defaults,
        ...options.timeouts
    }

    // requires：缺失即实例不可用，但不影响其它实例
    for (const key of definition.requires ?? []) {
        const value = (config as Record<string, unknown>)[key]
        if (value === undefined || value === null || value === '') {
            throw new VoiceError(
                `实例 ${instanceId} 缺少必需配置：${key}`,
                {
                    errorClass: 'BAD_REQUEST',
                    retryable: false,
                    hint: '检查 config.yml 的 config 字段'
                }
            )
        }
    }

    const defaults = normalizeVoices(definition.voices?.defaults, [])
    const instanceVoices = normalizeVoices(options.voices, [])
    const localVoices = mergeVoices(defaults, instanceVoices)

    const state = new AdapterState()
    const cache = new PrepareCache()
    const prepareGate = new SerialGate()

    function resolveParams(request: VoiceRequest): JsonObject {
        const requested = request.voice
        const descriptor = requested
            ? localVoices.find(
                  (voice) =>
                      (requested.id && voice.id === requested.id) ||
                      (!requested.id && requested.name && voice.name === requested.name)
              )
            : undefined

        return {
            ...(descriptor?.params ?? {}),
            ...(requested?.params ?? {})
        }
    }

    function contextFor(
        request: VoiceRequest,
        derived: JsonObject,
        params: JsonObject
    ): MappingContext {
        return buildContext(
            request,
            definition,
            config,
            state,
            host,
            params,
            derived
        )
    }

    async function execute(
        request: VoiceRequest,
        spec: RequestSpec,
        context: MappingContext,
        responseType: 'json' | 'arraybuffer',
        timeoutMs: number
    ): Promise<TransportResponse> {
        const built: BuiltRequest = buildRequest(
            spec,
            context,
            definition.connection
        )
        ensureNotAborted(request)

        const remaining = request.deadline.remaining() - RESERVE_MS
        const effectiveTimeout = Math.max(0, Math.min(timeoutMs, remaining))
        if (effectiveTimeout <= 0) throw cancelled(request)

        host.logger.debug(
            `[${instanceId}] ${built.method} ${summarizeRequest(built).url}`
        )

        try {
            return await host.transport.request({
                method: built.method,
                url: built.url,
                headers: built.headers,
                body: built.body,
                responseType,
                timeoutMs: effectiveTimeout,
                signal: request.deadline.signal
            })
        } catch (error) {
            if (request.deadline.signal.aborted) throw cancelled(request)
            throw mapError(definition.errors, {
                error,
                providerId: instanceId
            })
        }
    }

    const adapter: VoiceAdapter & {
        readonly definition: AdapterDefinition
        readonly localVoices: VoiceDescriptor[]
        readonly timeouts: typeof timeouts
    } = {
        id: instanceId,
        definitionId: definition.id,
        label,
        capabilities: definition.capabilities as Capabilities,
        definition,
        localVoices,
        timeouts,

        async prepare(request: VoiceRequest): Promise<void> {
            const steps: PrepareStep[] = definition.prepare ?? []
            if (!steps.length) return

            await prepareGate.run(async () => {
                ensureNotAborted(request)
                const params = resolveParams(request)
                const base = contextFor(request, {}, params)
                const derived = evaluateDerive(definition, base)
                const prepareStart = host.now()
                const budget =
                    Math.min(
                        timeouts.prepareMs,
                        request.deadline.remaining() - RESERVE_MS
                    ) || 0

                if (budget <= 0) throw cancelled(request)

                for (const step of steps) {
                    ensureNotAborted(request)
                    const context = contextFor(request, derived, params)

                    if (step.when !== undefined) {
                        const value = render(step.when, context)
                        if (!isTruthy(value as JsonValue)) continue
                    }

                    const cacheKey =
                        step.cache === undefined
                            ? undefined
                            : renderString(step.cache, context)
                    if (cache.has(cacheKey)) continue

                    const elapsed = host.now() - prepareStart
                    const stepBudget = Math.min(
                        step.timeoutMs ?? timeouts.stepMs,
                        budget - elapsed
                    )
                    if (stepBudget <= 0) {
                        throw new VoiceError('预处理超出预算', {
                            errorClass: 'TIMEOUT',
                            retryable: false,
                            hint: `prepareMs=${timeouts.prepareMs}`
                        })
                    }

                    const response = await execute(
                        request,
                        step.request,
                        context,
                        'json',
                        stepBudget
                    )

                    if (!isSuccess(response.status)) {
                        throw mapError(definition.errors, {
                            status: response.status,
                            headers: response.headers,
                            body: response.data,
                            providerId: instanceId
                        })
                    }

                    if (step.capture) {
                        state.capture(step.capture, response.data)
                    }
                    cache.add(cacheKey)
                }
            })
        },

        async synthesize(request: VoiceRequest): Promise<VoiceResult> {
            ensureNotAborted(request)

            const params = resolveParams(request)
            const base = contextFor(request, {}, params)
            const derived = evaluateDerive(definition, base)
            const context = contextFor(request, derived, params)

            const spec = definition.synthesize
            const timeoutMs =
                spec.timeout?.firstByteMs ??
                spec.timeout?.totalMs ??
                timeouts.firstByteMs

            const responseType: 'json' | 'arraybuffer' =
                spec.response.mode === 'audio' ? 'arraybuffer' : 'json'

            const response = await execute(
                request,
                spec,
                context,
                responseType,
                timeoutMs
            )

            if (!isSuccess(response.status)) {
                throw mapError(definition.errors, {
                    status: response.status,
                    headers: response.headers,
                    body: decodeBody(response.data),
                    providerId: instanceId
                })
            }

            const parsed = await parseResponse(spec.response, {
                status: response.status,
                headers: response.headers,
                data: response.data,
                contentType:
                    response.headers?.['content-type'] ??
                    response.headers?.['Content-Type']
            }, {
                connection: definition.connection,
                context,
                expectedFormat: definition.capabilities.formats[0],
                timeoutMs,
                download: host.transport.download
                    ? (url, downloadOptions) =>
                          host.transport.download!(url, {
                              ...downloadOptions,
                              signal: request.deadline.signal
                          })
                    : undefined
            })

            if (request.deadline.signal.aborted) throw cancelled(request)

            return {
                audio: parsed.audio,
                format: parsed.format,
                sent: false,
                meta: {
                    provider: instanceId,
                    voiceId: request.voice?.id,
                    raw: parsed.raw
                }
            }
        },

        async listVoices(): Promise<VoiceDescriptor[]> {
            const source =
                options.voicesSource ??
                (definition.listVoices
                    ? definition.voices?.source ?? 'remote'
                    : 'manual')
            if (source === 'manual' || !definition.listVoices) {
                return [...localVoices]
            }

            const request = syntheticRequest(instanceId)
            const params: JsonObject = {}
            const base = contextFor(request, {}, params)
            const context = contextFor(
                request,
                evaluateDerive(definition, base),
                params
            )

            const response = await execute(
                request,
                definition.listVoices,
                context,
                'json',
                timeouts.stepMs
            )

            if (!isSuccess(response.status)) {
                throw mapError(definition.errors, {
                    status: response.status,
                    headers: response.headers,
                    body: response.data,
                    providerId: instanceId
                })
            }

            const responseSpec = definition.listVoices.response
            state.capture(responseSpec?.capture, response.data)
            const remote = mapRemoteVoices(
                response.data,
                responseSpec,
                context,
                localVoices[0]?.languages ?? []
            )

            return mergeVoices(localVoices, remote)
        },

        async dispose(): Promise<void> {
            state.clear()
            cache.clear()
        }
    }

    return adapter
}

/** listVoices 没有真实用户请求，用一条最小请求承载 deadline/日志 */
function syntheticRequest(instanceId: string): VoiceRequest {
    const controller = new AbortController()
    return {
        protocol: 'svp/1',
        id: `list:${instanceId}`,
        text: '',
        deadline: {
            at: Date.now() + 10_000,
            signal: controller.signal,
            remaining: () => 10_000
        },
        context: { source: 'service' }
    }
}
