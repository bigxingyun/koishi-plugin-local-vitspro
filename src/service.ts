import { Context, h } from 'koishi'
import * as VitsModule from '@initencounter/vits'
import type {} from '@initencounter/vits'
import { Config } from './config'
import { VoiceRuntime } from './runtime/engine'
import { RuntimePipeline } from './runtime/facade'
import type { ElementLike } from './runtime/finish'
import type { SynthesizeOptions } from './types'

interface VitsLike {
    say(options: {
        input: string
        speaker_id?: number
        output?: h
    }): Promise<h>
}

type VitsConstructor = new (ctx: Context) => VitsLike

/**
 * `@initencounter/vits` 是 CJS 包（`exports.default`），在 ESM 加载器下
 * default 可能指向模块命名空间，这里逐层取值，保证 `extends` 拿到类。
 */
function resolveVitsClass(mod: any): VitsConstructor {
    const candidates = [mod?.default?.default, mod?.default, mod]
    for (const candidate of candidates) {
        if (typeof candidate === 'function') return candidate as VitsConstructor
    }
    throw new Error('无法解析 @initencounter/vits 的 Vits 类')
}

const VitsBase = resolveVitsClass(VitsModule)

/**
 * 服务层：只做 Koishi 元素转换，业务全部在 `VoiceRuntime` + `RuntimePipeline`。
 */
export class VitsProService extends VitsBase {
    readonly runtime: VoiceRuntime
    readonly pipeline: RuntimePipeline
    /** 配置/适配器加载问题（vitsdebug 会展示） */
    configIssues: string[] = []

    constructor(
        ctx: Context,
        public readonly config: Config
    ) {
        super(ctx)
        this.runtime = new VoiceRuntime(ctx, config, {
            logger: ctx.logger('vitspro')
        })
        this.pipeline = new RuntimePipeline({
            runtime: this.runtime,
            config,
            logger: ctx.logger('vitspro')
        })
        this.runtime.start()
        ctx.effect(() => () => this.runtime.dispose())
        this.configIssues = this.runtime.loadWarnings()
    }

    async say(options: {
        input: string
        speaker_id?: number
        session?: any
    }): Promise<h> {
        const element = await this.pipeline.say({
            input: options.input,
            speaker_id: options.speaker_id,
            session: options.session
        })
        return toElement(element)
    }

    /** 指令与 chatluna 工具走这里（按讲者名，而不是 speaker_id） */
    async predict(
        text: string,
        options: SynthesizeOptions = {}
    ): Promise<h> {
        const element = await this.pipeline.synthesize(text, options)
        return toElement(element)
    }

    async dispose(): Promise<void> {
        await this.runtime.dispose()
    }
}

/**
 * 核心返回最小元素结构，这里必须用 koishi `h` 重新构造。
 * 直接交给 satori 会抛 `Invalid content`。
 */
export function toElement(element: ElementLike): h {
    if (!element || typeof element !== 'object') return h.text('')

    if (element.type === 'text') {
        return h.text(String(element.attrs?.content ?? ''))
    }

    if (element.type === 'audio') {
        const src = String(element.attrs?.src ?? '')
        if (!src) return h.text('')
        return h.audio(src)
    }

    const children = (element.children ?? []).map((child) => toElement(child))
    return h(element.type, { ...(element.attrs ?? {}) }, ...children)
}
