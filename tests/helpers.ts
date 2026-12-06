import type { LoggerLike } from '../src/types'
import { buildSilenceWav } from '../src/audio/wav'

export const silentLogger: LoggerLike = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
}

/** 生成一段能通过 audio 层校验的 WAV（固定 16k/mono/16bit） */
export function wav(seconds = 1): Buffer {
    return Buffer.from(buildSilenceWav(seconds * 1000, { sampleRate: 16000 }))
}

/** chatluna-character 真实形态的序列化输入 */
export function characterVoiceMessage(text: string, id = 1): string {
    return `<output><message quote="123456"><voice id="${id}">${text}</voice></message></output>`
}

export function textOfLength(length: number): string {
    return '测'.repeat(length)
}

/** 由中文句子拼到指定长度（带标点，便于切片） */
export function sentenceOfLength(length: number): string {
    const unit = '今天天气不错，我们出去走走吧。'
    let text = ''
    while (text.length < length) text += unit
    return text.slice(0, length)
}
