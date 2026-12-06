import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 分层守卫（任务书 §3.1 / §14.10）：
 * - protocol / mapping / audio / engine 禁止 import koishi
 * - 核心禁止出现厂商字段名（只允许出现在 presets/ 与旧代码里，P2 会删旧代码）
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src')
const layers = ['protocol', 'mapping', 'audio', 'engine']

function normalizePath(file: string): string {
    return file.replaceAll('\\\\', '/')
}

function walk(dir: string): string[] {
    const out: string[] = []
    for (const name of readdirSync(dir)) {
        const file = join(dir, name)
        if (statSync(file).isDirectory()) out.push(...walk(file))
        else if (file.endsWith('.ts')) out.push(file)
    }
    return out
}

const files = layers.flatMap((layer) => walk(join(root, layer)))

const VENDOR_FIELDS = [
    'gpt_weights',
    'sovits_weights',
    'reference_id',
    'ref_audio_path',
    'refer_wav_path',
    'characterId',
    'chunk_length',
    'prompt_text'
]

describe('分层守卫', () => {
    it('核心四层不 import koishi', () => {
        expect(files.length).toBeGreaterThan(10)
        const offenders = files.filter((file) => {
            const text = readFileSync(file, 'utf8')
            return /from\s+['"]koishi['"]/.test(text) ||
                /require\(['"]koishi['"]\)/.test(text) ||
                /from\s+['"]koishi\/[^'"]+['"]/.test(text)
        })
        expect(offenders.map((file) => relative(root, file))).toEqual([])
    })

    it('核心不出现厂商字段名', () => {
        const offenders: string[] = []
        for (const file of files) {
            const text = readFileSync(file, 'utf8')
            for (const field of VENDOR_FIELDS) {
                if (text.includes(field)) {
                    offenders.push(`${relative(root, file)}: ${field}`)
                }
            }
        }
        expect(offenders).toEqual([])
    })

    it('厂商字段只允许出现在兼容迁移模块', () => {
        const all = walk(root)
        const allowed = new Set([normalizePath(join(root, 'runtime', 'migrate.ts'))])
        const offenders: string[] = []
        for (const file of all) {
            if (allowed.has(normalizePath(file))) continue
            const text = readFileSync(file, 'utf8')
            for (const field of VENDOR_FIELDS) {
                if (text.includes(field)) {
                    offenders.push(`${relative(root, file)}: ${field}`)
                }
            }
        }
        expect(offenders).toEqual([])
    })

    it('核心不 import 旧 runtime（src/core、src/adapters 的旧实现）', () => {
        const offenders = files.filter((file) => {
            const text = readFileSync(file, 'utf8')
            return /from\s+['"]\.\.?\/core\//.test(text) ||
                /from\s+['"]\.\.?\/adapters\/(?!host|types)[^'"]+['"]/.test(text)
        })
        expect(offenders.map((file) => relative(root, file))).toEqual([])
    })
})
