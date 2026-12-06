/**
 * 声明式适配器定义（`adapter.json`）的结构与校验。
 *
 * 这里只做**结构校验**（协议版本、必填字段、模板能否编译、上限），
 * 不校验任何厂商字段——厂商语义只存在于文件本身。
 */
import type { Capabilities, ErrorClass } from '../protocol/types'
import { SVP_PROTOCOL } from '../protocol/types'
import { compileTemplate } from './template'
import { ExpressionError } from './expression'

export class DefinitionError extends Error {
    constructor(
        message: string,
        readonly path?: string
    ) {
        super(path ? `${path}: ${message}` : message)
        this.name = 'DefinitionError'
    }
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type BodyType = 'json' | 'form' | 'multipart' | 'raw'

export interface AuthSpec {
    type: 'none' | 'bearer' | 'x-api-key' | 'basic' | 'header' | 'query'
    token?: string
    key?: string
    header?: string
    name?: string
    value?: string
    username?: string
    password?: string
}

export interface ConnectionSpec {
    baseUrl: string
    auth?: AuthSpec
    headers?: Record<string, string>
    query?: Record<string, string>
}

export interface FileSpec {
    field: string
    path: string
    filename?: string
    contentType?: string
}

export interface RequestSpec {
    method?: HttpMethod
    path: string
    query?: Record<string, string>
    headers?: Record<string, string>
    body?: unknown
    bodySpread?: string
    querySpread?: string
    headersSpread?: string
    bodyType?: BodyType
    files?: FileSpec[]
    timeout?: TimeoutSpec
}

export interface TimeoutSpec {
    connectMs?: number
    firstByteMs?: number
    totalMs?: number
}

export type ResponseMode = 'audio' | 'json.base64' | 'json.url'

export interface ResponseSpec {
    mode: ResponseMode
    contentType?: string
    /** json.base64：音频字段的 JSON 路径 */
    audioField?: string
    /** json.url：URL 字段的 JSON 路径 */
    urlField?: string
    /** json.url：下载时的鉴权 */
    download?: {
        auth?: AuthSpec
        headers?: Record<string, string>
    }
}

export interface SynthesizeSpec extends RequestSpec {
    response: ResponseSpec
}

export interface PrepareStep {
    request: RequestSpec
    when?: string
    cache?: string
    capture?: Record<string, string>
    timeoutMs?: number
}

export interface DeriveSpec {
    [name: string]: string
}

export interface VoiceInput {
    id?: string
    name?: string
    displayName?: string
    languages?: string[]
    styles?: string[]
    gender?: 'male' | 'female' | 'neutral'
    sampleUrl?: string
    params?: Record<string, unknown>
}

export interface ListVoicesSpec {
    method?: HttpMethod
    path: string
    query?: Record<string, string>
    headers?: Record<string, string>
    response?: {
        /** 列表所在 JSON 路径，如 `$.data`；缺省按根数组 */
        list?: string
        /** 每项字段映射；上下文含 `item`、`index` */
        map?: Record<string, unknown>
        /** 从列表响应 capture 到 state */
        capture?: Record<string, string>
    }
}

export interface VoicesSpec {
    source?: 'manual' | 'remote' | 'both'
    defaults?: VoiceInput[]
}

export interface ErrorsSpec {
    /** 状态码 → 错误类；支持 `4xx` / `5xx` 通配 */
    byStatus?: Record<string, ErrorClass>
    /** 按顺序做字符串包含匹配 */
    byBody?: Array<{ contains: string; class: ErrorClass }>
    /** 覆盖默认可重试集合 */
    retryable?: ErrorClass[]
    /** `header` = 读 Retry-After，或固定毫秒 */
    retryAfterMs?: number | 'header'
}

export interface ProbeSpec {
    requests?: Array<{
        method?: HttpMethod
        path: string
        expectStatus?: number[]
        bodyContains?: string
    }>
    score?: number
}

export interface AdapterDefinition {
    protocol: typeof SVP_PROTOCOL
    id: string
    label: string
    description?: string
    capabilities: Capabilities
    connection: ConnectionSpec
    requires?: string[]
    profile?: { derive?: DeriveSpec }
    prepare?: PrepareStep[]
    synthesize: SynthesizeSpec
    listVoices?: ListVoicesSpec
    voices?: VoicesSpec
    errors?: ErrorsSpec
    probe?: ProbeSpec
}

const MAX_PREPARE_STEPS = 8
const MAX_FILES = 8
const MAX_TEMPLATE_LENGTH = 2000

const AUTH_TYPES = [
    'none',
    'bearer',
    'x-api-key',
    'basic',
    'header',
    'query'
] as const

const BODY_TYPES = ['json', 'form', 'multipart', 'raw'] as const
const RESPONSE_MODES = ['audio', 'json.base64', 'json.url'] as const
const ERROR_CLASSES: ErrorClass[] = [
    'AUTH',
    'FORBIDDEN',
    'NOT_FOUND',
    'BAD_REQUEST',
    'RATE_LIMIT',
    'SERVER',
    'TIMEOUT',
    'CONNECT',
    'CANCELLED',
    'UNSUPPORTED',
    'EMPTY',
    'UNKNOWN'
]

function fail(message: string, path?: string): never {
    throw new DefinitionError(message, path)
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 递归收集字符串模板并在加载时编译，语法错误直接拒绝该文件 */
function compileTemplates(value: unknown, path: string): void {
    if (typeof value === 'string') {
        if (value.length > MAX_TEMPLATE_LENGTH) {
            fail(`模板超过 ${MAX_TEMPLATE_LENGTH} 字符`, path)
        }
        if (!value.includes('{{')) return
        try {
            compileTemplate(value)
        } catch (error) {
            if (error instanceof ExpressionError) {
                fail(`表达式错误：${error.message}`, path)
            }
            throw error
        }
        return
    }

    if (Array.isArray(value)) {
        value.forEach((item, index) =>
            compileTemplates(item, `${path}[${index}]`)
        )
        return
    }

    if (isObject(value)) {
        for (const [key, item] of Object.entries(value)) {
            compileTemplates(item, path ? `${path}.${key}` : key)
        }
    }
}

function assertString(value: unknown, path: string, required = true): void {
    if (value === undefined && !required) return
    if (typeof value !== 'string' || !value.trim()) {
        fail('必须是非空字符串', path)
    }
}

function assertStringMap(
    value: unknown,
    path: string,
    required = false
): void {
    if (value === undefined) {
        if (required) fail('缺少对象', path)
        return
    }
    if (!isObject(value)) fail('必须是对象', path)
    for (const [key, item] of Object.entries(value)) {
        if (typeof item !== 'string') fail('值必须是字符串', `${path}.${key}`)
    }
}

function assertAuth(auth: unknown, path: string): void {
    if (auth === undefined) return
    if (!isObject(auth)) fail('必须是对象', path)
    const type = auth.type
    if (!AUTH_TYPES.includes(type as (typeof AUTH_TYPES)[number])) {
        fail(`auth.type 必须是 ${AUTH_TYPES.join('/')}`, `${path}.type`)
    }
    switch (type) {
        case 'bearer':
            assertString(auth.token, `${path}.token`, false)
            break
        case 'x-api-key':
            assertString(auth.key, `${path}.key`, false)
            break
        case 'basic':
            assertString(auth.username, `${path}.username`, false)
            break
        case 'header':
            assertString(auth.name, `${path}.name`)
            break
        case 'query':
            assertString(auth.name, `${path}.name`)
            break
        default:
            break
    }
}

function assertRequest(
    request: unknown,
    path: string,
    requirePath = true
): void {
    if (!isObject(request)) fail('必须是对象', path)
    assertString(request.path, `${path}.path`, requirePath)

    const method = request.method
    if (
        method !== undefined &&
        !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method))
    ) {
        fail('method 非法', `${path}.method`)
    }

    if (request.bodyType !== undefined) {
        const bodyType = String(request.bodyType)
        if (!BODY_TYPES.includes(bodyType as (typeof BODY_TYPES)[number])) {
            fail(`bodyType 必须是 ${BODY_TYPES.join('/')}`, `${path}.bodyType`)
        }
    }

    assertStringMap(request.query, `${path}.query`)
    assertStringMap(request.headers, `${path}.headers`)

    if (request.bodySpread !== undefined) {
        assertString(request.bodySpread, `${path}.bodySpread`)
    }
    if (request.querySpread !== undefined) {
        assertString(request.querySpread, `${path}.querySpread`)
    }
    if (request.headersSpread !== undefined) {
        assertString(request.headersSpread, `${path}.headersSpread`)
    }

    if (request.files !== undefined) {
        if (!Array.isArray(request.files)) fail('files 必须是数组', `${path}.files`)
        if (request.files.length > MAX_FILES) {
            fail(`files 最多 ${MAX_FILES} 个`, `${path}.files`)
        }
        request.files.forEach((file, index) => {
            const filePath = `${path}.files[${index}]`
            if (!isObject(file)) fail('必须是对象', filePath)
            assertString(file.field, `${filePath}.field`)
            assertString(file.path, `${filePath}.path`)
        })
    }

    compileTemplates(request, path)
}

function assertTimeout(timeout: unknown, path: string): void {
    if (timeout === undefined) return
    if (!isObject(timeout)) fail('必须是对象', path)
    for (const key of ['connectMs', 'firstByteMs', 'totalMs']) {
        const value = timeout[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
            fail('必须是 >= 0 的数字', `${path}.${key}`)
        }
    }
}

/**
 * 把任意 JSON 归一成 `AdapterDefinition`；结构非法抛 `DefinitionError`。
 * 注意：不做厂商字段校验，`config` 完全自由。
 */
export function assertDefinition(raw: unknown): AdapterDefinition {
    if (!isObject(raw)) fail('适配器定义必须是 JSON 对象')

    if (raw.protocol !== SVP_PROTOCOL) {
        fail(
            `protocol 必须是 "${SVP_PROTOCOL}"，收到 ${JSON.stringify(raw.protocol)}`,
            'protocol'
        )
    }

    assertString(raw.id, 'id')
    if (raw.id && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(String(raw.id))) {
        fail('id 只允许小写字母/数字/._-，最长 64', 'id')
    }
    assertString(raw.label, 'label')

    if (!isObject(raw.capabilities)) fail('缺少 capabilities', 'capabilities')
    const capabilities = raw.capabilities
    if (capabilities.synthesize !== true) {
        fail('capabilities.synthesize 必须为 true', 'capabilities.synthesize')
    }
    if (
        !Array.isArray(capabilities.formats) ||
        capabilities.formats.length === 0
    ) {
        fail('capabilities.formats 必须是非空数组', 'capabilities.formats')
    }
    for (const item of capabilities.formats) {
        if (typeof item !== 'string') {
            fail('formats 元素必须是字符串', 'capabilities.formats')
        }
    }
    if (
        capabilities.maxChars !== undefined &&
        (typeof capabilities.maxChars !== 'number' || capabilities.maxChars <= 0)
    ) {
        fail('maxChars 必须是正数', 'capabilities.maxChars')
    }

    if (!isObject(raw.connection)) fail('缺少 connection', 'connection')
    assertString(raw.connection.baseUrl, 'connection.baseUrl')
    assertAuth(raw.connection.auth, 'connection.auth')
    assertStringMap(raw.connection.headers, 'connection.headers')
    assertStringMap(raw.connection.query, 'connection.query')

    if (raw.requires !== undefined) {
        if (
            !Array.isArray(raw.requires) ||
            raw.requires.some((item) => typeof item !== 'string')
        ) {
            fail('requires 必须是字符串数组', 'requires')
        }
    }

    if (raw.profile !== undefined) {
        if (!isObject(raw.profile)) fail('必须是对象', 'profile')
        if (raw.profile.derive !== undefined) {
            assertStringMap(raw.profile.derive, 'profile.derive', true)
        }
    }

    if (raw.prepare !== undefined) {
        if (!Array.isArray(raw.prepare)) fail('prepare 必须是数组', 'prepare')
        if (raw.prepare.length > MAX_PREPARE_STEPS) {
            fail(`prepare 最多 ${MAX_PREPARE_STEPS} 步`, 'prepare')
        }
        raw.prepare.forEach((step, index) => {
            const path = `prepare[${index}]`
            if (!isObject(step)) fail('必须是对象', path)
            assertRequest(step.request, `${path}.request`)
            if (step.when !== undefined) assertString(step.when, `${path}.when`)
            if (step.cache !== undefined) assertString(step.cache, `${path}.cache`)
            if (step.capture !== undefined) {
                assertStringMap(step.capture, `${path}.capture`, true)
            }
            if (step.timeoutMs !== undefined) {
                if (
                    typeof step.timeoutMs !== 'number' ||
                    !Number.isFinite(step.timeoutMs) ||
                    step.timeoutMs < 0
                ) {
                    fail('必须是 >= 0 的数字', `${path}.timeoutMs`)
                }
            }
        })
    }

    if (!isObject(raw.synthesize)) fail('缺少 synthesize', 'synthesize')
    assertRequest(raw.synthesize, 'synthesize')

    const response = raw.synthesize.response
    if (!isObject(response)) {
        fail('缺少 synthesize.response', 'synthesize.response')
    }
    const mode = String(response.mode)
    if (!RESPONSE_MODES.includes(mode as (typeof RESPONSE_MODES)[number])) {
        fail(
            `response.mode 必须是 ${RESPONSE_MODES.join('/')}`,
            'synthesize.response.mode'
        )
    }
    if (mode === 'json.base64') {
        assertString(response.audioField, 'synthesize.response.audioField')
    }
    if (mode === 'json.url') {
        assertString(response.urlField, 'synthesize.response.urlField')
        if (response.download !== undefined) {
            if (!isObject(response.download)) {
                fail('必须是对象', 'synthesize.response.download')
            }
            assertAuth(
                response.download.auth,
                'synthesize.response.download.auth'
            )
        }
    }

    if (raw.listVoices !== undefined) {
        const listVoices = raw.listVoices
        assertRequest(listVoices, 'listVoices')
        if (isObject(listVoices) && listVoices.response !== undefined) {
            const listResponse = listVoices.response
            if (!isObject(listResponse)) {
                fail('必须是对象', 'listVoices.response')
            }
            if (listResponse.list !== undefined) {
                assertString(listResponse.list, 'listVoices.response.list')
            }
            if (listResponse.map !== undefined) {
                if (!isObject(listResponse.map)) {
                    fail('必须是对象', 'listVoices.response.map')
                }
                compileTemplates(
                    listResponse.map,
                    'listVoices.response.map'
                )
            }
            if (listResponse.capture !== undefined) {
                assertStringMap(
                    listResponse.capture,
                    'listVoices.response.capture',
                    true
                )
            }
        }
        if (raw.capabilities.listVoices !== true) {
            // 声明了远端列表却说自己不会拉，属于文件自相矛盾
            fail(
                'listVoices 存在时 capabilities.listVoices 必须为 true',
                'capabilities.listVoices'
            )
        }
    }

    if (raw.voices !== undefined) {
        if (!isObject(raw.voices)) fail('必须是对象', 'voices')
        if (
            raw.voices.source !== undefined &&
            !['manual', 'remote', 'both'].includes(String(raw.voices.source))
        ) {
            fail('source 必须是 manual/remote/both', 'voices.source')
        }
        if (raw.voices.defaults !== undefined) {
            if (!Array.isArray(raw.voices.defaults)) {
                fail('defaults 必须是数组', 'voices.defaults')
            }
            raw.voices.defaults.forEach((voice, index) => {
                const path = `voices.defaults[${index}]`
                if (!isObject(voice)) fail('必须是对象', path)
                if (
                    voice.name === undefined &&
                    voice.id === undefined
                ) {
                    fail('至少要有 name 或 id', path)
                }
                if (
                    voice.languages !== undefined &&
                    (!Array.isArray(voice.languages) ||
                        voice.languages.some(
                            (item: unknown) => typeof item !== 'string'
                        ))
                ) {
                    fail('languages 必须是字符串数组', `${path}.languages`)
                }
                compileTemplates(voice.params ?? {}, `${path}.params`)
            })
        }
    }

    if (raw.errors !== undefined) {
        if (!isObject(raw.errors)) fail('必须是对象', 'errors')
        if (raw.errors.byStatus !== undefined) {
            if (!isObject(raw.errors.byStatus)) {
                fail('必须是对象', 'errors.byStatus')
            }
            for (const [status, errorClass] of Object.entries(raw.errors.byStatus)) {
                if (!/^(?:\d{3}|4xx|5xx)$/.test(status)) {
                    fail('键必须是三位状态码或 4xx/5xx', `errors.byStatus.${status}`)
                }
                if (!ERROR_CLASSES.includes(errorClass as ErrorClass)) {
                    fail('值必须是已知错误类', `errors.byStatus.${status}`)
                }
            }
        }
        if (raw.errors.byBody !== undefined) {
            if (!Array.isArray(raw.errors.byBody)) {
                fail('必须是数组', 'errors.byBody')
            }
            raw.errors.byBody.forEach((item, index) => {
                const path = `errors.byBody[${index}]`
                if (!isObject(item)) fail('必须是对象', path)
                assertString(item.contains, `${path}.contains`)
                if (!ERROR_CLASSES.includes(item.class as ErrorClass)) {
                    fail('class 必须是已知错误类', `${path}.class`)
                }
            })
        }
        if (raw.errors.retryable !== undefined) {
            if (!Array.isArray(raw.errors.retryable)) {
                fail('必须是数组', 'errors.retryable')
            }
            for (const item of raw.errors.retryable) {
                if (!ERROR_CLASSES.includes(item as ErrorClass)) {
                    fail('必须是已知错误类', 'errors.retryable')
                }
            }
        }
        if (raw.errors.retryAfterMs !== undefined) {
            const value = raw.errors.retryAfterMs
            if (
                value !== 'header' &&
                (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
            ) {
                fail('必须是 "header" 或 >= 0 的数字', 'errors.retryAfterMs')
            }
        }
    }

    if (raw.probe !== undefined) {
        if (!isObject(raw.probe)) fail('必须是对象', 'probe')
        if (raw.probe.requests !== undefined) {
            if (!Array.isArray(raw.probe.requests)) {
                fail('必须是数组', 'probe.requests')
            }
            raw.probe.requests.forEach((request, index) => {
                const path = `probe.requests[${index}]`
                if (!isObject(request)) fail('必须是对象', path)
                assertString(request.path, `${path}.path`)
                compileTemplates(request, path)
            })
        }
        if (raw.probe.score !== undefined) {
            if (
                typeof raw.probe.score !== 'number' ||
                !Number.isFinite(raw.probe.score)
            ) {
                fail('必须是数字', 'probe.score')
            }
        }
    }

    // 全量模板编译：任何字符串里的 {{ }} 都必须在加载时通过
    compileTemplates(raw, '')

    return raw as unknown as AdapterDefinition
}
