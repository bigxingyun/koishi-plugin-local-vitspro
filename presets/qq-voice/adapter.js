/**
 * QQ 声聊代码适配器（随包受信）。
 *
 * 不走 HTTP：直接调用 OneBot 的 `send_group_ai_record`，返回 sent=true，
 * 上层不再补发音频。参数档里只需要 `characterId`。
 */
module.exports = {
    protocol: 'svp/1',
    id: 'qq-voice',
    label: 'QQ 声聊',
    capabilities: {
        synthesize: true,
        listVoices: false,
        formats: ['pcm'],
        delivery: 'session'
    },
    create({ instanceId, host }) {
        return {
            async synthesize(request) {
                const session = request.context.session
                if (!session) {
                    throw Object.assign(new Error('QQ 声聊需要 session'), {
                        errorClass: 'BAD_REQUEST'
                    })
                }
                if (session.platform !== 'onebot' && !session.onebot) {
                    throw Object.assign(new Error('QQ 声聊仅支持 OneBot 协议'), {
                        errorClass: 'BAD_REQUEST'
                    })
                }
                if (session.isDirect) {
                    throw Object.assign(new Error('QQ 声聊仅支持在群聊中使用'), {
                        errorClass: 'BAD_REQUEST'
                    })
                }

                const characterId =
                    request.voice && request.voice.params
                        ? request.voice.params.characterId
                        : undefined
                if (!characterId) {
                    throw Object.assign(new Error('QQ 声聊缺少 characterId'), {
                        errorClass: 'BAD_REQUEST'
                    })
                }

                const started = Date.now()
                try {
                    await session.onebot._request('send_group_ai_record', {
                        group_id: session.guildId,
                        character: String(characterId),
                        text: request.text
                    })
                } catch (error) {
                    const wrapped = new Error(
                        `QQ 声聊发送失败：${error && error.message ? error.message : error}`
                    )
                    wrapped.errorClass = 'SERVER'
                    wrapped.retryable = false
                    throw wrapped
                }

                host.logger.debug(
                    `[${instanceId}] send_group_ai_record ${Date.now() - started}ms`
                )

                return {
                    audio: new Uint8Array(0),
                    format: { container: 'pcm' },
                    sent: true,
                    meta: { provider: instanceId }
                }
            }
        }
    }
}
