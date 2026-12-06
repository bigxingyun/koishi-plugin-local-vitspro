import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateBackends } from '../../src/runtime/migrate'
import { writeMigratedInstances } from '../../src/runtime/migrate-write'
import { loadInstances } from '../../src/adapters/loader'
import { silentLogger } from '../../src/adapters/host'
import { createStubTransport } from '../../src/adapters/host'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-migrate-'))
    dirs.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const backends = [
    {
        type: 'vits-simple-api',
        label: '主后端',
        url: 'http://127.0.0.1:23456',
        apiKey: 'k',
        username: 'u',
        password: 'p',
        speakers: [
            { name: '测试', id: 0, type: 'VITS', languages: ['ZH'] },
            { name: '花火', id: 1, type: 'GPT-SOVITS', languages: ['ZH', 'JA'], prompt_text: '参考' }
        ]
    },
    {
        type: 'GPT-SoVITS2',
        label: '银狼',
        url: 'http://127.0.0.1:9880',
        config: { text_split_method: 'cut5', batch_size: 1 },
        speakers: [
            {
                name: '丛雨',
                gpt_weights: 'g.ckpt',
                sovits_weights: 's.pth',
                ref_audio_path: 'refs/a.wav',
                prompt_text: 'ほれ',
                prompt_lang: 'JP',
                languages: ['JA']
            }
        ]
    },
    {
        type: 'gsv-api',
        label: '工作台',
        url: 'http://127.0.0.1:9880',
        apiKey: 'gk',
        authMode: 'both',
        speakers: [{ name: '银狼', id: 'spk-1', emotion: '开心' }]
    },
    {
        type: 'fish-audio',
        label: 'fish',
        apiKey: 'fk',
        speakers: [{ name: '丁真', reference_id: 'ref-1', format: 'mp3' }]
    },
    {
        type: 'qq-voice',
        label: 'QQ',
        speakers: [{ name: '派蒙', characterId: 'char-1' }]
    }
]

describe('旧 backends 迁移', () => {
    it('5 个后端全部生成实例，讲者数量与字段不丢', () => {
        const { instances, warnings } = migrateBackends(backends)
        expect(warnings).toEqual([])
        expect(instances.map((item) => item.definitionId)).toEqual([
            'vits-simple-api',
            'gpt-sovits-v2',
            'gsv-api',
            'fish-audio',
            'qq-voice'
        ])

        const vits = instances[0]
        expect(vits.config).toMatchObject({
            baseUrl: 'http://127.0.0.1:23456',
            apiKey: 'k',
            username: 'u',
            password: 'p'
        })
        expect(vits.voices).toHaveLength(2)
        expect(vits.voices[0].params).toMatchObject({ type: 'VITS', id: 0 })
        expect(vits.voices[1].params).toMatchObject({
            type: 'GPT-SOVITS',
            id: 1,
            prompt_text: '参考'
        })

        const gpt = instances[1]
        expect(gpt.config.baseUrl).toBe('http://127.0.0.1:9880')
        expect(gpt.voices[0].params).toMatchObject({
            gpt_weights: 'g.ckpt',
            sovits_weights: 's.pth',
            ref_audio_path: 'refs/a.wav',
            prompt_text: 'ほれ',
            prompt_lang: 'JP',
            text_split_method: 'cut5',
            batch_size: 1
        })

        expect(instances[2].voices[0].params).toMatchObject({
            id: 'spk-1',
            emotion: '开心'
        })
        expect(instances[3].voices[0].params).toMatchObject({
            reference_id: 'ref-1',
            format: 'mp3'
        })
        expect(instances[4].voices[0].params).toMatchObject({
            characterId: 'char-1'
        })
    })

    it('缺少 type 时按字段推断；显式禁用跳过；坏条目给 warning', () => {
        const { instances, warnings } = migrateBackends([
            {
                label: '推断',
                url: 'http://127.0.0.1:1',
                speakers: []
            },
            { type: 'vits-simple-api', label: '禁', enabled: false, url: 'x' },
            { label: '坏', speakers: [] },
            'not-an-object'
        ])

        expect(instances).toHaveLength(1)
        expect(instances[0].definitionId).toBe('vits-simple-api')
        expect(warnings.length).toBeGreaterThanOrEqual(3)
    })

    it('v1 拆成 gpt-sovits-v1，autoPullSpeaker=false 记为 manual', () => {
        const { instances } = migrateBackends([
            {
                type: 'GPT-SoVITS2',
                apiVersion: 'v1',
                url: 'http://x',
                autoPullSpeaker: false,
                speakers: [{ name: 'a', ref_audio_path: 'r' }]
            }
        ])
        expect(instances[0].definitionId).toBe('gpt-sovits-v1')
        expect(instances[0].autoPull).toBe(false)
    })

    it('--write 产出的 config.yml 能被 loader 重新加载', () => {
        const dir = tempDir()
        const { instances } = migrateBackends(backends)
        const written = writeMigratedInstances(dir, instances)
        expect(written.files).toHaveLength(5)

        for (const file of written.files) {
            expect(readFileSync(file, 'utf8')).toContain('adapter:')
        }

        const { transport } = createStubTransport(() => ({
            status: 200,
            headers: {},
            data: {}
        }))
        const loaded = loadInstances({
            presetDir: join(root, 'presets'),
            adapterDir: dir,
            host: {
                transport,
                logger: silentLogger,
                version: 'test',
                now: Date.now
            }
        })

        expect(loaded.records.filter((item) => item.status === 'active')).toHaveLength(5)
        const totalVoices = loaded.records.reduce(
            (sum, item) => sum + item.voices.length,
            0
        )
        expect(totalVoices).toBe(6)
        const qq = loaded.records.find((item) => item.definitionId === 'qq-voice')
        expect(qq?.status).toBe('active')
    })
})
