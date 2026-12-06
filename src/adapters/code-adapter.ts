/**
 * 代码适配器（CJS）：`adapter.js` 导出协议描述 + `create(context)` 工厂。
 *
 * 安全边界：用户目录默认不加载；内置 `presets/<id>/adapter.js` 随包受信。
 * 工厂拿到的只有 host / config / instanceId，不允许 import 插件内部实现。
 */
import {
    SVP_PROTOCOL,
    VoiceError,
    toVoiceError,
    type Capabilities,
    type JsonObject,
    type VoiceAdapter,
    type VoiceDescriptor,
    type VoiceRequest,
    type VoiceResult
} from '../protocol/types'
import type { AdapterHost } from './host'

export interface CodeAdapterContext {
    instanceId: string
    label: string
    config: JsonObject
    host: AdapterHost
}

export interface CodeAdapterImplementation {
    synthesize(request: VoiceRequest): Promise<VoiceResult>
    listVoices?(): Promise<VoiceDescriptor[]>
    prepare?(request: VoiceRequest): Promise<void>
    dispose?(): Promise<void>
}

export interface CodeAdapterModule {
    protocol: string
    id: string
    label?: string
    capabilities: Capabilities
    create(context: CodeAdapterContext): CodeAdapterImplementation
}

function normalizeCodeError(error: unknown): VoiceError {
    if (error instanceof VoiceError) return error
    const raw = error as any
    const errorClass = raw?.errorClass
    if (typeof errorClass === 'string') {
        return new VoiceError(String(raw.message ?? '代码适配器失败'), {
            errorClass: errorClass as any,
            retryable: raw.retryable === true,
            status: typeof raw.status === 'number' ? raw.status : undefined,
            hint: raw.hint,
            cause: error
        })
    }
    return toVoiceError(error, { errorClass: 'SERVER', retryable: false })
}

/** 解析并校验代码适配器模块（不改缓存） */
export function assertCodeAdapterModule(
    candidate: unknown,
    file: string
): CodeAdapterModule {
    const mod = candidate as CodeAdapterModule
    if (!mod || typeof mod !== 'object') {
        throw new Error(`${file}: 必须导出对象`)
    }
    if (mod.protocol !== SVP_PROTOCOL) {
        throw new Error(
            `${file}: protocol 必须是 "${SVP_PROTOCOL}"，收到 ${JSON.stringify(
                mod.protocol
            )}`
        )
    }
    if (typeof mod.id !== 'string' || !mod.id.trim()) {
        throw new Error(`${file}: 缺少 id`)
    }
    if (!mod.capabilities || mod.capabilities.synthesize !== true) {
        throw new Error(`${file}: capabilities.synthesize 必须为 true`)
    }
    if (typeof mod.create !== 'function') {
        throw new Error(`${file}: 缺少 create(context)`)
    }
    return mod
}

export function loadCodeAdapter(
    file: string,
    instanceId: string,
    label: string,
    config: JsonObject,
    host: AdapterHost
): { adapter: VoiceAdapter; definitionId: string } {
    // 热加载：清掉旧模块，保证文件改动生效
    try {
        delete require.cache[require.resolve(file)]
    } catch {
        // 首次加载时 resolve 可能失败，交给下面的 require 报错
    }

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const loaded = require(file) as unknown
    const mod = assertCodeAdapterModule(loaded, file)

    const instance = mod.create({
        instanceId,
        label,
        config,
        host
    })

    if (!instance || typeof instance.synthesize !== 'function') {
        throw new Error(`${file}: create() 必须返回带 synthesize() 的对象`)
    }

    const adapter: VoiceAdapter = {
        id: instanceId,
        definitionId: mod.id,
        label,
        capabilities: mod.capabilities,
        async synthesize(request) {
            try {
                return await instance.synthesize(request)
            } catch (error) {
                throw normalizeCodeError(error)
            }
        },
        async listVoices() {
            if (!instance.listVoices) return []
            try {
                return await instance.listVoices()
            } catch (error) {
                throw normalizeCodeError(error)
            }
        },
        async prepare(request) {
            if (!instance.prepare) return
            try {
                await instance.prepare(request)
            } catch (error) {
                throw normalizeCodeError(error)
            }
        },
        async dispose() {
            try {
                await instance.dispose?.()
            } catch {
                // 卸载失败不阻塞替换
            }
        }
    }

    if (!instance.listVoices) delete (adapter as any).listVoices
    if (!instance.prepare) delete (adapter as any).prepare

    return { adapter, definitionId: mod.id }
}
