import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { defaultConfig } from '../../src/runtime/config'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const dirs: string[] = []
function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-soak-'))
    dirs.push(dir)
    return dir
}

function write(dir: string, label: string) {
    const target = join(dir, 'demo')
    mkdirSync(target, { recursive: true })
    writeFileSync(
        join(target, 'config.yml'),
        `adapter: vits-simple-api\nlabel: ${label}\nconfig:\n  baseUrl: http://127.0.0.1:23456\nvoices:\n  - name: 甲\n    id: a\n    params:\n      type: VITS\n      id: 0\n`,
        'utf8'
    )
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('长稳与泄漏（N06）', () => {
    it('连续 reload 100 次：记录稳定、无异常、内存不膨胀', async () => {
        const dir = tempDir()
        write(dir, 'v0')

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        const { transport } = createStubTransport(() => ({
            status: 200,
            headers: {},
            data: new Uint8Array(buildSilenceWav(50))
        }))
        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, transport, logger: silentLogger }
        )
        runtime.start()

        const baseline = process.memoryUsage().heapUsed
        for (let index = 0; index < 100; index += 1) {
            write(dir, `v${index}`)
            runtime.reload('soak')
            expect(runtime.instances()).toHaveLength(1)
            expect(runtime.instances()[0].status).toBe('active')
        }

        const result = await runtime.synthesize({
            text: '你好。',
            source: 'service'
        })
        expect(result.outcome.kind).toBe('audio')

        const grown = process.memoryUsage().heapUsed - baseline
        // 200MB 上限：只防明显泄漏，不做精确 GC 断言
        expect(grown).toBeLessThan(200 * 1024 * 1024)
        expect(runtime.instances()).toHaveLength(1)
        await runtime.dispose()
    })
})
