/**
 * 交付前的音频组装：能合就合成一段 WAV，不能合就原样多段。
 *
 * 规则刻意保守：
 * - 非 WAV 一律不转码、不合并（MP3/OGG/... 直接多段）；
 * - WAV 只有在参数一致且不超时长上限时才合并；
 * - 结构损坏导致合并抛错时降级多段，并标记 `MERGE_FAILED`。
 */
import type { AudioAsset, AudioFormat } from '../protocol/types'
import { detectContainer, estimateDurationMs } from './sniff'
import { mergeWav, parseWavHeader } from './wav'

export interface ComposeOptions {
    gapMs?: number
    /** 合并后总时长上限（秒）；超出则不合并。默认不限制 */
    maxSeconds?: number
}

export interface ComposeResult {
    mode: 'merged' | 'multi'
    /** mode=merged 时有值 */
    bytes?: Uint8Array
    /** merged 时的格式（含 durationMs） */
    format?: AudioFormat
    /** 实际交付顺序的资产（merged 时是单元素） */
    assets: AudioAsset[]
    /** 参与合并的段数 */
    mergedFrom: number
    /** mode=multi 且原本尝试合并失败时的原因 */
    mergeFailure?: 'MERGE_FAILED'
}

function resolveMaxMs(maxSeconds: number | undefined): number {
    return typeof maxSeconds === 'number' && Number.isFinite(maxSeconds)
        ? maxSeconds * 1000
        : Number.POSITIVE_INFINITY
}

function resolveGapMs(gapMs: number | undefined): number {
    return typeof gapMs === 'number' && Number.isFinite(gapMs) && gapMs > 0
        ? gapMs
        : 0
}

function multiResult(assets: AudioAsset[]): ComposeResult {
    return { mode: 'multi', assets: assets.slice(), mergedFrom: 0 }
}

/**
 * 把适配器产出的音频资产整理成最终交付形态。
 *
 * 空输入返回空 multi；任何一段 0 字节都抛 `Error('EMPTY_AUDIO')`
 * （由上层转换成 VoiceError）。
 */
export function composeAudio(
    assets: AudioAsset[],
    options: ComposeOptions = {}
): ComposeResult {
    const list = assets ?? []
    if (list.length === 0) {
        return { mode: 'multi', assets: [], mergedFrom: 0 }
    }

    for (const asset of list) {
        if (!asset.bytes || asset.bytes.length === 0) {
            throw new Error('EMPTY_AUDIO')
        }
    }

    const maxMs = resolveMaxMs(options.maxSeconds)
    const gapMs = resolveGapMs(options.gapMs)

    if (list.length === 1) {
        const asset = list[0]
        const durationMs = estimateDurationMs(asset.bytes, asset.format)

        if (durationMs !== undefined && durationMs > maxMs) {
            return multiResult(list)
        }

        const format: AudioFormat =
            durationMs === undefined
                ? { ...asset.format }
                : { ...asset.format, durationMs }
        const merged: AudioAsset = { ...asset, format }
        return {
            mode: 'merged',
            bytes: asset.bytes,
            format,
            assets: [merged],
            mergedFrom: 1
        }
    }

    // 多段：只有实际字节都是 WAV 才尝试合并（声明不可信）
    if (list.some((asset) => detectContainer(asset.bytes) !== 'wav')) {
        return multiResult(list)
    }

    const headers = list.map((asset) => parseWavHeader(asset.bytes))
    const parseable = headers.every((header) => header != null && header.valid)

    if (parseable) {
        const first = headers[0]!
        const sameFormat = headers.every(
            (header) =>
                header!.sampleRate === first.sampleRate &&
                header!.channels === first.channels &&
                header!.bitsPerSample === first.bitsPerSample
        )
        // 参数不一致是预期内的“不合并”，不算失败
        if (!sameFormat) return multiResult(list)

        const align = Math.max(
            1,
            Math.round((first.channels * first.bitsPerSample) / 8)
        )
        const gapLength =
            Math.round((gapMs * first.sampleRate) / 1000) * align
        const totalDataLength =
            headers.reduce((sum, header) => sum + header!.dataLength, 0) +
            gapLength * Math.max(0, list.length - 1)
        const bytesPerSecond =
            first.sampleRate * first.channels * (first.bitsPerSample / 8)
        const expectedMs =
            bytesPerSecond > 0
                ? Math.round((totalDataLength / bytesPerSecond) * 1000)
                : undefined

        if (expectedMs !== undefined && expectedMs > maxMs) {
            return multiResult(list)
        }
    }

    let bytes: Uint8Array
    try {
        bytes = mergeWav(
            list.map((asset) => asset.bytes),
            { gapMs }
        )
    } catch {
        return {
            mode: 'multi',
            assets: list.slice(),
            mergedFrom: 0,
            mergeFailure: 'MERGE_FAILED'
        }
    }

    const mergedHeader = parseWavHeader(bytes)
    const first = headers[0]!
    const format: AudioFormat = {
        container: 'wav',
        sampleRate: first.sampleRate,
        channels: first.channels,
        durationMs: mergedHeader?.durationMs
    }

    return {
        mode: 'merged',
        bytes,
        format,
        assets: [{ bytes, format }],
        mergedFrom: list.length
    }
}
