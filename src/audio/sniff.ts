/**
 * 音频容器嗅探与时长估算。只依赖字节，不信任上层声明的格式。
 *
 * 支持识别：WAV / MP3 / OGG / FLAC / SILK；其余返回 `unknown`。
 */
import type { AudioContainer, AudioFormat } from '../protocol/types'
import { parseWavHeader } from './wav'

export interface SniffResult {
    format: AudioFormat
    /** 是否由魔数/头确认（false = 按未知处理） */
    confident: boolean
}

const MP3_FALLBACK_BITRATE = 128000

const SAMPLE_RATES = [44100, 48000, 32000]

/** MPEG1 Layer I / II / III 码率表（kbps） */
const BITRATES_V1: Record<number, number[]> = {
    1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
}

/** MPEG2 / MPEG2.5 Layer I 与 Layer II/III 码率表（kbps） */
const BITRATES_V2: Record<number, number[]> = {
    1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
}

interface Mp3FrameInfo {
    bitrate: number
    sampleRate: number
    channels: number
    samplesPerFrame: number
    frameLength: number
    sideInfoSize: number
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
    let text = ''
    for (let index = 0; index < length && offset + index < bytes.length; index++) {
        text += String.fromCharCode(bytes[offset + index])
    }
    return text
}

function readU32BE(bytes: Uint8Array, offset: number): number {
    return (
        ((bytes[offset] << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3]) >>>
        0
    )
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
    if (bytes.length < prefix.length) return false
    for (let index = 0; index < prefix.length; index++) {
        if (bytes[index] !== prefix[index]) return false
    }
    return true
}

function isWav(bytes: Uint8Array): boolean {
    return (
        bytes.length >= 12 &&
        ascii(bytes, 0, 4) === 'RIFF' &&
        ascii(bytes, 8, 4) === 'WAVE'
    )
}

function isOgg(bytes: Uint8Array): boolean {
    return ascii(bytes, 0, 4) === 'OggS'
}

function isFlac(bytes: Uint8Array): boolean {
    return ascii(bytes, 0, 4) === 'fLaC'
}

const SILK_V3_PREFIX = [0x02, 0x23, 0x21, 0x53, 0x49, 0x4c, 0x4b, 0x5f, 0x56, 0x33]

function isSilk(bytes: Uint8Array): boolean {
    return (
        startsWith(bytes, SILK_V3_PREFIX) || ascii(bytes, 0, 6) === '#!SILK'
    )
}

/** 解析一帧 MP3 头；不是合法帧返回 null */
function parseMp3Frame(bytes: Uint8Array, offset: number): Mp3FrameInfo | null {
    if (offset < 0 || offset + 4 > bytes.length) return null
    if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) {
        return null
    }

    const b1 = bytes[offset + 1]
    const b2 = bytes[offset + 2]
    const b3 = bytes[offset + 3]

    const versionBits = (b1 >> 3) & 0x03
    if (versionBits === 1) return null // reserved

    const layerBits = (b1 >> 1) & 0x03
    if (layerBits === 0) return null // reserved

    const bitrateIndex = (b2 >> 4) & 0x0f
    if (bitrateIndex === 0 || bitrateIndex === 15) return null

    const sampleRateIndex = (b2 >> 2) & 0x03
    if (sampleRateIndex === 3) return null

    const padding = (b2 >> 1) & 0x01
    const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5
    const layer = 4 - layerBits
    const sampleRate =
        version === 1
            ? SAMPLE_RATES[sampleRateIndex]
            : version === 2
              ? SAMPLE_RATES[sampleRateIndex] / 2
              : SAMPLE_RATES[sampleRateIndex] / 4
    if (!sampleRate) return null

    const table = version === 1 ? BITRATES_V1 : BITRATES_V2
    const bitrate = (table[layer]?.[bitrateIndex] ?? 0) * 1000
    if (!bitrate) return null

    const samplesPerFrame =
        layer === 1 ? 384 : layer === 2 ? 1152 : version === 1 ? 1152 : 576
    const frameLength =
        layer === 1
            ? Math.floor((12 * bitrate) / sampleRate + padding) * 4
            : Math.floor(((samplesPerFrame / 8) * bitrate) / sampleRate) +
              padding

    const channelMode = (b3 >> 6) & 0x03
    const channels = channelMode === 3 ? 1 : 2
    const sideInfoSize =
        layer === 3
            ? version === 1
                ? channels === 1
                    ? 17
                    : 32
                : channels === 1
                  ? 9
                  : 17
            : 0

    return {
        bitrate,
        sampleRate,
        channels,
        samplesPerFrame,
        frameLength,
        sideInfoSize
    }
}

/** ID3v2 标签总长度（无标签返回 0） */
function id3v2Length(bytes: Uint8Array): number {
    if (bytes.length < 10 || ascii(bytes, 0, 3) !== 'ID3') return 0
    const size =
        ((bytes[6] & 0x7f) << 21) |
        ((bytes[7] & 0x7f) << 14) |
        ((bytes[8] & 0x7f) << 7) |
        (bytes[9] & 0x7f)
    const footer = (bytes[5] & 0x10) !== 0 ? 10 : 0
    return Math.min(bytes.length, 10 + size + footer)
}

function looksLikeMp3(bytes: Uint8Array): boolean {
    if (bytes.length >= 3 && ascii(bytes, 0, 3) === 'ID3') return true
    return parseMp3Frame(bytes, 0) != null
}

/** 读取 Xing/Info 里的总帧数；没有该字段返回 undefined */
function parseXingFrames(
    bytes: Uint8Array,
    frameOffset: number,
    header: Mp3FrameInfo
): number | undefined {
    if (header.sideInfoSize <= 0) return undefined
    const offset = frameOffset + 4 + header.sideInfoSize
    if (offset + 8 > bytes.length) return undefined
    const tag = ascii(bytes, offset, 4)
    if (tag !== 'Xing' && tag !== 'Info') return undefined
    const flags = readU32BE(bytes, offset + 4)
    if ((flags & 0x01) === 0) return undefined
    if (offset + 12 > bytes.length) return undefined
    return readU32BE(bytes, offset + 8)
}

function mp3Format(bytes: Uint8Array): AudioFormat | undefined {
    const audioStart = id3v2Length(bytes)
    const frame = parseMp3Frame(bytes, audioStart)

    if (!frame) {
        // 只有 ID3 标签、没有可解析帧：按 128kbps 兜底
        if (audioStart > 0) {
            return {
                container: 'mp3',
                bitrate: MP3_FALLBACK_BITRATE,
                durationMs: Math.round(
                    (((bytes.length - audioStart) * 8) /
                        MP3_FALLBACK_BITRATE) *
                        1000
                )
            }
        }
        return undefined
    }

    const frames = parseXingFrames(bytes, audioStart, frame)
    const durationMs =
        frames !== undefined
            ? Math.round(
                  ((frames * frame.samplesPerFrame) / frame.sampleRate) * 1000
              )
            : Math.round(
                  (((bytes.length - audioStart) * 8) / frame.bitrate) * 1000
              )

    return {
        container: 'mp3',
        sampleRate: frame.sampleRate,
        channels: frame.channels,
        bitrate: frame.bitrate,
        durationMs
    }
}

/** 只按魔数判定容器；无法识别返回 `unknown` */
export function detectContainer(bytes: Uint8Array): AudioContainer {
    if (!bytes || bytes.length === 0) return 'unknown'
    if (isWav(bytes)) return 'wav'
    if (looksLikeMp3(bytes)) return 'mp3'
    if (isOgg(bytes)) return 'ogg'
    if (isFlac(bytes)) return 'flac'
    if (isSilk(bytes)) return 'silk'
    return 'unknown'
}

/** 嗅探字节的真实格式；`confident=false` 表示上层应按未知处理 */
export function sniffAudio(bytes: Uint8Array): SniffResult {
    if (!bytes || bytes.length === 0) {
        return { format: { container: 'unknown' }, confident: false }
    }

    if (isWav(bytes)) {
        const header = parseWavHeader(bytes)
        if (!header) {
            return { format: { container: 'unknown' }, confident: false }
        }
        const format: AudioFormat = {
            container: 'wav',
            sampleRate: header.sampleRate || undefined,
            channels: header.channels || undefined
        }
        if (header.valid) format.durationMs = header.durationMs
        return { format, confident: header.valid }
    }

    if (looksLikeMp3(bytes)) {
        return {
            format: mp3Format(bytes) ?? { container: 'mp3' },
            confident: true
        }
    }

    if (isOgg(bytes)) return { format: { container: 'ogg' }, confident: true }
    if (isFlac(bytes)) return { format: { container: 'flac' }, confident: true }
    if (isSilk(bytes)) return { format: { container: 'silk' }, confident: true }

    return { format: { container: 'unknown' }, confident: false }
}

/**
 * 估算时长（毫秒）。
 *
 * 优先使用已知 `format.durationMs`；否则按实际字节计算：
 * WAV 走头里的 data 长度，MP3 走 Xing/Info 或 CBR 码率；再不行才用
 * 声明码率兜底。完全无法判断返回 `undefined`。
 */
export function estimateDurationMs(
    bytes: Uint8Array,
    format: AudioFormat
): number | undefined {
    if (
        format &&
        typeof format.durationMs === 'number' &&
        Number.isFinite(format.durationMs) &&
        format.durationMs >= 0
    ) {
        return format.durationMs
    }

    if (!bytes || bytes.length === 0) return undefined

    if (isWav(bytes)) {
        const header = parseWavHeader(bytes)
        if (header && header.valid) return header.durationMs
    } else if (looksLikeMp3(bytes)) {
        const info = mp3Format(bytes)
        if (info && info.durationMs !== undefined) return info.durationMs
    }

    const bitrate = format?.bitrate
    if (typeof bitrate === 'number' && Number.isFinite(bitrate) && bitrate > 0) {
        return Math.round((((bytes.length * 8) / bitrate) * 1000))
    }

    return undefined
}
