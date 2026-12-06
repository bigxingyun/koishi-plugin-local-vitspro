import { Context, Schema } from 'koishi'
import { Config, name } from './config'
import { VitsProService } from './service'
import { VoiceEntry } from './types'
import { registerCommands } from './commands'
import { registerChatlunaTool } from './chatluna/tool'
import { registerChatlunaV2Voice } from './chatluna/voice'
import { VitsDegradeError, BackendError } from './runtime/finish'

export { Config, name }
export * from './types'
export { VitsProService } from './service'
export { VitsDegradeError, BackendError } from './runtime/finish'
export { VoiceRuntime } from './runtime/engine'
export { RuntimePipeline } from './runtime/facade'

export const inject = {
    required: ['http'],
    optional: ['translator', 'chatluna']
}

export function apply(ctx: Context, config: Config): void {
    ctx.plugin(VitsProService, config)

    ctx.inject(['vits'], (ctx) => {
        const service = ctx.vits as unknown as VitsProService
        const logger = ctx.logger('vitspro')
        service.configIssues = service.runtime.loadWarnings()

        for (const issue of service.configIssues) {
            logger.warn(`[vitspro] 配置问题：${issue}`)
        }

        // TTS 后端经常比 Koishi 启动慢：拉不到讲者时后台按退避重试
        ctx.on('ready', () => {
            const started = Date.now()
            let attempt = 0
            const disposers: Array<() => void> = []

            const tick = async (): Promise<void> => {
                const voices = await service.pipeline.refreshVoices()
                if (!service.pipeline.needsRefresh()) {
                    logger.info(
                        voices.length > 0
                            ? `讲者列表已就绪：${voices.length} 个`
                            : '没有配置任何讲者（适配器未拉取到远端列表，且实例没有 voices）'
                    )
                    return
                }
                attempt += 1
                const delay = Math.min(
                    config.voices.retryMs * 2 ** Math.min(10, attempt),
                    config.voices.maxBackoffMs
                )
                logger.warn(
                    `讲者列表还没拉全（TTS 后端可能尚未启动），${Math.round(
                        delay / 1000
                    )} 秒后重试`
                )
                disposers.push(ctx.setTimeout(() => void tick(), delay))
            }

            disposers.push(
                ctx.setTimeout(() => void tick(), config.voices.startupDelayMs)
            )
            ctx.effect(() => () => {
                for (const dispose of disposers) dispose()
            })
        })

        // 把拉到的讲者注册成动态 schema，控制台的 defaultSpeaker 变成下拉可选
        service.pipeline.onVoicesChanged = (voices) => {
            syncSpeakerSchema(ctx, voices, config.defaultSpeaker)
        }
        syncSpeakerSchema(ctx, service.pipeline.getVoices(), config.defaultSpeaker)

        registerCommands(ctx, config, service)
        registerChatlunaTool(ctx, config, service)
        registerChatlunaV2Voice(ctx, config, service)
    })
}

/**
 * 把当前讲者列表同步到控制台的 speaker 动态选项。
 * 没有 schema 服务（例如独立 Context 测试）时静默跳过。
 */
function syncSpeakerSchema(
    ctx: Context,
    voices: VoiceEntry[],
    current?: string
): void {
    const schema = (ctx as unknown as { schema?: any }).schema
    if (!schema?.set || voices.length === 0) return

    const keys = voices.map((voice) => voice.key)
    if (current && !keys.includes(current)) keys.push(current)

    schema.set('speaker', Schema.union(keys))
}
