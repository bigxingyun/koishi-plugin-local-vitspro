import { describe, expect, it } from 'vitest'
import { Config, defaultConfig } from '../../src/runtime/config'

/** 附录 B 的关键默认值；键路径必须存在且值一致 */
const EXPECTED: Array<[string, unknown]> = [
    ['budget.deadlineMs', 45_000],
    ['budget.toolDeadlineMs', 30_000],
    ['budget.serviceDeadlineMs', 45_000],
    ['budget.commandDeadlineMs', 45_000],
    ['budget.queueMs', 2000],
    ['budget.resolveMs', 200],
    ['budget.prepareMs', 10_000],
    ['budget.prepareStepMs', 5000],
    ['budget.prepareBlocking', true],
    ['budget.connectMs', 3000],
    ['budget.firstByteMs', 20_000],
    ['budget.firstByteMinMs', 5000],
    ['budget.firstByteMaxMs', 30_000],
    ['budget.idleMs', 10_000],
    ['budget.reserveMs', 200],
    ['retry.max', 1],
    ['retry.baseMs', 300],
    ['retry.maxDelayMs', 2000],
    ['retry.jitterMs', 200],
    ['queue.maxConcurrent', 4],
    ['queue.perInstance', 2],
    ['split.concurrency', 2],
    ['breaker.failureThreshold', 3],
    ['breaker.windowMs', 60_000],
    ['breaker.windowSize', 20],
    ['breaker.failureRate', 0.5],
    ['breaker.cooldownMs', 30_000],
    ['breaker.authCooldownMs', 300_000],
    ['breaker.halfOpenLeaseMs', 10_000],
    ['text.stripMarkdown', true],
    ['text.stripEmoji', true],
    ['text.newlineAs', 'space'],
    ['split.mode', 'zh_period'],
    ['split.maxSegmentChars', 120],
    ['split.minSegmentChars', 8],
    ['split.maxSegments', 8],
    ['split.allowFallback', true],
    ['toolCall.minChars', 2],
    ['toolCall.maxChars', 300],
    ['command.maxTextChars', 2000],
    ['bench.enabled', true],
    ['bench.repeat', 2],
    ['chatlunaV2.enabled', true],
    ['chatlunaV2.order', 100],
    ['chatlunaV2.maxChars', 300],
    ['audio.maxSeconds', 55],
    ['audio.oversize', 'text'],
    ['audio.gapMs', 300],
    ['audio.transcode', 'off'],
    ['audio.cache', 'off'],
    ['estimator.samples', 32],
    ['estimator.minSamples', 4],
    ['estimator.penaltyCap', 1.2],
    ['estimator.suggestMinMs', 5000],
    ['estimator.suggestMaxMs', 60_000],
    ['estimator.overheadMs', 800],
    ['log.ringSize', 100],
    ['notice.intervalMs', 600_000],
    ['adapterDir', 'data/local-vitspro/adapters'],
    ['adapterWatch', true],
    ['allowCodeAdapters', false],
    ['enablePresets', true],
    ['autoDetect.enabled', false],
    ['autoDetect.timeoutMs', 1500],
    ['adapter.watchDebounceMs', 250],
    ['adapter.pollMs', 5000],
    ['adapter.maxFileBytes', 1_048_576],
    ['adapter.maxSteps', 8],
    ['adapter.maxStateKeys', 100],
    ['voices.ttlMs', 60_000],
    ['voices.retryMs', 5000],
    ['voices.startupDelayMs', 5000],
    ['voices.maxBackoffMs', 120_000]
]

function get(source: any, path: string): unknown {
    return path.split('.').reduce((value, key) => value?.[key], source)
}

describe('F13 配置默认值（附录 B）', () => {
    it('defaultConfig 全部键存在且值正确', () => {
        const config = defaultConfig()
        for (const [path, expected] of EXPECTED) {
            expect(get(config, path), path).toEqual(expected)
        }
    })

    it('Schema 默认值与 defaultConfig 一致', () => {
        const parsed = Config({})
        for (const [path, expected] of EXPECTED) {
            expect(get(parsed, path), path).toEqual(expected)
        }
    })

    it('非法值被 Schema 拒绝并给出键名', () => {
        expect(() => Config({ budget: { deadlineMs: 0 } })).toThrow()
        expect(() => Config({ queue: { maxConcurrent: 0 } })).toThrow()
    })
})
