/**
 * 单段音频的时长上限判定。
 *
 * 时长已知优先用已知值；未知时按字节估算；仍未知则放行（deliver），
 * 由平台做最终裁决。
 */
import type { AudioAsset } from '../protocol/types'
import { estimateDurationMs } from './sniff'

export interface AudioLimitOptions {
    maxSeconds: number
    oversize: 'text' | 'multi'
}

export interface LimitDecision {
    action: 'deliver' | 'multi' | 'text'
    durationMs?: number
    reason?: 'TOO_LONG_AUDIO'
}

function resolveDurationMs(asset: AudioAsset): number | undefined {
    const known = asset?.format?.durationMs
    if (
        typeof known === 'number' &&
        Number.isFinite(known) &&
        known >= 0
    ) {
        return known
    }
    return estimateDurationMs(asset.bytes, asset.format)
}

export function checkAudioLimits(
    asset: AudioAsset,
    options: AudioLimitOptions
): LimitDecision {
    const durationMs = resolveDurationMs(asset)
    if (durationMs === undefined) return { action: 'deliver' }

    const maxMs = options.maxSeconds * 1000
    if (Number.isFinite(maxMs) && durationMs > maxMs) {
        return {
            action: options.oversize === 'multi' ? 'multi' : 'text',
            durationMs,
            reason: 'TOO_LONG_AUDIO'
        }
    }

    return { action: 'deliver', durationMs }
}

/**
 * 多段总时长。
 *
 * 任一段时长未知就返回 `undefined`——总和不可信时不做乐观猜测。
 * 空数组的总时长是 0。
 */
export function totalDurationMs(assets: AudioAsset[]): number | undefined {
    if (!assets || assets.length === 0) return 0

    let total = 0
    for (const asset of assets) {
        const durationMs = resolveDurationMs(asset)
        if (durationMs === undefined) return undefined
        total += durationMs
    }
    return total
}
