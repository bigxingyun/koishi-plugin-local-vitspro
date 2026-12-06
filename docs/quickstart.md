# 10 分钟接入一个 TTS（快速上手）

> 目标：不写 TypeScript，写两个文件就能让插件用上一个任意 HTTP TTS。
> 更完整的字段说明见 [adapter-spec.md](./adapter-spec.md)。

## 0. 准备

- Koishi 4.18+，安装本插件并启用；
- 任意能返回音频字节的 HTTP TTS（下面用 OpenAI 兼容的 `/v1/audio/speech` 举例，本地 mock 也行）。

假设你的 TTS：

```text
POST http://127.0.0.1:8000/v1/audio/speech
Authorization: Bearer my-key
{"model":"tts-1","input":"你好","voice":"alloy"}
→ audio/mpeg 字节
```

## 1. 找到适配器目录

插件配置里 `adapterDir` 默认是 `data/local-vitspro/adapters`（相对 Koishi 工作目录）。
目录不存在时先建：

```bash
mkdir -p data/local-vitspro/adapters/demo
```

## 2. 写定义 `adapter.json`

`data/local-vitspro/adapters/demo/adapter.json`：

```json
{
  "protocol": "svp/1",
  "id": "demo-tts",
  "label": "我的 TTS",
  "capabilities": {
    "synthesize": true,
    "listVoices": false,
    "formats": ["mp3"]
  },
  "requires": ["baseUrl"],
  "connection": {
    "baseUrl": "{{ config.baseUrl }}",
    "auth": { "type": "bearer", "token": "{{ config.apiKey }}" }
  },
  "synthesize": {
    "method": "POST",
    "path": "/v1/audio/speech",
    "body": {
      "model": "{{ config.model | default('tts-1') }}",
      "input": "{{ text }}",
      "voice": "{{ params.id | default('alloy') }}",
      "response_format": "{{ config.format | default('mp3') }}"
    },
    "response": { "mode": "audio" }
  },
  "errors": {
    "byStatus": { "401": "AUTH", "429": "RATE_LIMIT", "5xx": "SERVER" },
    "retryable": ["TIMEOUT", "CONNECT", "SERVER", "RATE_LIMIT"]
  }
}
```

## 3. 写实例 `config.yml`

`data/local-vitspro/adapters/demo/config.yml`：

```yaml
adapter: demo-tts
label: 演示 TTS
enabled: true
config:
  baseUrl: http://127.0.0.1:8000
  apiKey: my-key
  model: tts-1
voices:
  - name: 默认
    id: alloy
    languages: [ZH]
    params:
      id: alloy
```

## 4. 检查是否加载

```text
vitsdebug adapters
→ ✓ demo · 演示 TTS · demo-tts · local · 1 个讲者

vitsdebug speakers
→ [1] 演示 TTS/默认_ZH
```

如果状态是 `invalid`，按提示检查 JSON/YAML；改完文件会自动热加载（默认 `adapterWatch=true`），也可以 `vitsdebug reload`。

## 5. 发一条语音

```text
vitspro -s "演示 TTS/默认_ZH" 你好，这是一条测试语音。
```

或让 ChatLuna 用 `<voice>` 元素时自动接管；也可以在控制台把它设为 `defaultSpeaker`。

## 6. 出问题时

| 现象 | 下一步 |
| --- | --- |
| `vitsdebug adapters` 显示 invalid | 看错误行；`vitsdebug config` 核对目录/开关 |
| 有讲者但没声音 | `vitsdebug last` 看 reason；`vitsdebug why` 看阶段 |
| 401 | 检查 `apiKey` 与 `${ENV}` 替换 |
| 超时 | 调 `budget.firstByteMs` / `budget.deadlineMs`；`vitsdebug config` 查看生效值 |
| 想确认协议识别 | `vitsdebug detect http://127.0.0.1:8000` |

## 7. 进阶

- 需要先切模型/取 token：用 `profile.derive` + `prepare`（见 adapter-spec §2、§6）。
- 返回 base64 / URL：把 `response.mode` 改成 `json.base64` / `json.url`。
- 远端讲者列表：加 `listVoices`，`capabilities.listVoices: true`。
- 完全表达不了（签名、WebSocket、轮询）：写 `adapter.js` 或按模板提 issue。
