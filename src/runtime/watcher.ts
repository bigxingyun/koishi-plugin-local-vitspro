/**
 * 适配器目录监听：优先 `fs.watch({ recursive: true })`，失败回退轮询。
 *
 * 去抖后回调一次；回调抛错只打日志，不影响后续事件。
 */
import { existsSync, readdirSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'
import type { LoggerLike } from '../adapters/host'

export interface AdapterWatcherOptions {
    dir: string
    debounceMs: number
    pollMs: number
    onChange: (reason: string) => void
    logger: LoggerLike
    /** 测试用：强制轮询 */
    forcePoll?: boolean
}

export interface AdapterWatcher {
    readonly mode: 'watch' | 'poll'
    close(): void
}

function signature(dir: string): string {
    const parts: string[] = []
    const walk = (current: string, depth: number) => {
        if (depth > 2) return
        let entries: string[]
        try {
            entries = readdirSync(current)
        } catch {
            return
        }
        for (const name of entries.sort()) {
            if (name.startsWith('.') || name === 'node_modules') continue
            const file = join(current, name)
            try {
                const info = statSync(file)
                if (info.isDirectory()) {
                    parts.push(`${name}/`)
                    walk(file, depth + 1)
                } else {
                    parts.push(`${name}:${info.size}:${info.mtimeMs}`)
                }
            } catch {
                // 文件可能在扫描间隙被删除
            }
        }
    }
    walk(dir, 0)
    return parts.join('|')
}

export function watchAdapterDir(options: AdapterWatcherOptions): AdapterWatcher {
    const { dir, logger } = options
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let poller: ReturnType<typeof setInterval> | undefined
    let fsWatcher: ReturnType<typeof watch> | undefined
    let lastSignature = ''

    const fire = (reason: string) => {
        if (closed) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
            if (closed) return
            try {
                options.onChange(reason)
            } catch (error) {
                logger.warn(
                    `[vitspro] 适配器重载失败：${(error as Error)?.message ?? error}`
                )
            }
        }, options.debounceMs)
        timer.unref?.()
    }

    const startPolling = () => {
        lastSignature = signature(dir)
        poller = setInterval(() => {
            if (closed) return
            const next = signature(dir)
            if (next !== lastSignature) {
                lastSignature = next
                fire('poll')
            }
        }, options.pollMs)
        poller.unref?.()
    }

    if (!options.forcePoll) {
        try {
            fsWatcher = watch(dir, { recursive: true }, () => fire('watch'))
            fsWatcher.on?.('error', (error) => {
                logger.warn(
                    `[vitspro] 目录监听失败，改为轮询：${(error as Error)?.message ?? error}`
                )
                fsWatcher?.close()
                fsWatcher = undefined
                if (!poller) startPolling()
            })
        } catch (error) {
            logger.warn(
                `[vitspro] 目录监听不可用，改为轮询：${(error as Error)?.message ?? error}`
            )
        }
    }

    if (options.forcePoll || !fsWatcher) startPolling()

    return {
        mode: fsWatcher ? 'watch' : 'poll',
        close() {
            closed = true
            if (timer) clearTimeout(timer)
            if (poller) clearInterval(poller)
            fsWatcher?.close()
        }
    }
}

/** 目录是否存在且可读 */
export function isWatchable(dir: string): boolean {
    try {
        return existsSync(dir) && statSync(dir).isDirectory()
    } catch {
        return false
    }
}
