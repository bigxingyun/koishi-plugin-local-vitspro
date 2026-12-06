import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectPresets } from '../../src/runtime/detect'
import { createStubTransport, silentLogger } from '../../src/adapters/host'

const dirs: string[] = []
function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-detect-'))
    dirs.push(dir)
    return dir
}

function preset(dir: string, id: string, probe: unknown) {
    const target = join(dir, id)
    mkdirSync(target, { recursive: true })
    writeFileSync(
        join(target, 'adapter.json'),
        JSON.stringify({
            protocol: 'svp/1',
            id,
            label: id,
            capabilities: {
                synthesize: true,
                listVoices: false,
                formats: ['wav']
            },
            connection: { baseUrl: '{{ config.baseUrl }}' },
            synthesize: {
                path: '/tts',
                body: { text: '{{ text }}' },
                response: { mode: 'audio' }
            },
            probe
        }),
        'utf8'
    )
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('预设探针 detectPresets', () => {
    it('命中数多且 score 高的排在前面', async () => {
        const dir = tempDir()
        preset(dir, 'aaa', {
            requests: [{ path: '/openapi.json', expectStatus: [200] }],
            score: 10
        })
        preset(dir, 'bbb', {
            requests: [
                { path: '/openapi.json', expectStatus: [200] },
                { path: '/health', expectStatus: [200] }
            ],
            score: 60
        })
        preset(dir, 'ccc', {
            requests: [
                {
                    path: '/openapi.json',
                    expectStatus: [200],
                    bodyContains: '"/tts"'
                }
            ],
            score: 50
        })

        const { transport } = createStubTransport((call) => {
            if (call.url.endsWith('/health')) {
                return { status: 200, headers: {}, data: 'ok' }
            }
            return { status: 200, headers: {}, data: { paths: { '/tts': {} } } }
        })

        const result = await detectPresets(dir, 'http://127.0.0.1:1', {
            transport,
            logger: silentLogger,
            version: 'test',
            now: Date.now
        }, 500)

        // bbb 命中 2 个请求（20 + score 60 = 80），ccc 命中 1 个（10 + 50 = 60）
        expect(result.map((item) => item.definitionId)).toEqual([
            'bbb',
            'ccc',
            'aaa'
        ])
        expect(result[0].ok).toBe(true)
        expect(result[0].score).toBe(80)
        expect(result[1].score).toBe(60)
    })

    it('探针并发执行，总耗时远小于串行和', async () => {
        const dir = tempDir()
        preset(dir, 'a', {
            requests: [
                { path: '/a1', expectStatus: [200] },
                { path: '/a2', expectStatus: [200] }
            ],
            score: 10
        })
        preset(dir, 'b', {
            requests: [
                { path: '/b1', expectStatus: [200] },
                { path: '/b2', expectStatus: [200] }
            ],
            score: 10
        })

        let active = 0
        let maxActive = 0
        const { transport } = createStubTransport(async () => {
            active += 1
            maxActive = Math.max(maxActive, active)
            await new Promise((resolve) => setTimeout(resolve, 80))
            active -= 1
            return { status: 200, headers: {}, data: 'ok' }
        })

        const started = Date.now()
        const result = await detectPresets(dir, 'http://127.0.0.1:1', {
            transport,
            logger: silentLogger,
            version: 'test',
            now: Date.now
        }, 1000)
        const elapsed = Date.now() - started

        expect(result).toHaveLength(2)
        expect(maxActive).toBeGreaterThanOrEqual(2)
        // 串行需要 320ms；并发约 80ms
        expect(elapsed).toBeLessThan(500)
    })

    it('请求失败记为未命中，不抛错', async () => {
        const dir = tempDir()
        preset(dir, 'bad', {
            requests: [{ path: '/x', expectStatus: [200] }],
            score: 10
        })

        const { transport } = createStubTransport(() => {
            throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
        })

        const result = await detectPresets(dir, 'http://127.0.0.1:1', {
            transport,
            logger: silentLogger,
            version: 'test',
            now: Date.now
        }, 200)

        expect(result).toHaveLength(1)
        expect(result[0].ok).toBe(false)
        expect(result[0].attempts[0].error).toContain('refused')
    })
})
