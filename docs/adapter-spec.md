# 适配器规范（SVP/1）

> 目标：不写 TypeScript，只写一个目录（`adapter.json` + `config.yml`）就能接入任意 TTS。
> 本文是 `presets/` 与用户目录共用的一套契约；插件核心不认识任何厂商字段。

## 1. 目录与文件

```text
data/local-vitspro/adapters/
  my-tts/
    adapter.json     # 可选：本地定义（协议映射）
    adapter.js       # 可选：代码适配器（需 allowCodeAdapters，默认关闭）
    config.yml       # 必需：实例（地址、密钥、参数档）
```

- 目录名 = 实例 id；`config.yml` 的 `adapter` 指向定义 id。
- 本地 `adapter.json` 存在时优先于内置预设；同名目录 + 同名 id 可覆盖预设。
- `adapter.js` 与 `adapter.json` 二选一；都没有时用 `presets/<adapter>/`。

`config.yml` 最小示例：

```yaml
adapter: vits-simple-api
label: 本地 VITS
config:
  baseUrl: http://127.0.0.1:23456
  apiKey: ${VITS_KEY}          # 支持 ${VAR} / ${VAR:-默认值}
voices:
  - name: 派蒙
    id: pai
    languages: [ZH]
    params:
      type: VITS
      id: 0
timeouts:
  prepareMs: 10000
  firstByteMs: 30000
```

规则：

- `config` 是自由对象，插件不校验字段；适配器用 `requires` 声明必需键。
- `voices` 里的 `params` 对插件**完全不透明**：原样交给适配器。
- `voices` 与远端列表合并：实例优先，预设默认值补充，远端补充；`params` 浅合并。
- 没有 `config.yml` 的目录不启用；单个实例加载失败不影响其它实例。

## 2. 定义文件（adapter.json）

```json
{
  "protocol": "svp/1",
  "id": "my-tts",
  "label": "我的 TTS",
  "capabilities": {
    "synthesize": true,
    "listVoices": false,
    "formats": ["wav"],
    "maxChars": 500,
    "stateful": false,
    "delivery": "return"
  },
  "requires": ["baseUrl"],
  "connection": {
    "baseUrl": "{{ config.baseUrl }}",
    "auth": { "type": "bearer", "token": "{{ config.apiKey }}" }
  },
  "profile": {
    "derive": {
      "ref": "{{ params.model }}/{{ params.emotion }}.wav"
    }
  },
  "prepare": [
    {
      "when": "{{ derived.ref }}",
      "cache": "ref:{{ derived.ref }}",
      "request": {
        "method": "GET",
        "path": "/set_ref",
        "query": { "path": "{{ derived.ref }}" }
      }
    }
  ],
  "synthesize": {
    "method": "POST",
    "path": "/tts",
    "headers": { "Content-Type": "application/json" },
    "body": {
      "text": "{{ text }}",
      "lang": "{{ language | lower | default('zh') }}",
      "ref": "{{ derived.ref }}"
    },
    "response": { "mode": "audio" }
  },
  "errors": {
    "byStatus": { "401": "AUTH", "429": "RATE_LIMIT", "5xx": "SERVER" },
    "retryable": ["TIMEOUT", "CONNECT", "SERVER", "RATE_LIMIT"]
  },
  "probe": {
    "requests": [{ "method": "GET", "path": "/openapi.json", "expectStatus": [200] }],
    "score": 50
  }
}
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `capabilities` | 能力声明；`stateful=true` 时整条请求串行，`delivery=session` 表示适配器自行发送 |
| `connection.baseUrl` | 模板；未写协议时与 `path` 拼接 |
| `connection.auth` | `none`/`bearer`/`x-api-key`/`basic`/`header`/`query`，值支持模板 |
| `profile.derive` | 按顺序计算派生变量，后面的可引用前面的；结果进 `derived.*` |
| `prepare[]` | 每请求一次的前置步骤（最多 8），`when` 条件、`cache` 命中跳过、`capture` 回写状态 |
| `synthesize` | 主请求；`body`/`query`/`headers` 支持模板，`bodySpread` 等可透传 |
| `response.mode` | `audio` / `json.base64` / `json.url` |
| `listVoices` | 远端讲者列表；`response.list` 是 JSON 路径，`response.map` 逐项映射 |
| `errors` | `byStatus` / `byBody` / `retryable` / `retryAfterMs` |
| `probe` | 只用于 `vitsdebug detect` 与自动识别，**不进请求路径** |

## 3. 表达式（受限 DSL）

语法只有：比较、`&&`/`||`/`!`、数字加法、路径、字符串/数字/布尔/null/对象/数组、过滤器管道。

**过滤器是管道式的，不是函数调用**：

```text
{{ language | lower | default('zh') }}
{{ 'Basic ' | concat(config.username | concat(':', config.password) | base64) }}
{{ (params.type == 'GPT-SOVITS') | if(gptBody, vitsBody) }}
{{ params | omit(['internal']) }}
```

- 布尔真值：`false/null/0/""/空数组/空对象` 为假。
- 比较只做同类型；类型不同返回 `false`。
- 表达式在**加载时编译**，语法错误直接拒绝该文件。
- 长度 ≤2000、嵌套 ≤20、节点 ≤2000；禁止 `eval`、循环、正则、文件、网络。
- 全串只有一个 `{{ }}` 时保留原类型（数字/布尔/对象）；否则拼成字符串。
- body 里整串只有一个 `{{ }}` 且求值为 `null` 时，该键会被丢弃（用于可选字段）。

可选过滤器：`default` `coalesce` `if` `map` `lower` `upper` `trim` `replace` `concat` `join` `split` `pick` `omit` `basename` `dirname` `extname` `urlencode` `base64` `json` `number` `string` `boolean` `truncate`。

## 4. 请求与响应

- `method`：GET/POST/PUT/PATCH/DELETE，默认 POST。
- `bodyType`：`json`（默认）/`form`/`multipart`/`raw`；`files` 用于 multipart 上传。
- `bodySpread` / `querySpread` / `headersSpread`：表达式返回对象，浅合并，显式字段优先。
- `timeout.firstByteMs` / `totalMs`：阶段预算，最终仍受总 deadline 约束。
- 音频容器以**嗅探结果**为准；声明与实际不一致时以实际为准。
- 空响应 → `EMPTY`，可重试一次。

## 5. 错误与重试

错误类：`AUTH` `FORBIDDEN` `NOT_FOUND` `BAD_REQUEST` `RATE_LIMIT` `SERVER` `TIMEOUT` `CONNECT` `CANCELLED` `UNSUPPORTED` `EMPTY` `UNKNOWN`。

默认可重试：`TIMEOUT` `CONNECT` `SERVER` `RATE_LIMIT` `EMPTY`（各 1 次）；`AUTH`/`BAD_REQUEST`/`UNSUPPORTED` 不重试。

## 6. 状态回传（capture / cache）

```json
"prepare": [
  {
    "request": { "method": "GET", "path": "/set_model", "query": { "m": "{{ params.model }}" } },
    "cache": "model:{{ params.model }}",
    "capture": { "currentModel": "$.model" }
  }
]
```

- `capture` 从响应 JSON 取值写入实例状态，后续用 `state.currentModel` 读取。
- 状态每实例一份、内存内、重载即清空；最多 100 键；不落盘、不打印。
- `cache` 成功一次后同键步骤跳过；需要强制刷新时执行 `vitsdebug reload`。

## 7. 代码适配器（可选）

`adapter.js` 是 CJS 模块：

```js
module.exports = {
  protocol: 'svp/1',
  id: 'my-code-tts',
  label: '代码适配器',
  capabilities: { synthesize: true, listVoices: false, formats: ['wav'] },
  create({ instanceId, label, config, host }) {
    return {
      async synthesize(request) {
        // request.text / request.voice.params / request.deadline.signal / request.context.session
        return {
          audio: new Uint8Array([]),
          format: { container: 'wav' },
          sent: false
        }
      }
    }
  }
}
```

- 用户目录的 `.js` **默认不加载**，需在插件配置打开 `allowCodeAdapters`。
- 内置 `presets/*/adapter.js` 随包受信（如 QQ 声聊）。
- 抛错时可带 `errorClass`/`retryable`，运行时自动规范成 `VoiceError`。
- 平台副作用（发消息）通过 `request.context.session` 完成，并返回 `sent: true`。

## 8. 限制与安全

| 项 | 限制 |
| --- | --- |
| 单文件 | ≤1MB |
| prepare 步数 | ≤8 |
| 状态键 | ≤100 |
| 模板长度 | ≤2000 字符 |
| 路径 | 必须位于 adapterDir/presets 内，符号链接越界拒绝 |
| 代码适配器 | 默认关闭；只从受控目录加载 |
| 密钥 | 不写日志；`vitsdebug config` 不打印实例 config |

## 9. 什么时候该提 issue

- 需要循环、递归、正则、签名/加密、WebSocket、任务轮询；
- 厂商协议有非 HTTP 的握手；
- 现有 DSL 无法表达（例如 OAuth 刷新）；
- 发现内置预设的字段映射有误。

提 issue 时附：厂商文档链接、最小请求示例、期望的 `VoiceRequest` → 厂商请求映射。见 `.github/ISSUE_TEMPLATE/adapter-request.yml`。
