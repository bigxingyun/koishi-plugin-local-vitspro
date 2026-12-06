/**
 * 适配器加载器：扫描 `adapterDir/<instance>/`，读 `adapter.json|adapter.js` + `config.yml`，
 * 找到定义（本地优先，其次 presets），编译成 `VoiceAdapter`。
 *
 * 内置 `presets/<id>/adapter.js` 受信；用户目录的 `.js` 只有 `allowCodeAdapters` 才加载。
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import yaml from 'js-yaml'
import { DefinitionError, assertDefinition, type AdapterDefinition } from '../mapping/definition'
import { compileAdapter } from './compiler'
import { loadCodeAdapter } from './code-adapter'
import type { AdapterHost } from './host'
import type { InstanceRecord } from './registry'
import type { TimeoutDefaults } from './types'
import type { JsonObject } from '../protocol/types'
import { normalizeVoices } from '../mapping/voices'
import { VoiceError } from '../protocol/types'

const MAX_FILE_BYTES = 1024 * 1024

export interface LoaderOptions {
    /** 内置预设目录（随包） */
    presetDir: string
    /** 用户实例目录 */
    adapterDir: string
    host: AdapterHost
    /** 是否启用内置预设（关掉后只认本地定义） */
    presets?: boolean
    /** 是否允许加载用户目录的 .js 代码适配器，默认 false */
    allowCodeAdapters?: boolean
    defaults?: Partial<TimeoutDefaults>
    /** 读取环境变量（测试可注入） */
    env?: Record<string, string | undefined>
}

export interface LoadResult {
    records: InstanceRecord[]
    warnings: string[]
}

interface InstanceConfigFile {
    adapter?: string
    label?: string
    enabled?: boolean
    config?: Record<string, unknown>
    voices?: unknown
    timeouts?: {
        prepareMs?: number
        stepMs?: number
        firstByteMs?: number
    }
}

/** `${VAR}` / `${VAR:-default}` 替换 */
export function substituteEnv(
    input: string,
    env: Record<string, string | undefined>
): string {
    return input.replace(
        /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
        (_, name: string, fallback: string | undefined) => {
            const value = env[name]
            if (value !== undefined) return value
            return fallback ?? ''
        }
    )
}

function substituteDeep(
    value: unknown,
    env: Record<string, string | undefined>
): unknown {
    if (typeof value === 'string') return substituteEnv(value, env)
    if (Array.isArray(value)) {
        return value.map((item) => substituteDeep(item, env))
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value)) {
            out[key] = substituteDeep(item, env)
        }
        return out
    }
    return value
}

function readJsonFile(file: string): unknown {
    const info = statSync(file)
    if (info.size > MAX_FILE_BYTES) {
        throw new DefinitionError(`文件超过 1MB：${file}`)
    }
    return JSON.parse(readFileSync(file, 'utf8'))
}

function readYamlFile(file: string): unknown {
    const info = statSync(file)
    if (info.size > MAX_FILE_BYTES) {
        throw new DefinitionError(`文件超过 1MB：${file}`)
    }
    return yaml.load(readFileSync(file, 'utf8'))
}

function assertInside(baseDir: string, target: string): void {
    const base = resolve(baseDir)
    const realBase = existsSync(base) ? realpathSync(base) : base
    const realTarget = existsSync(target) ? realpathSync(target) : resolve(target)
    if (
        realTarget !== realBase &&
        !realTarget.startsWith(realBase.endsWith(sep) ? realBase : realBase + sep)
    ) {
        throw new DefinitionError(`路径越界：${target}`)
    }
}

function findConfigFile(dir: string): string | undefined {
    for (const name of ['config.yml', 'config.yaml']) {
        const file = join(dir, name)
        if (existsSync(file)) return file
    }
    return undefined
}

function asObject(value: unknown): JsonObject {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return value as JsonObject
}

/**
 * 加载所有实例。同步实现（启动时一次），热加载在外层去抖后重新调用即可。
 */
export function loadInstances(options: LoaderOptions): LoadResult {
    const env = options.env ?? process.env
    const warnings: string[] = []
    const records: InstanceRecord[] = []
    const adapterDir = resolve(options.adapterDir)
    const presetDir = resolve(options.presetDir)
    const presetsEnabled = options.presets !== false

    if (!existsSync(adapterDir)) {
        return { records, warnings }
    }

    let entries: string[]
    try {
        entries = readdirSync(adapterDir)
    } catch (error) {
        warnings.push(`无法读取适配器目录：${(error as Error).message}`)
        return { records, warnings }
    }

    for (const name of entries.sort()) {
        if (name.startsWith('.')) continue
        const dir = join(adapterDir, name)
        let isDirectory = false
        try {
            isDirectory = statSync(dir).isDirectory()
        } catch {
            continue
        }
        if (!isDirectory) continue

        const base: InstanceRecord = {
            id: name,
            definitionId: '',
            label: name,
            source: 'local',
            status: 'invalid',
            enabled: true,
            voices: []
        }

        try {
            assertInside(adapterDir, dir)
            const configFile = findConfigFile(dir)
            if (!configFile) {
                records.push({
                    ...base,
                    error: '缺少 config.yml（不会启用该目录）'
                })
                continue
            }

            assertInside(adapterDir, configFile)
            const rawConfig = substituteDeep(
                readYamlFile(configFile),
                env
            ) as InstanceConfigFile
            if (!rawConfig || typeof rawConfig !== 'object') {
                throw new DefinitionError('config.yml 不是对象')
            }
            const label = String(rawConfig.label ?? name)

            if (rawConfig.enabled === false) {
                records.push({
                    ...base,
                    status: 'disabled',
                    enabled: false,
                    configFile,
                    label
                })
                continue
            }

            const config = asObject(rawConfig.config)
            const localJson = join(dir, 'adapter.json')
            const localCode = join(dir, 'adapter.js')
            const voicesInput = Array.isArray(rawConfig.voices)
                ? (rawConfig.voices as never)
                : undefined

            let adapter
            let definitionId = ''
            let file: string | undefined
            let definitionSource: 'local' | 'preset' = 'local'

            if (existsSync(localJson)) {
                assertInside(adapterDir, localJson)
                const definition = assertDefinition(
                    substituteDeep(readJsonFile(localJson), env)
                )
                definitionId = definition.id
                if (rawConfig.adapter && rawConfig.adapter !== definitionId) {
                    throw new DefinitionError(
                        `config.yml 的 adapter(${rawConfig.adapter}) 与本地 adapter.json 的 id(${definitionId}) 不一致`
                    )
                }
                adapter = compileAdapter({
                    definition,
                    instanceId: name,
                    label,
                    config,
                    voices: voicesInput,
                    timeouts: rawConfig.timeouts,
                    defaults: options.defaults,
                    host: options.host
                })
                file = localJson
            } else if (existsSync(localCode)) {
                if (!options.allowCodeAdapters) {
                    records.push({
                        ...base,
                        status: 'skipped',
                        enabled: false,
                        configFile,
                        label,
                        error:
                            '用户目录的代码适配器默认关闭；在插件配置里开启 allowCodeAdapters'
                    })
                    continue
                }
                const code = loadCodeAdapter(
                    localCode,
                    name,
                    label,
                    config,
                    options.host
                )
                if (rawConfig.adapter && rawConfig.adapter !== code.definitionId) {
                    throw new DefinitionError(
                        `config.yml 的 adapter(${rawConfig.adapter}) 与 adapter.js 的 id(${code.definitionId}) 不一致`
                    )
                }
                adapter = code.adapter
                definitionId = code.definitionId
                file = localCode
            } else {
                if (!rawConfig.adapter) {
                    throw new DefinitionError(
                        '缺少 adapter 字段，且本地没有 adapter.json / adapter.js'
                    )
                }
                definitionId = rawConfig.adapter
                definitionSource = 'preset'
                if (!presetsEnabled) {
                    throw new DefinitionError('内置预设已关闭（enablePresets=false）')
                }

                const presetJson = join(presetDir, definitionId, 'adapter.json')
                const presetCode = join(presetDir, definitionId, 'adapter.js')

                if (existsSync(presetJson)) {
                    assertInside(presetDir, presetJson)
                    const definition = assertDefinition(
                        substituteDeep(readJsonFile(presetJson), env)
                    )
                    adapter = compileAdapter({
                        definition,
                        instanceId: name,
                        label,
                        config,
                        voices: voicesInput,
                        timeouts: rawConfig.timeouts,
                        defaults: options.defaults,
                        host: options.host
                    })
                    file = presetJson
                } else if (existsSync(presetCode)) {
                    assertInside(presetDir, presetCode)
                    const code = loadCodeAdapter(
                        presetCode,
                        name,
                        label,
                        config,
                        options.host
                    )
                    adapter = code.adapter
                    file = presetCode
                } else {
                    throw new DefinitionError(
                        `找不到定义：本地定义与预设 ${definitionId} 都不存在`
                    )
                }
            }

            records.push({
                ...base,
                definitionId,
                label,
                definitionSource,
                status: 'active',
                file,
                configFile,
                adapter,
                capabilities: adapter.capabilities,
                voices: normalizeVoices(voicesInput)
            })
        } catch (error) {
            const message =
                error instanceof VoiceError || error instanceof DefinitionError
                    ? error.message
                    : `加载失败：${(error as Error).message}`
            records.push({
                ...base,
                error: message
            })
            warnings.push(`${name}: ${message}`)
        }
    }

    return { records, warnings }
}
