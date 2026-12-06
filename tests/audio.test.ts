import { describe, expect, it } from 'vitest'
import { composeAudio } from '../src/audio/compose'
import { checkAudioLimits, totalDurationMs } from '../src/audio/limits'
import {
    detectContainer,
    estimateDurationMs,
    sniffAudio
} from '../src/audio/sniff'
import {
    buildSilenceWav,
    mergeWav,
    parseWavHeader
} from '../src/audio/wav'
import type { AudioAsset } from '../src/protocol/types'

/* -------------------------------------------------------------------------- */
/* 测试夹具：自行构造最小合法 WAV / MP3，不依赖 tests/helpers.ts                  */
/* -------------------------------------------------------------------------- */

interface MakeWavOptions {
    sampleRate?: number
    channels?: number
    bitsPerSample?: number
    /** 期望的毫秒数，用来推导真实 data 长度 */
    ms?: number
    /** 真实写入的 data 字节数（覆盖 ms 推导） */
    actualDataLength?: number
    /** data chunk 头里声明的长度（默认等于真实长度，可用来制造损坏） */
    declaredDataLength?: number
    /** 在 fmt 与 data 之间插入指定长度的 JUNK chunk */
    junkSize?: number
    /** 不写 data chunk */
    omitData?: boolean
    audioFormat?: number
}

function makeWav(options: MakeWavOptions = {}): Buffer {
    const sampleRate = options.sampleRate ?? 16000
    const channels = options.channels ?? 1
    const bitsPerSample = options.bitsPerSample ?? 16
    const align = Math.max(1, Math.round((channels * bitsPerSample) / 8))
    const ms = options.ms ?? 100
    const frames = Math.round((ms * sampleRate) / 1000)
    const dataLength = options.actualDataLength ?? frames * align
    const declared = options.declaredDataLength ?? dataLength

    const fmt = Buffer.alloc(8 + 16)
    fmt.write('fmt ', 0, 'ascii')
    fmt.writeUInt32LE(16, 4)
    fmt.writeUInt16LE(options.audioFormat ?? 1, 8)
    fmt.writeUInt16LE(channels, 10)
    fmt.writeUInt32LE(sampleRate, 12)
    fmt.writeUInt32LE(sampleRate * align, 16)
    fmt.writeUInt16LE(align, 20)
    fmt.writeUInt16LE(bitsPerSample, 22)

    const parts: Buffer[] = [fmt]

    if (options.junkSize && options.junkSize > 0) {
        const size = options.junkSize
        const junk = Buffer.alloc(8 + size + (size & 1))
        junk.write('JUNK', 0, 'ascii')
        junk.writeUInt32LE(size, 4)
        parts.push(junk)
    }

    if (!options.omitData) {
        const header = Buffer.alloc(8)
        header.write('data', 0, 'ascii')
        header.writeUInt32LE(declared, 4)
        parts.push(header)
        parts.push(Buffer.alloc(dataLength))
        if (dataLength & 1) parts.push(Buffer.alloc(1))
    }

    const body = Buffer.concat(parts)
    const out = Buffer.alloc(12 + body.length)
    out.write('RIFF', 0, 'ascii')
    out.writeUInt32LE(4 + body.length, 4)
    out.write('WAVE', 8, 'ascii')
    body.copy(out, 12)
    return out
}

/** MPEG1 Layer III / 44100Hz / 128kbps / 立体声帧头 */
const MP3_HEADER = Buffer.from([0xff, 0xfb, 0x90, 0x00])

/** 以合法帧头开头的 CBR MP3；总字节数决定 128kbps 下的估算时长 */
function makeCbrMp3(totalBytes = 32000): Buffer {
    const out = Buffer.alloc(totalBytes)
    MP3_HEADER.copy(out, 0)
    return out
}

/** 带 Xing 总帧数的 MP3（MPEG1 立体声 side info = 32 字节） */
function makeXingMp3(frames: number): Buffer {
    const out = Buffer.alloc(500)
    MP3_HEADER.copy(out, 0)
    out.write('Xing', 36, 'ascii')
    out.writeUInt32BE(0x01, 40)
    out.writeUInt32BE(frames, 44)
    return out
}

/** 最小 ID3v2.4 标签（size 为标签体字节数） */
function makeId3(size = 0): Buffer {
    const head = Buffer.alloc(10)
    head.write('ID3', 0, 'ascii')
    head[3] = 0x04
    head[4] = 0x00
    head[5] = 0x00
    head[6] = (size >> 21) & 0x7f
    head[7] = (size >> 14) & 0x7f
    head[8] = (size >> 7) & 0x7f
    head[9] = size & 0x7f
    return Buffer.concat([head, Buffer.alloc(size)])
}

function asset(
    bytes: Uint8Array,
    container: AudioAsset['format']['container'],
    patch: Partial<AudioAsset['format']> = {}
): AudioAsset {
    return { bytes, format: { container, ...patch } }
}

function silenceAsset(ms: number): AudioAsset {
    return asset(buildSilenceWav(ms), 'wav')
}

const UNKNOWN_BYTES = Buffer.from('this is definitely not an audio format', 'utf8')

/* -------------------------------------------------------------------------- */
/* 容器识别                                                                    */
/* -------------------------------------------------------------------------- */

describe('detectContainer 容器魔数识别', () => {
    it('识别 WAV 的 RIFF/WAVE 魔数', () => {
        expect(detectContainer(makeWav())).toBe('wav')
    })

    it('识别 MP3 帧同步字', () => {
        expect(detectContainer(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toBe(
            'mp3'
        )
    })

    it('识别带 ID3 标签的 MP3', () => {
        expect(detectContainer(makeId3(32))).toBe('mp3')
    })

    it('识别 OGG 的 OggS 魔数', () => {
        expect(detectContainer(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40)]))).toBe(
            'ogg'
        )
    })

    it('识别 FLAC 的 fLaC 魔数', () => {
        expect(detectContainer(Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(38)]))).toBe(
            'flac'
        )
    })

    it('识别带 0x02 前缀的 SILK_V3 头', () => {
        const bytes = Buffer.concat([
            Buffer.from([0x02]),
            Buffer.from('#!SILK_V3', 'ascii')
        ])
        expect(detectContainer(bytes)).toBe('silk')
    })

    it('识别裸 #!SILK 头', () => {
        expect(detectContainer(Buffer.from('#!SILK_V3'))).toBe('silk')
    })

    it('未知字节返回 unknown', () => {
        expect(detectContainer(UNKNOWN_BYTES)).toBe('unknown')
    })

    it('空字节返回 unknown 且不抛错', () => {
        expect(detectContainer(new Uint8Array(0))).toBe('unknown')
    })

    it('RIFF 但不是 WAVE 时不算 WAV', () => {
        const bytes = Buffer.alloc(16)
        bytes.write('RIFF', 0, 'ascii')
        bytes.write('AVI ', 8, 'ascii')
        expect(detectContainer(bytes)).toBe('unknown')
    })
})

/* -------------------------------------------------------------------------- */
/* 嗅探与时长估算                                                              */
/* -------------------------------------------------------------------------- */

describe('sniffAudio 嗅探结果', () => {
    it('空字节 confident=false 且容器为 unknown', () => {
        const result = sniffAudio(new Uint8Array(0))
        expect(result.format.container).toBe('unknown')
        expect(result.confident).toBe(false)
    })

    it('WAV 嗅探填充采样率、声道与时长', () => {
        const result = sniffAudio(makeWav({ sampleRate: 22050, channels: 2, ms: 500 }))
        expect(result.confident).toBe(true)
        expect(result.format.container).toBe('wav')
        expect(result.format.sampleRate).toBe(22050)
        expect(result.format.channels).toBe(2)
        expect(result.format.durationMs).toBe(500)
    })

    it('MP3 帧同步嗅探填充码率、采样率与声道', () => {
        const result = sniffAudio(makeCbrMp3(32000))
        expect(result.confident).toBe(true)
        expect(result.format.container).toBe('mp3')
        expect(result.format.bitrate).toBe(128000)
        expect(result.format.sampleRate).toBe(44100)
        expect(result.format.channels).toBe(2)
    })

    it('ID3 标签也能确认 MP3', () => {
        const result = sniffAudio(Buffer.concat([makeId3(0), makeCbrMp3(16000)]))
        expect(result.confident).toBe(true)
        expect(result.format.container).toBe('mp3')
        expect(result.format.durationMs).toBe(1000)
    })

    it('MP3 带 Xing 头时按总帧数估算时长', () => {
        const result = sniffAudio(makeXingMp3(100))
        expect(result.format.durationMs).toBe(2612)
    })

    it('MP3 无 Xing 头时按 CBR 码率估算时长', () => {
        const result = sniffAudio(makeCbrMp3(32000))
        expect(result.format.durationMs).toBe(2000)
    })

    it('MP3 只有 ID3 没有可解析帧时按 128kbps 兜底', () => {
        const bytes = Buffer.concat([makeId3(0), Buffer.alloc(16000)])
        const result = sniffAudio(bytes)
        expect(result.confident).toBe(true)
        expect(result.format.bitrate).toBe(128000)
        expect(result.format.durationMs).toBe(1000)
    })

    it('未知字节 confident=false', () => {
        const result = sniffAudio(UNKNOWN_BYTES)
        expect(result.format.container).toBe('unknown')
        expect(result.confident).toBe(false)
    })

    it('RIFF/WAVE 结构损坏时容器仍为 wav 但 confident=false', () => {
        const bytes = Buffer.alloc(12)
        bytes.write('RIFF', 0, 'ascii')
        bytes.write('WAVE', 8, 'ascii')
        const result = sniffAudio(bytes)
        expect(result.format.container).toBe('wav')
        expect(result.confident).toBe(false)
    })

    it('嗅探只看字节：WAV 字节不会被 ID3 之类的声明带偏', () => {
        // 上层即使声明 mp3，字节是 WAV 时嗅探结果仍是 wav
        const result = sniffAudio(makeWav())
        expect(result.format.container).toBe('wav')
        expect(result.confident).toBe(true)
    })

    it('OGG/FLAC/SILK 只确认容器，不猜时长', () => {
        expect(sniffAudio(Buffer.from('OggS')).format).toEqual({ container: 'ogg' })
        expect(sniffAudio(Buffer.from('fLaC')).format).toEqual({ container: 'flac' })
        expect(sniffAudio(Buffer.from('#!SILK_V3')).format).toEqual({
            container: 'silk'
        })
    })
})

describe('estimateDurationMs 时长估算', () => {
    it('已知 durationMs 优先，不再看字节', () => {
        expect(
            estimateDurationMs(UNKNOWN_BYTES, {
                container: 'unknown',
                durationMs: 1234
            })
        ).toBe(1234)
    })

    it('WAV 按 data 长度计算时长', () => {
        expect(estimateDurationMs(makeWav({ ms: 250 }), { container: 'wav' })).toBe(
            250
        )
    })

    it('MP3 按帧头码率计算时长', () => {
        expect(estimateDurationMs(makeCbrMp3(32000), { container: 'mp3' })).toBe(
            2000
        )
    })

    it('无法判断时返回 undefined', () => {
        expect(
            estimateDurationMs(UNKNOWN_BYTES, { container: 'unknown' })
        ).toBeUndefined()
    })

    it('容器未知但声明码率时按码率兜底', () => {
        // 16000 字节 @ 128kbps = 1 秒
        expect(
            estimateDurationMs(Buffer.alloc(16000), {
                container: 'unknown',
                bitrate: 128000
            })
        ).toBe(1000)
    })
})

/* -------------------------------------------------------------------------- */
/* WAV 头解析                                                                  */
/* -------------------------------------------------------------------------- */

describe('parseWavHeader WAV 头解析', () => {
    it('解析标准 WAV 的 fmt 与 data', () => {
        const header = parseWavHeader(
            makeWav({ sampleRate: 16000, channels: 1, bitsPerSample: 16, ms: 100 })
        )
        expect(header).not.toBeNull()
        expect(header!.valid).toBe(true)
        expect(header!.sampleRate).toBe(16000)
        expect(header!.channels).toBe(1)
        expect(header!.bitsPerSample).toBe(16)
        expect(header!.dataOffset).toBe(44)
        expect(header!.dataLength).toBe(3200)
        expect(header!.durationMs).toBe(100)
    })

    it('非 RIFF/WAVE 返回 null', () => {
        expect(parseWavHeader(Buffer.from('not a wave file'))).toBeNull()
        expect(parseWavHeader(Buffer.from('RIFF'))).toBeNull()
    })

    it('真正走 chunk 链：data 不在固定的 44 字节偏移', () => {
        const bytes = makeWav({ junkSize: 5, ms: 100 })
        const header = parseWavHeader(bytes)
        expect(header).not.toBeNull()
        expect(header!.valid).toBe(true)
        expect(header!.dataOffset).toBe(58)
        expect(header!.dataLength).toBe(3200)
        expect(header!.durationMs).toBe(100)
    })

    it('data 声明长度超过实际字节时按实际截断并标记损坏', () => {
        const bytes = makeWav({
            actualDataLength: 1000,
            declaredDataLength: 5000
        })
        const header = parseWavHeader(bytes)
        expect(header).not.toBeNull()
        expect(header!.dataLength).toBe(1000)
        expect(header!.valid).toBe(false)
        expect(header!.durationMs).toBe(31)
    })

    it('缺少 data chunk 时 valid=false', () => {
        const header = parseWavHeader(makeWav({ omitData: true }))
        expect(header).not.toBeNull()
        expect(header!.valid).toBe(false)
        expect(header!.dataLength).toBe(0)
    })

    it('时长按 dataLength / (采样率*声道*位深/8) 计算', () => {
        const bytes = makeWav({
            sampleRate: 44100,
            channels: 2,
            bitsPerSample: 16,
            ms: 750
        })
        const header = parseWavHeader(bytes)!
        expect(header.durationMs).toBe(750)
        expect(header.dataLength).toBe(44100 * 2 * 2 * 0.75)
    })
})

/* -------------------------------------------------------------------------- */
/* 静音生成                                                                    */
/* -------------------------------------------------------------------------- */

describe('buildSilenceWav 静音生成', () => {
    it('默认 16000Hz / 单声道 / 16bit，并可被 parseWavHeader 回读', () => {
        const bytes = buildSilenceWav(100)
        expect(bytes).toBeInstanceOf(Uint8Array)
        const header = parseWavHeader(bytes)!
        expect(header.valid).toBe(true)
        expect(header.sampleRate).toBe(16000)
        expect(header.channels).toBe(1)
        expect(header.bitsPerSample).toBe(16)
        expect(header.dataOffset).toBe(44)
        expect(header.dataLength).toBe(3200)
        expect(header.durationMs).toBe(100)
    })

    it('ms=0 返回合法头，data 长度为 0', () => {
        const bytes = buildSilenceWav(0)
        expect(bytes.length).toBe(44)
        const header = parseWavHeader(bytes)!
        expect(header.valid).toBe(true)
        expect(header.dataLength).toBe(0)
        expect(header.durationMs).toBe(0)
    })

    it('支持自定义采样率、声道与位深', () => {
        const bytes = buildSilenceWav(250, {
            sampleRate: 44100,
            channels: 2,
            bitsPerSample: 8
        })
        const header = parseWavHeader(bytes)!
        expect(header.valid).toBe(true)
        expect(header.sampleRate).toBe(44100)
        expect(header.channels).toBe(2)
        expect(header.bitsPerSample).toBe(8)
        expect(header.dataLength).toBe(44100 * 2 * 0.25)
        expect(header.durationMs).toBe(250)
    })

    it('任意毫秒数的回读误差不超过 1ms', () => {
        for (const ms of [1, 17, 333, 999]) {
            const header = parseWavHeader(buildSilenceWav(ms))!
            expect(Math.abs(header.durationMs - ms)).toBeLessThanOrEqual(1)
        }
    })
})

/* -------------------------------------------------------------------------- */
/* WAV 合并                                                                    */
/* -------------------------------------------------------------------------- */

describe('mergeWav WAV 合并', () => {
    it('同参数合并后时长相加', () => {
        const merged = mergeWav([buildSilenceWav(100), buildSilenceWav(200)])
        const header = parseWavHeader(merged)!
        expect(header.valid).toBe(true)
        expect(header.dataLength).toBe(3200 + 6400)
        expect(header.durationMs).toBe(300)
    })

    it('gapMs 在段与段之间插入同参数静音', () => {
        const merged = mergeWav(
            [buildSilenceWav(100), buildSilenceWav(200)],
            { gapMs: 300 }
        )
        const header = parseWavHeader(merged)!
        expect(header.durationMs).toBe(600)
        expect(header.dataLength).toBe(3200 + 6400 + 9600)
    })

    it('gapMs 不会追加在结尾', () => {
        const merged = mergeWav([buildSilenceWav(100)], { gapMs: 300 })
        expect(parseWavHeader(merged)!.durationMs).toBe(100)
    })

    it('采样率不一致时抛 WAV 参数不一致', () => {
        expect(() =>
            mergeWav([
                buildSilenceWav(100),
                buildSilenceWav(100, { sampleRate: 22050 })
            ])
        ).toThrow('WAV 参数不一致')
    })

    it('声道不一致时抛 WAV 参数不一致', () => {
        expect(() =>
            mergeWav([
                buildSilenceWav(100),
                buildSilenceWav(100, { channels: 2 })
            ])
        ).toThrow('WAV 参数不一致')
    })

    it('位深不一致时抛 WAV 参数不一致', () => {
        expect(() =>
            mergeWav([
                buildSilenceWav(100),
                buildSilenceWav(100, { bitsPerSample: 8 })
            ])
        ).toThrow('WAV 参数不一致')
    })

    it('非 WAV 输入抛 WAV 参数不一致', () => {
        expect(() => mergeWav([Buffer.from('not a wav')])).toThrow(
            'WAV 参数不一致'
        )
    })

    it('截断损坏的 WAV 不能参与合并', () => {
        const broken = makeWav({
            actualDataLength: 3200,
            declaredDataLength: 6400
        })
        expect(() => mergeWav([broken, buildSilenceWav(100)])).toThrow(
            'WAV 参数不一致'
        )
    })
})

/* -------------------------------------------------------------------------- */
/* 组装                                                                        */
/* -------------------------------------------------------------------------- */

describe('composeAudio 组装', () => {
    it('空数组返回空 multi', () => {
        const result = composeAudio([])
        expect(result.mode).toBe('multi')
        expect(result.assets).toEqual([])
        expect(result.mergedFrom).toBe(0)
        expect(result.bytes).toBeUndefined()
    })

    it('单段 WAV 原样返回并补 durationMs', () => {
        const input = silenceAsset(100)
        const result = composeAudio([input])
        expect(result.mode).toBe('merged')
        expect(result.bytes).toBe(input.bytes)
        expect(result.mergedFrom).toBe(1)
        expect(result.assets).toHaveLength(1)
        expect(result.assets[0].bytes).toBe(input.bytes)
        expect(result.format?.durationMs).toBe(100)
        expect(result.assets[0].format.durationMs).toBe(100)
    })

    it('单段 MP3 不合并不转码，只补时长', () => {
        const input = asset(makeCbrMp3(32000), 'mp3')
        const result = composeAudio([input])
        expect(result.mode).toBe('merged')
        expect(result.bytes).toBe(input.bytes)
        expect(result.format?.container).toBe('mp3')
        expect(result.format?.durationMs).toBe(2000)
    })

    it('单段恰好等于 maxSeconds 时仍然合并', () => {
        const result = composeAudio([silenceAsset(1000)], { maxSeconds: 1 })
        expect(result.mode).toBe('merged')
    })

    it('单段超过 maxSeconds 时转 multi', () => {
        const input = silenceAsset(2000)
        const result = composeAudio([input], { maxSeconds: 1 })
        expect(result.mode).toBe('multi')
        expect(result.mergedFrom).toBe(0)
        expect(result.assets).toHaveLength(1)
        expect(result.assets[0].bytes).toBe(input.bytes)
        expect(result.bytes).toBeUndefined()
    })

    it('多段同参数 WAV 合并成一段并累加时长', () => {
        const result = composeAudio([silenceAsset(100), silenceAsset(200)])
        expect(result.mode).toBe('merged')
        expect(result.mergedFrom).toBe(2)
        expect(result.assets).toHaveLength(1)
        expect(result.format?.container).toBe('wav')
        expect(result.format?.sampleRate).toBe(16000)
        expect(result.format?.channels).toBe(1)
        expect(result.format?.durationMs).toBe(300)
        expect(parseWavHeader(result.bytes!)!.durationMs).toBe(300)
        expect(result.assets[0].bytes).toBe(result.bytes)
    })

    it('多段 WAV 合并时 gapMs 计入总时长', () => {
        const result = composeAudio(
            [silenceAsset(100), silenceAsset(200)],
            { gapMs: 300 }
        )
        expect(result.mode).toBe('merged')
        expect(result.format?.durationMs).toBe(600)
        expect(parseWavHeader(result.bytes!)!.durationMs).toBe(600)
    })

    it('多段 WAV 参数不一致时转 multi 且不算合并失败', () => {
        const result = composeAudio([
            silenceAsset(100),
            asset(buildSilenceWav(100, { sampleRate: 22050 }), 'wav')
        ])
        expect(result.mode).toBe('multi')
        expect(result.mergedFrom).toBe(0)
        expect(result.mergeFailure).toBeUndefined()
        expect(result.assets).toHaveLength(2)
    })

    it('多段 MP3 一律 multi，不尝试转码', () => {
        const inputs = [
            asset(makeCbrMp3(16000), 'mp3'),
            asset(makeCbrMp3(32000), 'mp3')
        ]
        const result = composeAudio(inputs)
        expect(result.mode).toBe('multi')
        expect(result.mergedFrom).toBe(0)
        expect(result.assets).toHaveLength(2)
        expect(result.assets[0].bytes).toBe(inputs[0].bytes)
        expect(result.bytes).toBeUndefined()
    })

    it('多段合并后超过 maxSeconds 时转 multi', () => {
        const result = composeAudio([silenceAsset(1000), silenceAsset(1000)], {
            maxSeconds: 1.5
        })
        expect(result.mode).toBe('multi')
        expect(result.mergedFrom).toBe(0)
    })

    it('gap 使总时长超过 maxSeconds 时转 multi', () => {
        const result = composeAudio([silenceAsset(1000), silenceAsset(1000)], {
            gapMs: 300,
            maxSeconds: 2
        })
        expect(result.mode).toBe('multi')
        expect(result.mergeFailure).toBeUndefined()
    })

    it('任何一段 0 字节都抛 EMPTY_AUDIO', () => {
        expect(() =>
            composeAudio([asset(new Uint8Array(0), 'wav')])
        ).toThrow('EMPTY_AUDIO')
        expect(() =>
            composeAudio([
                silenceAsset(100),
                asset(new Uint8Array(0), 'mp3')
            ])
        ).toThrow('EMPTY_AUDIO')
    })

    it('结构损坏 WAV 合并失败时降级 multi 并带 MERGE_FAILED', () => {
        const broken = makeWav({
            actualDataLength: 3200,
            declaredDataLength: 6400
        })
        const result = composeAudio([
            asset(broken, 'wav'),
            silenceAsset(100)
        ])
        expect(result.mode).toBe('multi')
        expect(result.mergedFrom).toBe(0)
        expect(result.mergeFailure).toBe('MERGE_FAILED')
        expect(result.assets).toHaveLength(2)
    })

    it('以实际容器为准：声明 mp3 实为 WAV 的多段仍可合并', () => {
        const declaredMp3 = [
            { bytes: buildSilenceWav(100), format: { container: 'mp3' as const } },
            { bytes: buildSilenceWav(100), format: { container: 'mp3' as const } }
        ]
        const result = composeAudio(declaredMp3)
        expect(result.mode).toBe('merged')
        expect(result.format?.container).toBe('wav')
        expect(result.format?.durationMs).toBe(200)
    })

    it('多段 WAV 合并结果自身是一段合法 WAV', () => {
        const result = composeAudio([silenceAsset(50), silenceAsset(50)])
        const header = parseWavHeader(result.bytes!)!
        expect(header.valid).toBe(true)
        expect(header.dataLength).toBe(3200)
        expect(header.durationMs).toBe(100)
    })
})

/* -------------------------------------------------------------------------- */
/* 时长上限                                                                    */
/* -------------------------------------------------------------------------- */

describe('checkAudioLimits 时长上限', () => {
    const TEXT: { maxSeconds: number; oversize: 'text' } = {
        maxSeconds: 55,
        oversize: 'text'
    }

    it('54 秒不超限，deliver', () => {
        const decision = checkAudioLimits(
            asset(Buffer.from([1, 2, 3]), 'wav', { durationMs: 54000 }),
            TEXT
        )
        expect(decision.action).toBe('deliver')
        expect(decision.durationMs).toBe(54000)
        expect(decision.reason).toBeUndefined()
    })

    it('恰好 55 秒仍 deliver（等于上限不算超限）', () => {
        const decision = checkAudioLimits(
            asset(Buffer.from([1, 2, 3]), 'wav', { durationMs: 55000 }),
            TEXT
        )
        expect(decision.action).toBe('deliver')
        expect(decision.durationMs).toBe(55000)
    })

    it('56 秒按 text 策略返回 TOO_LONG_AUDIO', () => {
        const decision = checkAudioLimits(
            asset(Buffer.from([1, 2, 3]), 'wav', { durationMs: 56000 }),
            TEXT
        )
        expect(decision.action).toBe('text')
        expect(decision.durationMs).toBe(56000)
        expect(decision.reason).toBe('TOO_LONG_AUDIO')
    })

    it('56 秒按 multi 策略返回 multi', () => {
        const decision = checkAudioLimits(
            asset(Buffer.from([1, 2, 3]), 'wav', { durationMs: 56000 }),
            { maxSeconds: 55, oversize: 'multi' }
        )
        expect(decision.action).toBe('multi')
        expect(decision.reason).toBe('TOO_LONG_AUDIO')
    })

    it('已知时长优先于按字节估算', () => {
        // 字节本身是 2 秒 MP3，但已声明 1 秒，按 1 秒判定
        const decision = checkAudioLimits(
            asset(makeCbrMp3(32000), 'mp3', { durationMs: 1000 }),
            { maxSeconds: 1.5, oversize: 'text' }
        )
        expect(decision.action).toBe('deliver')
        expect(decision.durationMs).toBe(1000)
    })

    it('时长未知时按 MP3 码率估算后判定超限', () => {
        const decision = checkAudioLimits(
            asset(makeCbrMp3(32000), 'mp3'),
            { maxSeconds: 1, oversize: 'text' }
        )
        expect(decision.action).toBe('text')
        expect(decision.durationMs).toBe(2000)
        expect(decision.reason).toBe('TOO_LONG_AUDIO')
    })

    it('时长完全无法估算时 deliver', () => {
        const decision = checkAudioLimits(
            asset(UNKNOWN_BYTES, 'unknown'),
            { maxSeconds: 1, oversize: 'text' }
        )
        expect(decision.action).toBe('deliver')
        expect(decision.durationMs).toBeUndefined()
    })

    it('maxSeconds 非有限值时不施加限制', () => {
        const decision = checkAudioLimits(
            asset(Buffer.from([1]), 'wav', { durationMs: 999999 }),
            { maxSeconds: Number.POSITIVE_INFINITY, oversize: 'text' }
        )
        expect(decision.action).toBe('deliver')
    })
})

describe('totalDurationMs 总时长', () => {
    it('累加所有已知时长', () => {
        expect(
            totalDurationMs([
                asset(Buffer.from([1]), 'wav', { durationMs: 100 }),
                asset(Buffer.from([1]), 'wav', { durationMs: 200 })
            ])
        ).toBe(300)
    })

    it('任一段时长未知时返回 undefined', () => {
        expect(
            totalDurationMs([
                asset(Buffer.from([1]), 'wav', { durationMs: 100 }),
                asset(UNKNOWN_BYTES, 'unknown')
            ])
        ).toBeUndefined()
    })

    it('空数组总时长为 0', () => {
        expect(totalDurationMs([])).toBe(0)
    })

    it('未知段也能通过字节估算出时长', () => {
        expect(
            totalDurationMs([
                asset(Buffer.from([1]), 'wav', { durationMs: 100 }),
                asset(makeCbrMp3(32000), 'mp3')
            ])
        ).toBe(2100)
    })
})
