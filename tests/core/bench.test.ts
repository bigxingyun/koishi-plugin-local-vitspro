import { describe, expect, it } from 'vitest'
import { compileTemplate } from '../../src/mapping/template'
import { parseExpression } from '../../src/mapping/expression'
import { buildRequest } from '../../src/mapping/request'
import type { AdapterDefinition } from '../../src/mapping/definition'

function p95(samples: number[]): number {
    const sorted = [...samples].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length * 0.95)]
}

describe('性能基准（N05）', () => {
    it('模板渲染 P95 < 1ms（10k 次）', () => {
        const template = compileTemplate(
            "{{ (params.type == 'GPT-SOVITS') | if('gpt', 'vits') }}-{{ language | lower | default('zh') }}-{{ params.model | default('unknown') }}"
        )
        const context = {
            params: { type: 'VITS', model: '银狼' },
            language: 'ZH'
        }

        const samples: number[] = []
        for (let index = 0; index < 10_000; index += 1) {
            const started = performance.now()
            template.render(context as any)
            samples.push(performance.now() - started)
        }

        expect(p95(samples)).toBeLessThan(1)
    })

    it('表达式解析平均 < 0.1ms（10k 次）', () => {
        const source =
            "{{ params.type | map({ 'VITS': 'vits' }) | default('x') }}"
        const started = performance.now()
        for (let index = 0; index < 10_000; index += 1) {
            compileTemplate(source)
        }
        const average = (performance.now() - started) / 10_000
        expect(average).toBeLessThan(0.1)
    })

    it('请求构造 10k 次平均 < 1ms', () => {
        const spec = {
            method: 'POST',
            path: '/tts',
            headers: { 'Content-Type': 'application/json' },
            body: {
                text: '{{ text }}',
                lang: '{{ language | lower | default(\'zh\') }}',
                ref: '{{ params.ref }}'
            }
        } as any
        const connection = {
            baseUrl: 'http://127.0.0.1:9880',
            headers: { Authorization: '{{ config.token }}' }
        }
        const context = {
            text: '你好',
            language: 'ZH',
            params: { ref: 'refs/a.wav' },
            config: { token: 't' }
        }

        const started = performance.now()
        for (let index = 0; index < 10_000; index += 1) {
            buildRequest(spec, context as any, connection as any)
        }
        const average = (performance.now() - started) / 10_000
        expect(average).toBeLessThan(1)
    })
})
