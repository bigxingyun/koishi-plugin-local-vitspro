/**
 * `vitsdebug migrate --write`：把旧 backends 落成 `adapterDir/<id>/config.yml`。
 *
 * 产出的是**实例**文件；密钥会写入同一文件，因此提示用户收紧权限。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import type { MigratedInstance } from './migrate'

export interface WriteResult {
    files: string[]
    warnings: string[]
}

export function writeMigratedInstances(
    adapterDir: string,
    instances: MigratedInstance[]
): WriteResult {
    const files: string[] = []
    const warnings: string[] = []

    for (const instance of instances) {
        const dir = join(adapterDir, instance.id)
        try {
            mkdirSync(dir, { recursive: true })
            const file = join(dir, 'config.yml')
            const payload = {
                adapter: instance.definitionId,
                label: instance.label,
                enabled: instance.enabled,
                config: instance.config,
                voices: instance.voices.map((voice) => ({
                    name: voice.name,
                    id: voice.id,
                    languages: voice.languages,
                    params: voice.params
                }))
            }
            writeFileSync(
                file,
                `# 由 vitsdebug migrate 生成（0.1.15 → SVP/1）\n` +
                    yaml.dump(payload, { lineWidth: 120, noRefs: true }),
                { encoding: 'utf8', mode: 0o600 }
            )
            files.push(file)
        } catch (error) {
            warnings.push(`${instance.id}: ${(error as Error).message}`)
        }
    }

    if (files.length > 0 && process.platform !== 'win32') {
        warnings.push('文件已按 0600 写入；如包含密钥，请确认目录权限')
    }

    return { files, warnings }
}
