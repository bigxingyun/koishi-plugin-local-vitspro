import { Context, Schema } from 'koishi'
import { readFileSync, watch } from 'node:fs'
import { resolve } from 'node:path'
import { Config, name } from './config'
import { VitsProService } from './service'
import { VoiceEntry } from './types'
import { Backend } from './types'
import { parseBackendsYaml } from './core/backends-file'
import { RefreshLoop } from './core/refresh'
import { normalizeBackends } from './core/backend-config'
import { registerCommands } from './commands'
import { registerChatlunaTool } from './chatluna/tool'
import { registerChatlunaV2Voice } from './chatluna/voice'

export { Config, name }
export * from './types'
export { VitsProService } from './service'
export { Pipeline } from './core/pipeline'
export { VitsDegradeError, BackendError } from './core/errors'

export const inject = {
    required: ['http'],
    optional: ['translator', 'chatluna']
}

export function apply(ctx: Context, config: Config): void {
    // 配置层兜底：type 缺失/写错时按字段推断，无法使用的条目直接剔除并告警
    const normalized = normalizeBackends(config.backends)
    config.backends = normalized.backends

    if (normalized.issues.length > 0) {
        const logger = ctx.logger('vitspro')
        for (const issue of normalized.issues) {
            logger.warn(`[vitspro] 配置问题：${issue}`)
        }
    }

    applyFileMode(ctx, config)

    ctx.plugin(VitsProService, config)

    ctx.inject(['vits'], (ctx) => {
        const service = ctx.vits as unknown as VitsProService
        service.configIssues = normalized.issues
        const logger = ctx.logger('vitspro')

        // TTS 后端经常比 Koishi 启动慢：拉不到讲者时后台按退避重试，
        // 拉到就停，插件卸载时定时器随 ctx 一起回收。
        ctx.on('ready', () => {
            const loop = new RefreshLoop({
                initialDelay: 5000,
                maxDelay: 120000,
                attempt: async () => {
                    const voices = await service.pipeline.refreshVoices()
                    if (!service.pipeline.needsRefresh()) {
                        logger.info(
                            voices.length > 0
                                ? `讲者列表已就绪：${voices.length} 个`
                                : '没有配置任何讲者（后端未启用自动拉取，或 speakers 为空）'
                        )
                        return true
                    }
                    return false
                },
                schedule: (task, delay) => ctx.setTimeout(task, delay),
                onRetry: (delay) => {
                    logger.warn(
                        `讲者列表还没拉全（TTS 后端可能尚未启动），${Math.round(
                            delay / 1000
                        )} 秒后重试`
                    )
                },
                onError: (error) => {
                    logger.warn(
                        `加载讲者失败：${(error as Error)?.message ?? error}`
                    )
                }
            })

            loop.start()
            ctx.effect(() => () => loop.stop())
        })

        // 把拉到的讲者注册成动态 schema，控制台的 defaultSpeaker 变成下拉可选
        service.pipeline.onVoicesChanged = (voices) => {
            syncSpeakerSchema(ctx, voices, config.defaultSpeaker)
        }
        syncSpeakerSchema(
            ctx,
            service.pipeline.getVoices(),
            config.defaultSpeaker
        )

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

    // 把当前配置值也并进去，避免旧配置的讲者不在列表里时保存报错
    const keys = voices.map((voice) => voice.key)
    if (current && !keys.includes(current)) keys.push(current)

    schema.set('speaker', Schema.union(keys))
}

/**
 * 文件模式：读一份 YAML 后端列表（默认 data/local-vitspro/config.yml）。
 * 只认自己的路径，不读旧插件的 data/local-vits/，也不做任何迁移。
 */
function applyFileMode(ctx: Context, config: Config): void {
    if (config.backendsSource !== 'file') return

    const logger = ctx.logger('vitspro')
    const filePath = resolve(ctx.baseDir ?? process.cwd(), config.backendsFile)

    const read = (): Backend[] | null => {
        try {
            return parseBackendsYaml(readFileSync(filePath, 'utf8'))
        } catch (error) {
            logger.warn(
                `读取 ${filePath} 失败（继续使用控制台配置）：${
                    (error as Error)?.message ?? error
                }`
            )
            return null
        }
    }

    const initial = read()
    if (initial) config.backends = initial

    try {
        const watcher = watch(filePath, () => {
            const reload = ctx.setTimeout(() => {
                const next = read()
                if (!next) return
                config.backends = next
                logger.info(`后端配置已热更新（${next.length} 个）`)
                const service = (ctx as unknown as { vits?: VitsProService }).vits
                void service?.pipeline.refreshVoices()
            }, 300)
            void reload
        })

        ctx.effect(() => () => watcher.close())
    } catch (error) {
        logger.warn(
            `无法监听 ${filePath}（改为仅启动时读取）：${
                (error as Error)?.message ?? error
            }`
        )
    }
}








