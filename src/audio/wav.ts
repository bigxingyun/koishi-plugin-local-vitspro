/**
 * WAV（RIFF/WAVE）编解码：只做 PCM 结构解析、静音生成与同参合并。
 *
 * 本文件不 import 任何协议/编排/适配器实现，也不 import koishi；
 * 输出一律是 `Uint8Array`，由上层决定如何交付。
 */
import type { AudioFormat } from '../protocol/types'

export interface WavHeader {
    valid: boolean
    sampleRate: number
    channels: number
    bitsPerSample: number
    dataOffset: number
    dataLength: number
    durationMs: number
}

const PCM = 1

function ascii(bytes: Uint8Array, offset: number, length: number): string {
    let text = ''
    for (let index = 0; index < length && offset + index < bytes.length; index++) {
        text += String.fromCharCode(bytes[offset + index])
    }
    return text
}

function readU16(bytes: Uint8Array, offset: number): number {
    return bytes[offset] | (bytes[offset + 1] << 8)
}

function readU32(bytes: Uint8Array, offset: number): number {
    return (
        (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>>
        0
    )
}

function writeU16(out: Uint8Array, offset: number, value: number): void {
    out[offset] = value & 0xff
    out[offset + 1] = (value >>> 8) & 0xff
}

function writeU32(out: Uint8Array, offset: number, value: number): void {
    out[offset] = value & 0xff
    out[offset + 1] = (value >>> 8) & 0xff
    out[offset + 2] = (value >>> 16) & 0xff
    out[offset + 3] = (value >>> 24) & 0xff
}

function writeAscii(out: Uint8Array, offset: number, text: string): void {
    for (let index = 0; index < text.length; index++) {
        out[offset + index] = text.charCodeAt(index) & 0xff
    }
}

/** 采样帧字节数（如 16bit 单声道 = 2） */
function frameBytes(channels: number, bitsPerSample: number): number {
    const value = (channels * bitsPerSample) / 8
    return value > 0 ? value : 0
}

/** 对齐到完整采样帧的字节数，用于插入静音 */
function blockAlign(channels: number, bitsPerSample: number): number {
    return Math.max(1, Math.round(frameBytes(channels, bitsPerSample)))
}

function durationFromData(
    sampleRate: number,
    channels: number,
    bitsPerSample: number,
    dataLength: number
): number {
    const bytesPerSecond =
        sampleRate * frameBytes(channels, bitsPerSample)
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return 0
    return Math.round((dataLength / bytesPerSecond) * 1000)
}

function writeWavHeader(
    out: Uint8Array,
    sampleRate: number,
    channels: number,
    bitsPerSample: number,
    dataLength: number
): void {
    const align = blockAlign(channels, bitsPerSample)
    writeAscii(out, 0, 'RIFF')
    writeU32(out, 4, 36 + dataLength)
    writeAscii(out, 8, 'WAVE')
    writeAscii(out, 12, 'fmt ')
    writeU32(out, 16, 16)
    writeU16(out, 20, PCM)
    writeU16(out, 22, channels)
    writeU32(out, 24, sampleRate)
    writeU32(out, 28, sampleRate * align)
    writeU16(out, 32, align)
    writeU16(out, 34, bitsPerSample)
    writeAscii(out, 36, 'data')
    writeU32(out, 40, dataLength)
}

function createWav(
    sampleRate: number,
    channels: number,
    bitsPerSample: number,
    data: Uint8Array
): Uint8Array {
    const out = new Uint8Array(44 + data.length)
    writeWavHeader(out, sampleRate, channels, bitsPerSample, data.length)
    out.set(data, 44)
    return out
}

function positiveInteger(value: number | undefined, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return fallback
    }
    return Math.round(value)
}

/**
 * 按真正 chunk 链解析 WAV 头（不假设 data 固定在 44 字节）。
 *
 * - 不是 `RIFF....WAVE` 返回 `null`；
 * - 结构损坏（缺 fmt/data、fmt 字段非法、data 被截断）返回 `valid: false`，
 *   但仍尽量给出可读的字段，便于上层告警与降级；
 * - `dataLength` 使用 `min(chunkSize, 剩余字节)`，永不越界。
 */
export function parseWavHeader(bytes: Uint8Array): WavHeader | null {
    if (!bytes || bytes.length < 12) return null
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
        return null
    }

    let offset = 12
    let sampleRate = 0
    let channels = 0
    let bitsPerSample = 0
    let fmtSeen = false
    let fmtValid = false
    let dataSeen = false
    let dataOffset = 0
    let dataLength = 0
    let dataTruncated = false

    while (offset + 8 <= bytes.length) {
        const id = ascii(bytes, offset, 4)
        const size = readU32(bytes, offset + 4)
        const body = offset + 8

        if (id === 'fmt ' && !fmtSeen) {
            fmtSeen = true
            if (body + 16 <= bytes.length) {
                channels = readU16(bytes, body + 2)
                sampleRate = readU32(bytes, body + 4)
                bitsPerSample = readU16(bytes, body + 14)
                fmtValid = channels > 0 && sampleRate > 0 && bitsPerSample > 0
            }
        } else if (id === 'data' && !dataSeen) {
            dataSeen = true
            const available = Math.max(0, bytes.length - body)
            dataOffset = Math.min(body, bytes.length)
            dataLength = Math.min(size, available)
            // 声明的 data 长度超过实际字节 = 文件被截断，按损坏处理
            dataTruncated = size > available
        }

        // chunk 按偶数字节对齐，size 为奇数时跳过一个 padding 字节
        const next = body + size + (size & 1)
        if (next <= offset) break
        offset = next
    }

    const durationMs = durationFromData(
        sampleRate,
        channels,
        bitsPerSample,
        dataLength
    )
    const valid = fmtSeen && fmtValid && dataSeen && !dataTruncated

    return {
        valid,
        sampleRate,
        channels,
        bitsPerSample,
        dataOffset,
        dataLength,
        durationMs
    }
}

/**
 * 生成一段静音 PCM WAV。
 *
 * 默认 16000Hz / 单声道 / 16bit；`ms = 0` 同样返回合法头（data 长度为 0）。
 */
export function buildSilenceWav(
    ms: number,
    format: Partial<AudioFormat> & { bitsPerSample?: number } = {}
): Uint8Array {
    const sampleRate = positiveInteger(format.sampleRate, 16000)
    const channels = positiveInteger(format.channels, 1)
    const bitsPerSample = positiveInteger(format.bitsPerSample, 16)
    const align = blockAlign(channels, bitsPerSample)
    const duration = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0
    const frames = Math.round((duration * sampleRate) / 1000)
    return createWav(
        sampleRate,
        channels,
        bitsPerSample,
        new Uint8Array(frames * align)
    )
}

/**
 * 把多段 PCM WAV 拼成一段。
 *
 * 要求每一段都能解析为合法 WAV，且采样率/声道/位深完全一致；否则抛
 * `Error('WAV 参数不一致')`。`gapMs > 0` 时只在段与段之间插入同参数静音，
 * 不在结尾追加。
 */
export function mergeWav(
    buffers: Uint8Array[],
    options: { gapMs?: number } = {}
): Uint8Array {
    if (!buffers || buffers.length === 0) {
        // 没有输入时返回一段合法的空 WAV，避免调用方拿到 0 字节
        return buildSilenceWav(0)
    }

    const headers = buffers.map((buffer) => parseWavHeader(buffer))
    if (headers.some((header) => header == null || !header.valid)) {
        throw new Error('WAV 参数不一致')
    }

    const first = headers[0]!
    for (const header of headers) {
        if (
            !header ||
            header.sampleRate !== first.sampleRate ||
            header.channels !== first.channels ||
            header.bitsPerSample !== first.bitsPerSample
        ) {
            throw new Error('WAV 参数不一致')
        }
    }

    const align = blockAlign(first.channels, first.bitsPerSample)
    const gapMs =
        typeof options.gapMs === 'number' &&
        Number.isFinite(options.gapMs) &&
        options.gapMs > 0
            ? options.gapMs
            : 0
    const gapFrames = Math.round((gapMs * first.sampleRate) / 1000)
    const gapLength = gapFrames * align
    const gapCount = Math.max(0, buffers.length - 1)
    const totalDataLength =
        headers.reduce((sum, header) => sum + header!.dataLength, 0) +
        gapLength * gapCount

    const out = new Uint8Array(44 + totalDataLength)
    writeWavHeader(
        out,
        first.sampleRate,
        first.channels,
        first.bitsPerSample,
        totalDataLength
    )

    let cursor = 44
    for (let index = 0; index < buffers.length; index++) {
        if (index > 0) {
            // 静音区已经是 0，只需跳过
            cursor += gapLength
        }
        const header = headers[index]!
        const end = header.dataOffset + header.dataLength
        out.set(buffers[index].subarray(header.dataOffset, end), cursor)
        cursor += header.dataLength
    }

    return out
}
