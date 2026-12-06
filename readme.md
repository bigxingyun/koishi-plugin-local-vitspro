# koishi-plugin-local-vitspro

[![npm](https://img.shields.io/npm/v/koishi-plugin-local-vitspro)](https://www.npmjs.com/package/koishi-plugin-local-vitspro)
[![downloads](https://img.shields.io/npm/dm/koishi-plugin-local-vitspro)](https://www.npmjs.com/package/koishi-plugin-local-vitspro)
[![license](https://img.shields.io/npm/l/koishi-plugin-local-vitspro)](https://github.com/bigxingyun/koishi-plugin-local-vitspro/blob/main/LICENSE)
[![stars](https://img.shields.io/github/stars/bigxingyun/koishi-plugin-local-vitspro)](https://github.com/bigxingyun/koishi-plugin-local-vitspro)

Koishi 的多后端 TTS 聚合插件。把 vits-simple-api、GPT-SoVITS、GSV API、fish-audio、QQ 声聊收进同一个 `vits` 服务，供 [chatluna](https://github.com/ChatLunaLab/chatluna)、[chatluna-character](https://github.com/ChatLunaLab/chatluna-character) 直接调用。

**0.2.0 起是 SVP/1 分层重构版本**：插件只认一套内部标准协议，厂商差异全部外置到 `presets/` 或你的 `data/local-vitspro/adapters/` 目录。接入一个新 TTS 通常只需要两个文件，不用改插件代码、不用等发版。

- 10 分钟接入教程：[docs/quickstart.md](docs/quickstart.md)
- 适配器完整规范：[docs/adapter-spec.md](docs/adapter-spec.md)
- 0.1.15 迁移：[docs/migration-0.2.md](docs/migration-0.2.md)
- 验收记录：[docs/acceptance-record.md](docs/acceptance-record.md) · [人工清单](docs/acceptance-manual.md) · [自测指南](docs/selftest-guide.md)

## 它解决什么问题

- **长句不被序列化格式切碎**：chatluna 传来的 `<output><message><voice>…</voice></message></output>` 会解包成纯文本，整段合成。
- **超时按真实速度算，且真的会取消**：一个请求一个 Deadline，所有阶段共享预算；超时用 AbortSignal 中断连接，不再「插件还在合成、外层已经打回」。
- **后端抽风快速降级**：排队、重试、滑动窗口熔断、半开租约；失败原因细分到阶段，`vitsdebug why` 能直接看到卡在哪。
- **不再认识厂商字段**：`voice` 只是一个不透明参数档（`params`），模型/情感/参考音频怎么映射由适配器说了算。

## 架构

```text
请求
 │
 ├─ runtime        Koishi 服务 / 指令 / ChatLuna v1 工具 / v2 <voice>
 │
 ├─ engine         Deadline · 排队 · 重试 · 熔断 · 分段 · 音频上限 · Outcome
 │
 ├─ protocol       SVP/1：VoiceRequest / VoiceResult / VoiceError / Reason
 ├─ mapping        声明式请求/响应/讲者/错误映射 + 受限表达式
 ├─ audio          嗅探 · WAV 校验/拼接 · 55s 上限
 │
 ├─ adapters       registry / loader / compiler / 热加载 / 代码适配器
 │
 └─ 文件            presets/（随包只读）  data/local-vitspro/adapters/（你的实例）
```

核心四层（`protocol`、`mapping`、`audio`、`engine`）不依赖 koishi，可单独测试；厂商知识只存在于 `presets/` 与旧配置迁移垫片里。

## 安装

在 Koishi 控制台的「插件市场」搜索 `local-vitspro` 安装，或：

```bash
npm i koishi-plugin-local-vitspro
```

升级：

```bash
npm update koishi-plugin-local-vitspro
```

## 快速开始

### 1. 准备实例目录

插件配置里的 `adapterDir` 默认是 `data/local-vitspro/adapters`（相对 Koishi 工作目录，可用绝对路径）。每个子目录是一个实例：

```text
data/local-vitspro/adapters/
  my-vits/
    adapter.json     # 可选：本地定义（没有就用内置预设）
    config.yml       # 必需：地址、密钥、参数档
```

### 2. 用内置预设

`vits-simple-api` 的 `config.yml`：

```yaml
adapter: vits-simple-api
label: 本地 VITS
enabled: true
config:
  baseUrl: http://127.0.0.1:23456
  apiKey: ${VITS_KEY}        # 支持 ${VAR} / ${VAR:-默认值}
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

保存后自动热加载（`adapterWatch`，默认开，250ms 去抖）。然后：

```text
vitsdebug adapters      # 看实例是否 active
vitsdebug speakers      # 看讲者 key
vitspro -s "本地 VITS/派蒙_ZH" 你好，这是一条测试语音。
```

### 3. 接入没见过的协议

复制 [docs/quickstart.md](docs/quickstart.md) 里的 OpenAI 兼容示例，改 `path`/`body` 即可。多数 HTTP/JSON TTS 不需要写代码；实在表达不了再写 `adapter.js`。

## 内置预设

| 预设 | 说明 |
| --- | --- |
| `vits-simple-api` | VITS / W2V2-VITS / BERT-VITS2 / GPT-SOVITS 讲者统一走 `/voice/*`；可自动拉讲者 |
| `gsv-api` | GSV 工作台 v1 公开 API：角色、情绪、语言由服务端管理 |
| `gpt-sovits-v2` | `api_v2.py`：参考音频 + 底模切换（derive + prepare + cache） |
| `gpt-sovits-v1` | 老版 `api.py`：`refer_wav_path` / `prompt_language` 等 |
| `fish-audio` | Fish Audio 云端，`reference_id` 选音色 |
| `qq-voice` | QQ 声聊（代码适配器，OneBot 群聊，直接发送） |

### GPT-SoVITS v2

推荐用「模型 + 情感」自动派生路径，路径规则写在实例 `config` 里，也能随时改：

```yaml
adapter: gpt-sovits-v2
label: 银狼
config:
  baseUrl: http://127.0.0.1:9880
  sovitsPrefix: SoVITS_weights_v4/
  sovitsSuffix: _e1_s199.pth
  gptPrefix: GPT_weights_v4/
  gptSuffix: -e5.ckpt
  refsPrefix: refs/
voices:
  - name: 银狼-开心
    id: yinlang-happy
    languages: [ZH]
    params:
      model: 银狼
      emotion: 开心
      prompt_text: 今天也要一起玩吗？
      prompt_lang: zh
  - name: 银狼-平静
    id: yinlang-calm
    languages: [ZH]
    params:
      model: 银狼
      emotion: 平静
      prompt_text: 今天也要一起玩吗？
      prompt_lang: zh
```

插件不知道 `model` / `emotion` 是什么，只负责把它们交给预设的 `derive` 拼路径。也可以直接写真路径：

```yaml
params:
  sovits_weights: SoVITS_weights_v4/银狼_e1_s199.pth
  gpt_weights: GPT_weights_v4/银狼-e5.ckpt
  ref_audio_path: refs/银狼/开心.wav
  prompt_text: 今天也要一起玩吗？
  prompt_lang: zh
```

其它参数（`text_split_method`、`top_k`、`temperature`、`seed`、`speed` 等）都放进 `params`，默认值与官方 `api_v2.py` 一致。同一模型会跳过重复切模；换情感只换参考音频、不重切底模。

### GPT-SoVITS v1

```yaml
adapter: gpt-sovits-v1
label: 旧版 GSV
config:
  baseUrl: http://127.0.0.1:9880
voices:
  - name: 丛雨
    languages: [ZH]
    params:
      ref_audio_path: audio/mur001_062.ogg
      prompt_text: ほれ、吾輩の言った通りであろう？
      prompt_lang: ja
      text_lang: zh
```

v1 没有底模切换接口，`gpt_weights` / `sovits_weights` 会被忽略；参数名由预设映射为 `refer_wav_path` / `prompt_language` / `text_language` / `inp_refs`。

### GSV API v1

```yaml
adapter: gsv-api
label: 工作台
config:
  baseUrl: http://127.0.0.1:9880     # 公开 API；9881 是工作台
  apiKey: ''
  authMode: bearer                   # bearer / x-api-key / both
  format: wav                        # wav 可拼接；ogg 只能分条
  language: zh                       # 可选
voices:
  - name: 银狼
    params:
      id: yinlang                    # 必须是角色 id，显示名会 404
      emotion: 平静                   # 可选
```

### fish-audio

```yaml
adapter: fish-audio
label: fish
config:
  apiKey: ${FISH_KEY}
voices:
  - name: 丁真
    params:
      reference_id: ref-123
      format: mp3
      chunk_length: 200
```

### QQ 声聊

```yaml
adapter: qq-voice
label: QQ
voices:
  - name: 派蒙
    params:
      characterId: char-1
```

只支持 OneBot 群聊；适配器直接调用 `send_group_ai_record` 并返回已发送，不会再补发音频。

## 旧配置迁移（0.1.15）

旧 `backends` 数组仍可直接启动：插件会把它编译成内存实例，讲者数量、key（`label/name_LANG`）与 `speaker_id` 顺序保持一致。`backendsFile` 文件模式同样有效。

想落成目录：

```text
vitsdebug migrate            # 预演，列出会生成的实例
vitsdebug migrate --write    # 写入 data/local-vitspro/adapters/<id>/config.yml
```

写出的文件包含密钥，默认权限 `0600`（非 Windows），注意目录权限。迁移后可清空控制台 `backends`；`0.3.0` 会删除垫片。详见 [docs/migration-0.2.md](docs/migration-0.2.md)。

## 指令

| 指令 | 说明 | 权限 |
| --- | --- | --- |
| `vitspro <text>` | 合成语音；`-s` 指定讲者，`-m` 多条，`-c` 拼接 | 1 |
| `vitsbench [backend]` | 长度阶梯测速；`-n` 次数、`-s` 讲者、`-r` 清样本、`-f` 清熔断 | 3 |
| `vitsdebug` | 状态：实例、讲者、并发、熔断 | 3 |
| `vitsdebug on` / `off` | 开启并清熔断 / 临时关闭语音 | 3 |
| `vitsdebug speakers` | 讲者列表（强制刷新） | 3 |
| `vitsdebug reload` | 重载适配器目录并刷新讲者 | 3 |
| `vitsdebug adapters` | 实例状态、来源（preset/local/legacy）、错误 | 3 |
| `vitsdebug config` | 当前生效的关键配置 | 3 |
| `vitsdebug last [n]` | 最近 n 条请求记录 | 3 |
| `vitsdebug why` | 最近一条请求的阶段与降级原因 | 3 |
| `vitsdebug probe [backend]` | 讲者拉取诊断（URL / 状态码 / 耗时 / 错误） | 3 |
| `vitsdebug detect [url]` | 用预设探针识别协议，打印每个请求结果 | 3 |
| `vitsdebug migrate [--write]` | 旧 `backends` 迁移预演 / 落盘 | 3 |
| `vitsdebug text <text>` | 归一化、切片、决策与预算，不发请求 | 3 |
| `vitsdebug reset [backend]` | 清空测速样本与熔断状态 | 3 |

## 与 chatluna 配合

### chatluna v1

插件实现 `@initencounter/vits` 的 `vits` 服务，chatluna / chatluna-character 不需要改动，选 `voice` 或 `mixed-voice` 渲染模式即可。

可选注册工具 `vits_say`（`chatlunaTool.enabled`），让模型主动把某句话变成语音；依赖全部是可选 peer + 动态 import，没装 chatluna 也能正常加载。

### chatluna v2

v2 用 `<voice>` 元素表达语音。插件默认（`chatlunaV2.enabled`）注册处理器：

- `<voice speaker="银狼">…</voice>` 用 `speaker` 属性选讲者，不写用默认讲者；
- 当前讲者列表并入元素提示词；
- 失败或超过 `chatlunaV2.maxChars`（默认 300 字）改发文字；
- `chatlunaV2.order` 默认 100，压过模型自带语音。

在 `chatluna.yml` 的扩展组挂上：

```yaml
- id: local-vitspro
  name: koishi-plugin-local-vitspro
```

## 配置

控制台只显示常用项；完整默认值见 [任务书附录 B](docs/refactor-task-book.md#附录-b默认值总表)，`vitsdebug config` 可查生效值。

| 分组 | 关键项 | 默认 | 说明 |
| --- | --- | --- | --- |
| 适配器 | `adapterDir` | `data/local-vitspro/adapters` | 实例目录 |
| 适配器 | `adapterWatch` | `true` | 目录热加载 |
| 适配器 | `allowCodeAdapters` | `false` | 用户目录 `.js` 代码适配器（有执行风险） |
| 适配器 | `autoDetect.enabled` | `false` | 后台预设探针识别 |
| 预算 | `budget.deadlineMs` | `45000` | 单请求总预算；应小于外层聊天超时 |
| 预算 | `budget.prepareMs` | `10000` | 预处理（切模等）总预算 |
| 预算 | `budget.firstByteMs` | `20000` | 首字节基准；慢后端可调大 |
| 并发 | `queue.maxConcurrent` / `perInstance` | `4` / `2` | `stateful` 实例强制串行 |
| 重试 | `retry.max` | `1` | 额外重试次数 |
| 熔断 | `breaker.failureThreshold` / `cooldownMs` | `3` / `30000` | 滑动窗口 + 半开 |
| 音频 | `audio.maxSeconds` | `55` | 超出默认转文字 |
| 音频 | `audio.oversize` | `text` | 可改 `multi`（分条发送） |
| 文本 | `toolCall.minChars` / `maxChars` | `2` / `300` | 工具路径长度门槛 |
| 文本 | `command.maxTextChars` | `2000` | 指令/服务路径上限 |
| 讲者 | `defaultSpeaker` | 空 | `label/name_LANG`，控制台下拉选择 |
| 降级 | `degrade.tool` | `error` | 工具路径抛 `VitsDegradeError` |
| 降级 | `degrade.service` / `command` | `text` | 服务/指令路径回文字 |

## 常见问题

**有实例但没声音**

```text
vitsdebug adapters     # 实例是否 active、错误是什么
vitsdebug last         # 最近一次 outcome / reason
vitsdebug why          # 卡在哪个阶段
vitsdebug probe        # 讲者拉取失败原因
```

**讲者列表是空的**

- `vitsdebug adapters` 里实例是否 `active`；
- 手动档为空且预设会拉远端时，看 `vitsdebug probe` 的 URL/状态码；
- 后端比 Koishi 启动慢：插件会在后台按 5s 起退避重试，`vitsdebug reload` 可立即重试。

**401 / 403**

检查 `config.apiKey`、`username`/`password`；`${ENV}` 是否注入。`vitsdebug config` 看的是插件配置，不打印实例密钥。

**总是超时**

先把 `budget.firstByteMs` 调到 60000~120000（CPU 跑 GPT-SoVITS 可能更慢），或把 `budget.deadlineMs` 调到小于外层聊天超时；`vitsbench` 可实测后端速度。确认外层（ChatLuna/OneBot）超时没有先打回。

**一句长话变成多条语音**

WAV 参数不一致或超过 `audio.maxSeconds` 且 `oversize=multi`；希望转文字就保持默认 `text`。

**适配器文件写坏了**

`vitsdebug adapters` 会显示错误；单个实例无效不影响其它实例，热加载会保留上一份可用版本（标记 `stale`）。

**想用旧插件的 data/local-vits 目录**

不读取旧路径。用 `vitsdebug migrate --write` 从旧 `backends` 生成，或按示例重配。

## 开发与验收

```bash
npm run typecheck
npm test                 # 全部单元/集成/验收用例
npm run smoke            # 构建后在真实 Koishi Context 跑 18 项
npm run acceptance       # 验收子集，写 docs/acceptance-record.md
npm run pack:check       # 检查 npm 包内容（presets/docs、无 tests/密钥）
```

- 适配器规范：[docs/adapter-spec.md](docs/adapter-spec.md)
- 任务书与设计决策：[docs/refactor-task-book.md](docs/refactor-task-book.md)
- 基线（0.1.15 冻结行为）：[docs/baseline.md](docs/baseline.md)
- 进度与偏差记录：[docs/refactor-progress.md](docs/refactor-progress.md)
- 发布清单（版本、门禁、提交、回滚）：[docs/release-checklist.md](docs/release-checklist.md)

## 来源

本项目改自 [SilverWolfHoney/koishi-plugin-local-vits](https://github.com/SilverWolfHoney/koishi-plugin-local-vits)——它是 [ChatLunaLab/luna-vits](https://github.com/ChatLunaLab/luna-vits) 的本地化改版；多后端抽象、适配器思路与指令设计来自上游，感谢原作者。

## License

[MIT](./LICENSE)
