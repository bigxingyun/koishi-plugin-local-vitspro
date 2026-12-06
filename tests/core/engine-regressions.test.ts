import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceRuntime } from '../../src/runtime/engine'
import { defaultConfig } from '../../src/runtime/config'
import { VoiceEngine } from '../../src/engine/orchestrator'
import { CircuitBreaker } from '../../src/engine/breaker'
import { createDeadline, disposeDeadline } from '../../src/protocol/deadline'
import { VoiceError, type VoiceAdapter, type VoiceRequest } from '../../src/protocol/types'
import { createStubTransport, silentLogger } from '../../src/adapters/host'
import { buildSilenceWav } from '../../src/audio/wav'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dirs: string[] = []
const deadlines: Array<ReturnType<typeof createDeadline>> = []
let counter = 0

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'vits-regress-'))
    dirs.push(dir)
    return dir
}

function request(text = '你好'): VoiceRequest {
    const deadline = createDeadline(5000)
    deadlines.push(deadline)
    counter += 1
    return {
        protocol: 'svp/1',
        id: `reg-${counter}`,
        text,
        deadline,
        context: { source: 'service' }
    }
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    for (const deadline of deadlines.splice(0)) disposeDeadline(deadline)
})

describe('回归：reload 与熔断记账', () => {
    it('reload 不会 dispose 仍在使用的 legacy 适配器', async () => {
        const dir = tempDir()
        mkdirSync(join(dir, 'local'), { recursive: true })
        writeFileSync(
            join(dir, 'local', 'config.yml'),
            'adapter: vits-simple-api\nlabel: 本地\nconfig:\n  baseUrl: http://127.0.0.1:23456\nvoices:\n  - name: 甲\n    params:\n      type: VITS\n      id: 0\n',
            'utf8'
        )

        const config = defaultConfig()
        config.adapterDir = dir
        config.adapterWatch = false
        config.backends = [
            {
                type: 'vits-simple-api',
                label: '旧',
                url: 'http://127.0.0.1:23456',
                autoPullSpeaker: false,
                speakers: [{ name: '乙', id: 0, languages: ['ZH'] }]
            }
        ]

        const { transport } = createStubTransport(() => ({
            status: 200,
            headers: {},
            data: new Uint8Array(buildSilenceWav(50))
        }))
        const runtime = new VoiceRuntime(
            { baseDir: dir, http: {}, logger: () => silentLogger } as any,
            config,
            { adapterDir: dir, presetDir: join(root, 'presets'), transport, logger: silentLogger }
        )
        runtime.start()

        const legacy = runtime
            .instances()
            .find((item) => item.source === 'legacy')!
        expect(legacy).toBeTruthy()
        let disposed = 0
        legacy.adapter!.dispose = async () => {
            disposed += 1
        }

        runtime.reload('test-1')
        runtime.reload('test-2')
        expect(disposed).toBe(0)

        const result = await runtime.synthesize({
            text: '你好。',
            speaker: '旧/乙_ZH',
            source: 'service'
        })
        expect(result.outcome.kind).toBe('audio')
        await runtime.dispose()
    })

    it('config.retry.max=0 时不重试，直接降级', async () => {
        let calls = 0
        const adapter: VoiceAdapter = {
            id: 'mock',
            definitionId: 'mock',
            label: 'mock',
            capabilities: {
                synthesize: true,
                listVoices: false,
                formats: ['wav']
            },
            async synthesize() {
                calls += 1
                throw new VoiceError('connect', { errorClass: 'CONNECT' })
            }
        }

        const engine = new VoiceEngine({
            logger: {
                debug: () => undefined,
                info: () => undefined,
                warn: () => undefined,
                error: () => undefined
            },
            resolve: () => ({ key: 'mock', adapter }),
            retry: { attempts: 1 }
        })

        const outcome = await engine.synthesize(request())
        expect(outcome.kind).toBe('text')
        if (outcome.kind === 'text') expect(outcome.reason).toBe('CONNECT')
        expect(calls).toBe(1)
    })

    it('AUTH 之类的文本降级会计入熔断，连续失败后开闸', async () => {
        const breaker = new CircuitBreaker({
            failureThreshold: 2,
            windowMs: 60_000,
            windowSize: 20,
            failureRate: 0.5
        })
        const adapter: VoiceAdapter = {
            id: 'mock',
            definitionId: 'mock',
            label: 'mock',
            capabilities: {
                synthesize: true,
                listVoices: false,
                formats: ['wav']
            },
            async synthesize() {
                throw new VoiceError('401', { errorClass: 'AUTH' })
            }
        }

        const engine = new VoiceEngine({
            logger: {
                debug: () => undefined,
                info: () => undefined,
                warn: () => undefined,
                error: () => undefined
            },
            breaker,
            resolve: () => ({ key: 'mock', adapter })
        })

        const first = await engine.synthesize(request())
        expect(first.kind).toBe('text')
        if (first.kind === 'text') expect(first.reason).toBe('AUTH')

        const state = breaker.check('instance:mock')
        expect(state.allowed).toBe(false)
        expect(state.state).toBe('open')

        const second = await engine.synthesize(request())
        expect(second.kind).toBe('text')
        if (second.kind === 'text') {
            expect(second.reason).toBe('CIRCUIT_OPEN')
        }
    })
})
