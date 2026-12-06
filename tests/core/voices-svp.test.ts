import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { defaultConfig } from '../../src/runtime/config'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-voices-'))
    dirs.push(dir)
    return dir
}

function instance(
    dir: string,
    id: string,
    label: string,
    voices: Array<{ name: string; id: string; languages: string[] }>
) {
    const target = join(dir, id)
    mkdirSync(target, { recursive: true })
    writeFileSync(
        join(target, 'config.yml'),
        [
            'adapter: vits-simple-api',
            `label: ${label}`,
            'config:',
            '  baseUrl: http://127.0.0.1:23456',
            'voices:',
            ...voices.flatMap((voice) => [
                `  - name: ${voice.name}`,
                `    id: ${voice.id}`,
                `    languages: [${voice.languages.join(', ')}]`,
                '    params:',
                '      type: VITS',
                '      id: 0'
            ])
        ].join('\n'),
        'utf8'
    )
}

function runtime(dir: string) {
    const config = defaultConfig()
    config.adapterDir = dir
    config.adapterWatch = false
    const { transport } = createStubTransport(() => ({
        status: 200,
        headers: { 'content-type': 'audio/wav' },
        data: new Uint8Array(buildSilenceWav(50))
    }))
    return new VoiceRuntime(
        { baseDir: dir, http: {}, logger: () => silentLogger } as any,
        config,
        { adapterDir: dir, presetDir: join(root, 'presets'), transport, logger: silentLogger }
    )
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('F06 讲者解析', () => {
    it('key = label/name_LANG，每语言一条，speaker_id 从 1 开始', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲后端', [
            { name: '银狼', id: 'yinlang', languages: ['ZH', 'JA'] }
        ])
        const rt = runtime(dir)
        rt.start()

        const entries = rt.voiceEntries()
        expect(entries.map((entry) => entry.key)).toEqual([
            '甲后端/银狼_ZH',
            '甲后端/银狼_JA'
        ])
        expect(rt.entryById(1)?.key).toBe('甲后端/银狼_ZH')
        expect(rt.entryById(2)?.key).toBe('甲后端/银狼_JA')
        expect(rt.entryById(3)).toBeUndefined()
        await rt.dispose()
    })

    it('不同后端的同名讲者不冲突', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲', [{ name: '银狼', id: 'a', languages: ['ZH'] }])
        instance(dir, 'b', '乙', [{ name: '银狼', id: 'b', languages: ['ZH'] }])
        const rt = runtime(dir)
        rt.start()

        const keys = rt.voiceEntries().map((entry) => entry.key)
        expect(keys).toHaveLength(2)
        expect(new Set(keys).size).toBe(2)
        expect(keys).toContain('甲/银狼_ZH')
        expect(keys).toContain('乙/银狼_ZH')
        await rt.dispose()
    })

    it('defaultSpeaker 命中时优先使用；找不到回落第一个', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲', [{ name: '银狼', id: 'a', languages: ['ZH'] }])
        instance(dir, 'b', '乙', [{ name: '丛雨', id: 'b', languages: ['ZH'] }])
        const rt = runtime(dir)
        rt.config.defaultSpeaker = '乙/丛雨_ZH'
        rt.start()

        const selected = rt.resolveForSynthesis({ text: 'hi', source: 'service' })
        expect(selected.entry?.key).toBe('乙/丛雨_ZH')

        rt.config.defaultSpeaker = '不存在'
        const fallback = rt.resolveForSynthesis({ text: 'hi', source: 'service' })
        expect(fallback.instance).toBeTruthy()
        await rt.dispose()
    })

    it('显式 speaker 参数命中参数档并带上 params', async () => {
        const dir = tempDir()
        instance(dir, 'a', '甲', [{ name: '银狼', id: 'yin', languages: ['ZH'] }])
        const rt = runtime(dir)
        rt.start()

        const selected = rt.resolveForSynthesis({
            text: 'hi',
            source: 'service',
            speaker: '甲/银狼_ZH'
        })
        expect(selected.instance?.id).toBe('a')
        expect(selected.voice?.params).toMatchObject({ type: 'VITS', id: 0 })
        await rt.dispose()
    })
})
