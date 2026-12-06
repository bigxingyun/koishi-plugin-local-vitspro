import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { loadInstances } from '../../src/adapters/loader'
import { createStubTransport, silentLogger } from '../../src/adapters/host'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-sec-'))
    dirs.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function load(adapterDir: string) {
    const { transport } = createStubTransport(() => ({
        status: 200,
        headers: {},
        data: {}
    }))
    return loadInstances({
        presetDir: join(root, 'presets'),
        adapterDir,
        host: {
            transport,
            logger: silentLogger,
            version: 'test',
            now: Date.now
        }
    })
}

describe('S02 路径穿越', () => {
    it('指向目录外的 junction/符号链接被拒绝', () => {
        const base = tempDir()
        const outside = tempDir()
        writeFileSync(
            join(outside, 'config.yml'),
            'adapter: vits-simple-api\nlabel: 越界\nconfig:\n  baseUrl: http://x\n',
            'utf8'
        )
        writeFileSync(
            join(outside, 'adapter.json'),
            JSON.stringify({
                protocol: 'svp/1',
                id: 'evil',
                label: 'evil',
                capabilities: {
                    synthesize: true,
                    listVoices: false,
                    formats: ['wav']
                },
                connection: { baseUrl: 'http://x' },
                synthesize: {
                    path: '/x',
                    body: {},
                    response: { mode: 'audio' }
                }
            }),
            'utf8'
        )

        try {
            symlinkSync(outside, join(base, 'evil'), 'junction')
        } catch {
            // 平台不支持时跳过（Linux 用 dir 链接，Windows 用 junction）
            return
        }

        const result = load(base)
        const record = result.records.find((item) => item.id === 'evil')
        expect(record?.status).toBe('invalid')
        expect(record?.error).toContain('路径越界')
    })

    it('正常目录仍可加载（拒绝越界不影响其它实例）', () => {
        const base = tempDir()
        const target = join(base, 'ok')
        mkdirSync(target, { recursive: true })
        writeFileSync(
            join(target, 'config.yml'),
            'adapter: vits-simple-api\nlabel: 正常\nconfig:\n  baseUrl: http://x\nvoices:\n  - name: 甲\n    params:\n      type: VITS\n      id: 0\n',
            'utf8'
        )

        const result = load(base)
        expect(result.records[0].status).toBe('active')
    })
})
