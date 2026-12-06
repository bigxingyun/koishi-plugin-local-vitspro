import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { watchAdapterDir } from '../../src/runtime/watcher'
import { silentLogger } from '../../src/adapters/host'

const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-watch-'))
    dirs.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('watchAdapterDir', () => {
    it('轮询模式感知文件新增并按去抖回调一次', async () => {
        const dir = tempDir()
        const events: string[] = []
        const watcher = watchAdapterDir({
            dir,
            debounceMs: 20,
            pollMs: 30,
            forcePoll: true,
            logger: silentLogger,
            onChange: (reason) => events.push(reason)
        })

        expect(watcher.mode).toBe('poll')

        const changed = new Promise<void>((resolve) => {
            const timer = setInterval(() => {
                if (events.length > 0) {
                    clearInterval(timer)
                    resolve()
                }
            }, 10)
        })

        writeFileSync(join(dir, 'config.yml'), 'adapter: demo', 'utf8')
        await changed
        watcher.close()

        expect(events).toEqual(['poll'])
    })

    it('关闭后不再触发', async () => {
        const dir = tempDir()
        const events: string[] = []
        const watcher = watchAdapterDir({
            dir,
            debounceMs: 20,
            pollMs: 30,
            forcePoll: true,
            logger: silentLogger,
            onChange: (reason) => events.push(reason)
        })
        watcher.close()

        writeFileSync(join(dir, 'config.yml'), 'adapter: demo', 'utf8')
        await new Promise((resolve) => setTimeout(resolve, 150))
        expect(events).toEqual([])
    })
})
