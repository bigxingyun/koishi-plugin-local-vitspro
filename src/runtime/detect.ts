/**
 * 预设自动探测：按 `adapter.json` 的 `probe` 声明并发请求，打分选最高。
 *
 * 只用于 `vitsdebug detect` 与旧 `auto` 配置的后台识别，**永不进入请求路径**。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterHost } from '../adapters/host'

export interface ProbeAttempt {
    method: string
    url: string
    status?: number
    ok: boolean
    ms: number
    error?: string
}

export interface ProbeCandidate {
    definitionId: string
    label: string
    score: number
    matched: number
    total: number
    attempts: ProbeAttempt[]
    ok: boolean
}

interface ProbeSpec {
    requests?: Array<{
        method?: string
        path: string
        expectStatus?: number[]
        bodyContains?: string
    }>
    score?: number
}

export function listPresetsWithProbe(presetDir: string): Array<{
    definitionId: string
    label: string
    probe: ProbeSpec
}> {
    if (!existsSync(presetDir)) return []
    const out = []
    for (const name of readdirSync(presetDir).sort()) {
        const file = join(presetDir, name, 'adapter.json')
        if (!existsSync(file)) continue
        try {
            const definition = JSON.parse(readFileSync(file, 'utf8'))
            if (!definition.probe?.requests?.length) continue
            out.push({
                definitionId: definition.id ?? name,
                label: definition.label ?? name,
                probe: definition.probe as ProbeSpec
            })
        } catch {
            // 坏文件由 loader 负责报告，这里跳过
        }
    }
    return out
}

function joinUrl(base: string, path: string): string {
    if (/^https?:\/\//i.test(path)) return path
    return `${base.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`
}

function textOf(data: unknown): string {
    if (typeof data === 'string') return data
    try {
        return JSON.stringify(data) ?? ''
    } catch {
        return ''
    }
}

export async function detectPresets(
    presetDir: string,
    baseUrl: string,
    host: AdapterHost,
    timeoutMs: number
): Promise<ProbeCandidate[]> {
    const presets = listPresetsWithProbe(presetDir)
    const results = await Promise.all(
        presets.map(async (preset) => {
            const attempts: ProbeAttempt[] = []
            let matched = 0
            const requests = preset.probe.requests ?? []

            for (const request of requests) {
                const url = joinUrl(baseUrl, request.path)
                const started = host.now()
                try {
                    const response = await host.transport.request({
                        method: request.method ?? 'GET',
                        url,
                        headers: {},
                        responseType: 'json',
                        timeoutMs,
                        signal: AbortSignal.timeout(timeoutMs)
                    })
                    const expected = request.expectStatus ?? [200]
                    const statusOk =
                        expected.length === 0 || expected.includes(response.status)
                    const bodyOk =
                        !request.bodyContains ||
                        textOf(response.data).includes(request.bodyContains)
                    const ok = statusOk && bodyOk
                    if (ok) matched += 1
                    attempts.push({
                        method: request.method ?? 'GET',
                        url,
                        status: response.status,
                        ok,
                        ms: host.now() - started
                    })
                } catch (error) {
                    attempts.push({
                        method: request.method ?? 'GET',
                        url,
                        ok: false,
                        ms: host.now() - started,
                        error: (error as Error)?.message ?? String(error)
                    })
                }
            }

            const score =
                matched * 10 + (matched === requests.length ? preset.probe.score ?? 0 : 0)

            return {
                definitionId: preset.definitionId,
                label: preset.label,
                score,
                matched,
                total: requests.length,
                attempts,
                ok: requests.length > 0 && matched === requests.length
            } satisfies ProbeCandidate
        })
    )

    return results.sort((a, b) => b.score - a.score)
}
