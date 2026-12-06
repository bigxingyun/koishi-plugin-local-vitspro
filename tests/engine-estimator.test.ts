import { describe, expect, it } from 'vitest'
import { LatencyEstimator } from '../src/engine/estimator'

/** ms = 200 + 80 × chars */
const LINEAR: Array<[number, number]> = [
    [10, 1000],
    [20, 1800],
    [30, 2600],
    [40, 3400]
]

function feed(
    estimator: LatencyEstimator,
    key: string,
    samples: Array<[number, number]> = LINEAR
): void {
    for (const [chars, serverMs] of samples) {
        estimator.observe(key, { chars, serverMs })
    }
}

describe('LatencyEstimator 样本与冷启动', () => {
    it('样本不足 4 条时用冷启动值', () => {
        const estimator = new LatencyEstimator()

        expect(estimator.sampleCount('k')).toBe(0)
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(30000)

        feed(estimator, 'k', LINEAR.slice(0, 3))
        expect(estimator.sampleCount('k')).toBe(3)
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(30000)

        feed(estimator, 'k', LINEAR.slice(3))
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).not.toBe(30000)
    })

    it('支持自定义 coldStartMs / minMs / maxMs', () => {
        const estimator = new LatencyEstimator({
            coldStartMs: 12345,
            minMs: 1000,
            maxMs: 2000,
            overheadMs: 500
        })

        expect(estimator.suggestTimeoutMs('k', { chars: 10 })).toBe(12345)
    })

    it('4 条样本后做线性拟合', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k')

        // p50 = 200 + 80×60 = 5000；建议 = 800 + 2×5000
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(10800)
    })

    it('censored 样本不参与拟合，但计入 sampleCount', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k')

        const before = estimator.suggestTimeoutMs('k', { chars: 60 })
        estimator.observe('k', {
            chars: 100,
            serverMs: 600000,
            censored: true
        })

        expect(estimator.sampleCount('k')).toBe(5)
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(before)
    })

    it('只有 3 条非 censored 样本时仍是冷启动', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', LINEAR.slice(0, 3))
        estimator.observe('k', {
            chars: 100,
            serverMs: 600000,
            censored: true
        })

        expect(estimator.sampleCount('k')).toBe(4)
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(30000)
    })

    it('相同字数的样本也能拟合（退化为水平线，不产生 NaN）', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', [
            [10, 1000],
            [10, 2000],
            [10, 3000],
            [10, 4000]
        ])

        // 均值 2500 → 800 + 2×2500
        expect(estimator.suggestTimeoutMs('k', { chars: 10 })).toBe(5800)
    })
})

describe('LatencyEstimator 异常值与上下界', () => {
    it('超过中位数 3 倍的异常值按 3 倍中位数参与拟合', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', [
            [10, 1000],
            [20, 1000],
            [30, 1000],
            [100, 100000]
        ])

        // 截断后拟合 a=540, b=24 → p50(100)=2940 → 800 + 5880
        expect(estimator.suggestTimeoutMs('k', { chars: 100 })).toBe(6680)
    })

    it('建议值不低于 minMs', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', [
            [10, 100],
            [20, 100],
            [30, 100],
            [40, 100]
        ])

        expect(estimator.suggestTimeoutMs('k', { chars: 10 })).toBe(5000)
    })

    it('建议值不高于 maxMs', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', [
            [10, 100000],
            [20, 100000],
            [30, 100000],
            [40, 100000]
        ])

        expect(estimator.suggestTimeoutMs('k', { chars: 10 })).toBe(60000)
    })

    it('拟合斜率不会为负', () => {
        const estimator = new LatencyEstimator()
        // 字数越多反而越快：b < 0 按 0 处理，长文本建议值不应下降
        feed(estimator, 'k', [
            [10, 5000],
            [20, 4000],
            [30, 3000],
            [40, 2000]
        ])

        const short = estimator.suggestTimeoutMs('k', { chars: 10 })
        const long = estimator.suggestTimeoutMs('k', { chars: 100 })
        expect(short).toBeGreaterThanOrEqual(5000)
        expect(long).toBe(short)
    })
})

describe('LatencyEstimator 惩罚与隔离', () => {
    it('bumpPenalty 每次 ×1.1，封顶 1.2', () => {
        const estimator = new LatencyEstimator()

        expect(estimator.penalty('k')).toBe(1)
        estimator.bumpPenalty('k')
        expect(estimator.penalty('k')).toBeCloseTo(1.1, 10)
        estimator.bumpPenalty('k')
        expect(estimator.penalty('k')).toBeCloseTo(1.2, 10)
        for (let index = 0; index < 10; index += 1) {
            estimator.bumpPenalty('k')
        }
        expect(estimator.penalty('k')).toBeCloseTo(1.2, 10)
    })

    it('penalty 按 key 隔离', () => {
        const estimator = new LatencyEstimator()

        estimator.bumpPenalty('a')
        estimator.bumpPenalty('a')

        expect(estimator.penalty('a')).toBeCloseTo(1.2, 10)
        expect(estimator.penalty('b')).toBe(1)
    })

    it('连续 5 次非 censored observe 后 penalty 清零', () => {
        const estimator = new LatencyEstimator()
        estimator.bumpPenalty('k')
        expect(estimator.penalty('k')).toBeCloseTo(1.1, 10)

        for (let index = 0; index < 4; index += 1) {
            estimator.observe('k', { chars: 10, serverMs: 1000 })
        }
        expect(estimator.penalty('k')).toBeCloseTo(1.1, 10)

        estimator.observe('k', { chars: 10, serverMs: 1000 })
        expect(estimator.penalty('k')).toBe(1)
    })

    it('censored 样本打断连续成功计数', () => {
        const estimator = new LatencyEstimator()
        estimator.bumpPenalty('k')

        for (let index = 0; index < 4; index += 1) {
            estimator.observe('k', { chars: 10, serverMs: 1000 })
        }
        estimator.observe('k', { chars: 10, serverMs: 5000, censored: true })
        estimator.observe('k', { chars: 10, serverMs: 1000 })

        expect(estimator.penalty('k')).toBeCloseTo(1.1, 10)
    })

    it('penalty 会放大建议超时', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'k', [
            [10, 10000],
            [20, 10000],
            [30, 10000],
            [40, 10000]
        ])

        // p50 = 10000 → 800 + 2×10000
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(20800)

        estimator.bumpPenalty('k')
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(22800)

        estimator.bumpPenalty('k')
        expect(estimator.suggestTimeoutMs('k', { chars: 60 })).toBe(24800)
    })

    it('样本按 key 隔离', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'a')

        expect(estimator.sampleCount('a')).toBe(4)
        expect(estimator.sampleCount('b')).toBe(0)
        expect(estimator.suggestTimeoutMs('a', { chars: 60 })).toBe(10800)
        expect(estimator.suggestTimeoutMs('b', { chars: 60 })).toBe(30000)
    })
})

describe('LatencyEstimator 存储与重置', () => {
    it('环形缓冲最多保留 32 条样本', () => {
        const estimator = new LatencyEstimator()
        for (let index = 0; index < 40; index += 1) {
            estimator.observe('k', {
                chars: 10 + index,
                serverMs: 1000 + index
            })
        }

        expect(estimator.sampleCount('k')).toBe(32)
    })

    it('非法样本被忽略', () => {
        const estimator = new LatencyEstimator()

        estimator.observe('k', { chars: 10, serverMs: Number.NaN })
        estimator.observe('k', { chars: 10, serverMs: -1 })
        estimator.observe('k', { chars: Number.NaN, serverMs: 1000 })
        estimator.observe('k', { chars: -1, serverMs: 1000 })

        expect(estimator.sampleCount('k')).toBe(0)
    })

    it('reset(key) 只清一个 key，reset() 清全部', () => {
        const estimator = new LatencyEstimator()
        feed(estimator, 'a')
        feed(estimator, 'b', LINEAR.slice(0, 1))
        estimator.bumpPenalty('a')

        estimator.reset('a')
        expect(estimator.sampleCount('a')).toBe(0)
        expect(estimator.penalty('a')).toBe(1)
        expect(estimator.suggestTimeoutMs('a', { chars: 60 })).toBe(30000)
        expect(estimator.sampleCount('b')).toBe(1)

        estimator.reset()
        expect(estimator.sampleCount('b')).toBe(0)
        expect(estimator.suggestTimeoutMs('b', { chars: 60 })).toBe(30000)
    })
})
