# local-vitspro 重构任务书（v2）

> 状态：已确认（2026-12-06 按推荐执行）；本阶段**不写实现代码**；不提交、不发布
>
> 基线：`0.1.15` / `2c68fa0` / `src` 共 33 个 TS 文件、6137 行；212 个测试、18 项 smoke
>
> 目标：核心只认标准协议、不认识任何厂商；所有适配（含 5 个内置后端、6 个预设）外置为文件，与用户脚本同一套加载器；映射支持简单自动化与状态回传；超时、打回、默认值统一治理。

| 项 | 内容 |
| --- | --- |
| 重构代号 | SVP（Standard Voice Protocol，暂定名） |
| 目标版本 | `0.2.0` 一次到位（alpha 试跑）；`0.3.0` 移除兼容层 |
| 兼容承诺 | `vits` 服务、`vits_say` 工具、`<voice>` 处理器、现有 5 个后端能力、现有配置可迁移 |
| 明确删除 | `Backend` 厂商联合类型、5 个适配器类、`detect.ts` 硬编码探测、上帝类 `Pipeline`、厂商字段的 Schema |
| 不包含 | 控制台适配器编辑器、云端适配器市场、内置 ffmpeg 二进制 |

> 阅读顺序：§1 问题 → §2/§3 目标与架构 → §4 协议 → §5 适配器与自动化 → §6/§7 超时与打回 → §9 兼容 → §10 排期 → §13 决策 → §14 验收。

**本版相对上一稿的改动**：

- `voice` 明确为「参数档」，`params` 完全不透明；插件不再建模任何厂商字段。
- 所有适配（含 5 个内置后端/6 个预设）改为外置文件，删除 `Backend` 联合、5 个适配器类、`detect.ts`、厂商 Schema。
- 新增 `derive / prepare / capture / cache` 与状态回传，覆盖 GPT-SoVITS「模型=讲者、情感=参考音频、路径回填」这类需求。
- 实例配置改为「一目录一实例、定义与密钥分文件」，控制台只留目录与开关；不再有 `customAdapters` 数组或动态 Schema。
- 音频超 55s 默认转文字，确认保留；所有时间/大小/阈值进默认值总表。
- 发布策略改为 `0.2.0` 一次到位（alpha 试跑），不再发半成品中间版本。

---

## 0. 一页纸结论

1. **厂商参数与插件无关**：`voice.params` 是**不透明参数袋**（opaque bag）。插件不校验、不翻译、不建模 `gpt_weights`、`ref_audio`、`emotion`；只有适配器知道它们是什么。
2. **Voice = 参数档（profile）**：`voice` 不代表「厂商的 speaker」，而是「一组参数的命名集合」。GPT-SoVITS 的模型、参考音频、prompt 都是 profile 的 `params`，插件只负责选中并透传。
3. **所有适配外置**：5 个内置后端（GPT-SoVITS 拆 v1/v2，共 6 个预设）不再编译进 `lib`，改为 `presets/` 下的文件，和用户适配器走**同一个注册表、同一个加载器、同一套契约**；同名用户文件可覆盖预设。
4. **简单自动化**：适配器文件可以声明 `derive`（派生变量，如路径）、`prepare`（按条件执行的前置步骤，如切底模）、`capture`（把响应写回状态）、`cache`（避免重复切模）。不做图灵完备，不做 `eval`。
5. **热加载**：目录监听 + 校验 + 原子替换 + 失败回退；定义（可分享）与实例配置（含密钥）分文件；在途请求用旧实例，坏文件不影响其它适配器。
6. **超时**：一次请求一个 `Deadline`；讲者、探测、切模全部移出请求路径；所有 IO 带 `AbortSignal`；所有数字有默认值、可配置。
7. **打回**：所有「没有音频」的出口统一为 `Outcome + Reason`，每个出口必有一条日志；预期内与故障分开提示。
8. **彻底重构**：不保留双引擎、不保留厂商分支、不保留 `Pipeline` 兼容类；旧 `backends` 配置只保留一个**只做字段搬运**的迁移垫片，`0.3.0` 删除。
9. **验收**：§14 给出 F/N/C/S/D 五组可执行标准与 P0~P5 门禁；不通过不发布。

---

## 1. 为什么重构：现状与根因

### 1.1 代码画像

| 区域 | 文件 | 行数 | 现在做什么 | 主要问题 |
| --- | --- | ---: | --- | --- |
| 编排 | `src/core/pipeline.ts` | 1025 | 讲者、决策、切片、超时、熔断、重试、拼接、发送、诊断全在一个类 | 上帝类；任何改动都要碰它 |
| 适配 | `src/adapters/*.ts` | 1418 | 5 个后端的 URL、鉴权、参数、拉讲者、probe、错误包装 | 每个后端重复 6~8 件事；新增协议改 5 处 |
| 厂商类型 | `src/types.ts` | 266 | 5 个 `Backend` 接口 + `GptSovits2Params` + 讲者字段 | 插件核心知道 `gpt_weights`、`ref_audio` |
| 配置 | `src/config.ts` | 515 | 5 套厂商 Schema + 全部行为配置 | 新协议必须改 Schema 并重新发版 |
| 探测 | `src/core/detect.ts` | 372 | 硬编码 5 种协议的探针与分支 | 5 个串行探针，且跑在请求路径里 |
| 集成 | `service/commands/chatluna` | 767 | vits 服务、3 个指令、v1 工具、v2 处理器 | 与 core 的边界靠约定，不靠类型 |
| 工具 | `core/{split,merge,wav,normalize,length}` | 720 | 文本与 WAV 处理 | 只支持 WAV；无格式探测、时长、缓存 |
| 入口 | `index.ts` | 174 | 装配、文件模式、讲者 schema 同步 | 文件监听与业务混在一起 |

三个结构性问题：

- **厂商语义泄漏进核心**：`Backend` 联合、`gpt_weights`、`reference_id`、`characterId` 这些字段在核心里出现，意味着每接一个协议，核心都要认识新名词。
- **适配没有契约**：`VitsAdapter` 只有 `synthesize/getSpeakers/probe` 三个方法，鉴权、URL 容错、参数白名单、多部分表单、语言归一、底模切换全靠各写各的。
- **核心依赖 Koishi**：`core/pipeline.ts` import `../config`，`config.ts` import `koishi` 的 `Schema`；核心无法脱离 Koishi 单测。

### 1.2 症状一：莫名其妙超时

一次请求的真实链路（当前代码）：

```text
平台 / ChatLuna 外层超时（常见 30~60s）
  │
  ├─ ensureVoices()                    ← 请求路径
  │    ├─ ensureAuto()                 ← 最多 5 个串行探针 × 5s = 25s
  │    └─ 每个后端 getSpeakers()       ← 串行，单后端 10~15s
  │
  ├─ resolveVoiceWithRetry()           ← 解析失败再来一轮完整刷新
  │
  ├─ splitText() + 每段 withTimeout()  ← 冷启动 60s，上限 120s
  │
  ├─ GPT-SoVITS set_weights()          ← 合成前同步切底模，单次最长 30s
  │
  └─ merge / deliver
```

根因清单：

| # | 位置 | 机制 | 后果 |
| --- | --- | --- | --- |
| T1 | `pipeline.ts:266-359` | `loadVoices()` 每次先 `ensureAuto()` 再串行拉讲者 | 请求先付探测与拉取的钱 |
| T2 | `detect.ts:136-235` | 最多 5 个串行探针，每个 5s；失败后 10s 重试 | 自动模式后端挂起时，几乎每个请求都先卡 20~25s |
| T3 | `pipeline.ts:141-150` | `voicesStale` 为真时，超过 5s 冷却就重拉 | 后端没起来 → 每个新请求都重拉 |
| T4 | `pipeline.ts:386-395` | 解析不到讲者时强制 `ensureVoices(true)` | 一次请求可能拉两轮 |
| T5 | `vits-simple-api.ts:240-243`、`gsv-api.ts:51-54` | 拉讲者超时 15s / 10s，且逐个后端串行 | 多后端时线性叠加 |
| T6 | `gpt-sovits2.ts:310-345` | 切底模 `Math.max(timeout, 30000)`，在合成前同步执行 | 首次/换讲者单次最长 30s |
| T7 | `pipeline.ts:728-742` | 无样本时 `coldStart` 60s，上限 120s | 比外层超时还长；外层先失败，插件还在等 |
| T8 | `scheduler.ts:28-51` | `withTimeout` 只做 `Promise.race`，没有统一的 `AbortSignal` | 调用方取消/外层超时不传播，适配器仍可能继续跑；重试叠请求 |
| T9 | `pipeline.ts:600-606` | 测速样本记录墙钟时间（含排队、建连）；`bumpPenalty` 再 ×1.3（上限 2） | 估算偏大且被超时放大，长句越来越容易超时 |
| T10 | 全局 | 没有请求级 deadline，也没有请求日志 | 只能看到「超时」，不知道卡在哪一段 |

> 最小复现（自动配置 + 后端挂起）：`auto.enabled=true`、后端不响应 TCP。第 1 个请求付 25s 探测；10s 后缓存失效，第 2 个请求再付 25s。用户侧表现为「有时秒回文字，有时卡半分钟然后超时」。

### 1.3 症状二：莫名其妙打回

这里把「打回」定义为：**没有产出音频，请求被提前结束**（转文字 / 抛错 / 静默丢弃）。当前有 10 多条出口，行为不统一。另一类「打回」是平台/编码拒收（satori `Invalid content`、QQ 风控），归入 `DELIVERY_FAILED`，由音频与交付层处理。

| 出口 | 位置 | 触发 | 现状 |
| --- | --- | --- | --- |
| 计划降级 | `plan.ts:26-49` | 空文本、工具路径 <2 或 >300 字、指令 >2000 字 | 静默转文字 |
| 时长降级 | `pipeline.ts:512-517` | 估算时长 > 55s（约 305 字） | 长指令一律转文字，与「支持长文本切片」自相矛盾 |
| 无讲者 | `pipeline.ts:508-510` | 讲者列表为空 | 转文字/抛错，原因只在 debug 日志 |
| 手动关闭 | `pipeline.ts:504-506` | `vitsdebug off` | 转文字 |
| 熔断开闸 | `breaker.ts:136-141` | 401/403 一次即 `permanent` | 改好配置也一直打回，必须 `vitsdebug on` |
| 熔断计数 | `breaker.ts:132-147` | `BAD_REQUEST` 也 `failures += 1`，只是不当场开闸 | 下一次网络抖动立即开闸 |
| 半开租约 | `breaker.ts:99-111` | `probing=true` 后没有租约超时 | 异常路径没记录就永远 `PROBING` |
| 半开多探针 | `pipeline.ts:529` | `check.probe` 传给所有分段 | 多段同时当探针，成功/失败语义互相覆盖 |
| 分段全失败 | `pipeline.ts:539-549` | 所有段都失败 | 抛错或转文字 |
| 全有或全无 | `pipeline.ts:551-556` | `partialPolicy=all-or-nothing` 时任意一段失败 | 其余成功也整条打回 |
| ChatLuna v2 | `chatluna/voice.ts` | 超过 `maxChars=300` | 直接 `h.text`，无日志 |
| 工具路径 | `chatluna/tool.ts` + `degrade` | `degrade.tool=error` 默认 | 抛 `VitsDegradeError`，由调用方兜底 |
| 来源嗅探 | `pipeline.ts:972-980` | 输入里有标记就判定为 `tool` | 猜错来源 → 套错阈值 → 误打回 |
| 提示节流 | `notice.ts` | 同原因 10 分钟一次；tool 路径默认抛错，提示可能被调用方吞掉 | 用户看不到任何解释 |

结论：**不是某一个 bug，而是「决策、失败、提示」三件事没有统一模型**。同一个「转文字」可能来自 8 个地方，每个地方的日志、提示、可恢复性都不同。

### 1.4 结构债

- **枚举五处同步**：`types.ts` 的 `Backend` 联合、`config.ts` 的 `backendSchema`、`adapters/index.ts` 的 `AdapterMap`、`core/detect.ts` 的 `DetectKind` 与 `buildAutoBackend` 分支、`package.json` 的后端描述。新增协议必须同时改。
- **适配器带状态**：GPT-SoVITS 的 `weights` Map 在适配器实例里，实例又由 `Pipeline` 构造；插件重载后状态丢失，底模会重切。
- **探测是硬编码分支**：`detect.ts` 认识 5 种协议，新增协议必须改核心；探测还是串行、跑在请求路径里。
- **音频层太薄**：只有 `mergeWavs`。mp3/ogg 只能分条发；没有格式探测、时长、采样率、损坏检测、缓存。
- **可观测性缺失**：`logger.debug` 是主要证据，生产环境通常看不到；`vitsdebug` 只能看当前状态，看不到「上一请求发生了什么」。
- **测试偏单元**：212 个用例覆盖纯函数，但超时、取消、熔断时序、热加载、真实 HTTP 形状缺少契约测试。

### 1.5 重构边界

**做**：

- 标准协议与四向映射；厂商参数完全不透明；适配器可声明简单自动化与状态回传。
- 所有适配（含 5 个内置后端、6 个预设）外置为文件，统一加载、统一热加载、可覆盖。
- Deadline/取消/重试/排队/熔断/Outcome 的统一编排。
- 音频格式探测、校验、拼接策略、时长保护；可选转码。
- 旧配置一次性迁移，功能不丢。

**不做**：

- 核心不再 import 任何厂商相关类型/字段/分支；`src` 里 grep 不到 `gpt_weights`、`reference_id`、`characterId`。
- 不做双引擎、不做 `Pipeline` 兼容类、不做厂商 Schema 的平滑过渡（迁移垫片除外）。
- 不做 WebUI 适配器编辑器；实例配置用 YAML，控制台只留路径与开关。
- 不内置 ffmpeg 二进制；不做适配器市场/远程下载。
- 不重写 ChatLuna v1 工具协议；不接管 ChatLuna v2 的 `说` 指令。

---

## 2. 目标与验收指标

| 编号 | 目标 | 可验证标准 |
| --- | --- | --- |
| G1 | 新协议零发版接入 | 新增一个 HTTP TTS：新建 1 个适配器目录（定义 + 实例 YAML），不写 TS，热加载 ≤1s 生效 |
| G2 | 复杂协议可接入 | 语法覆盖不了的协议：写代码适配器，或按模板提 issue；核心不为其加分支 |
| G3 | 请求路径零远端拉取 | 稳态请求中 `listVoices`、探测、切底模的调用次数为 0；冷启动/换档允许一次 `prepare`，且受 `prepare` 预算；缓存未命中时后台刷新 |
| G4 | 预算内返回 | 模拟后端 hang 30s、`deadline=8s`：8s±0.5s 内返回文字/错误，reason=`DEADLINE`，底层连接被 abort |
| G5 | 取消可传播 | Fake HTTP 断言：超时/调用方取消后，请求收到 `AbortSignal`，连接关闭 |
| G6 | 打回可解释 | 任意非音频结果 100% 带 `reason`；`vitsdebug last` 有阶段耗时；预期内原因不触发故障提示 |
| G7 | 音频格式无关 | WAV 拼接保持；mp3/ogg 多条发送；声明格式与实际不符时以嗅探为准并告警 |
| G8 | 彻底解耦 | `src/protocol`、`src/mapping`、`src/audio`、`src/engine`、`src/adapters` 0 个 `koishi` import；`src` 0 个厂商字段名 |
| G9 | 不回退 | 现有 212 条行为用例全部保留或等价迁移（最终 ≥212）；18 smoke 全过；5 个后端能力 parity；golden 请求逐字段一致（允许新增可选字段） |
| G10 | 配置可迁移 | 0.1.15 的 `backends` 原样启动，自动转换，讲者不丢；`vitsdebug migrate` 可写出新配置 |
| G11 | 内置同一加载器 | 删除 `src/adapters/*.ts` 与 `detect.ts` 后，5 个内置后端仍可用；预设可被用户同名覆盖 |
| G12 | 默认值齐全 | 所有时间/大小/并发/阈值都有默认值与配置项；附录 B 与 Schema 一致，无散落 magic number |

**效率目标（非功能）**：

- 请求路径上的网络调用只保留「合成」本身；讲者、探测、底模状态全部读内存快照。
- 适配器映射在加载时预编译；单次请求映射开销 < 1ms（不含 IO）。
- 讲者解析 O(1)（key → entry Map），不再每次线性 `find`。
- 音频拼接 O(n)，不为拼接复制整段多次。
- 全局/每实例并发与队列有上限，慢后端不会拖垮事件循环与内存。
- 启动时不构建 5 套厂商 Schema、不注册 5 个适配器类；只解析被启用的实例文件。

**默认值原则**：

1. 每个数字都有配置项与默认值；默认值写在 `defaults.ts` / Schema 里，业务代码不出现裸数字。
2. 默认值按「本地 TTS 常见部署」取值，宁可保守；用户不满意直接改。
3. 控制台只暴露常用项，其余收进「高级」折叠组；`vitsdebug config` 打印全部生效值。

---

## 3. 目标架构

### 3.1 分层与依赖规则

```mermaid
flowchart TB
  subgraph L4["平台集成层 runtime"]
    K["Koishi Service / Commands"]
    C1["ChatLuna v1 tool"]
    C2["ChatLuna v2 voice"]
  end
  subgraph L3["编排层 engine"]
    O["Orchestrator"]
    P["Plan / Split"]
    B["Budget / Retry / Breaker / Queue"]
    OBS["Request Log / Outcome"]
  end
  subgraph L2["能力层"]
    PR["Protocol SVP/1"]
    MP["Mapping Engine"]
    AU["Audio Processor"]
  end
  subgraph L1["适配运行时 adapters"]
    REG["Registry / Loader / Compiler"]
    HOST["Adapter Host"]
  end
  subgraph L0["适配文件"]
    PRE["presets/（内置，随包）"]
    USR["adapterDir/（用户）"]
    COD["*.adapter.js（代码适配器）"]
  end
  subgraph T["传输"]
    H["HTTP + AbortSignal"]
    S["Session side-effect"]
  end

  K --> O
  C1 --> O
  C2 --> O
  O --> P
  O --> B
  O --> OBS
  O --> REG
  REG --> PRE
  REG --> USR
  REG --> COD
  REG --> MP
  MP --> PR
  O --> AU
  MP --> H
  COD --> H
  COD --> S
```

依赖规则（CI 可检查）：

1. `protocol` 只依赖 Node 标准库；不依赖任何层。
2. `mapping`、`audio` 只依赖 `protocol` 与 Node 标准库；`engine` 可依赖 `protocol/mapping/audio`。
3. `protocol`、`mapping`、`audio`、`engine`、`adapters` **禁止 import `koishi`**。
4. 适配文件（数据或代码）只依赖 `protocol` 与宿主注入的 `AdapterHost`，禁止 import 插件内部实现。
5. 传输（HTTP、session 发送）通过接口注入，便于测试与替换。
6. 核心不出现厂商名/字段名；厂商知识只存在于 `presets/` 与用户文件。

### 3.2 目录草案

```text
src/
  protocol/                 # SVP/1：类型、常量、校验、错误
    types.ts
    validate.ts
  mapping/                  # 四向映射
    expression.ts           # 受限表达式（解析 + 求值）
    template.ts             # {{ }} 模板
    request.ts              # 请求构造
    response.ts             # 响应解析（audio / base64 / url）
    voices.ts               # 讲者映射
    errors.ts               # 错误映射
    state.ts                # capture / cache
  audio/                    # 音频层（与协议无关）
    sniff.ts
    wav.ts
    compose.ts
    limits.ts
    transcode.ts            # 可选 ffmpeg
    cache.ts                # 可选缓存
  engine/                   # 编排
    orchestrator.ts
    plan.ts
    split.ts
    budget.ts
    retry.ts
    queue.ts
    breaker.ts
    estimator.ts
    outcome.ts
    request-log.ts
  adapters/                 # 只放运行时，不放任何厂商实现
    registry.ts
    loader.ts
    compiler.ts             # 声明式 -> VoiceAdapter
    host.ts
    code-adapter.ts
  runtime/                  # Koishi 集成
    plugin.ts
    config.ts
    service.ts
    commands/
    chatluna/
    observability/
  index.ts

presets/                    # 随 npm 包发布（package.json files）
  vits-simple-api/
    adapter.json
    README.md
    config.example.yml
  gsv-api/
  fish-audio/
  gpt-sovits-v2/
  gpt-sovits-v1/
  qq-voice/
    adapter.js
    README.md

data/local-vitspro/adapters/   # 用户目录（默认值）
  my-vits/
    adapter.json               # 可选：本地定义（覆盖预设）
    config.yml                 # 实例：地址、密钥、voices
```

`package.json` 的 `files` 必须包含 `presets`；预设是运行时数据，不参与 TS 构建。

### 3.3 一次请求的生命周期

```mermaid
sequenceDiagram
  participant U as 调用方
  participant S as VitsProService
  participant O as Orchestrator
  participant R as Registry
  participant A as Adapter
  participant H as HTTP
  participant AU as Audio

  U->>S: say / predict / voice handler
  S->>O: synthesize(VoiceRequest)
  O->>R: resolveVoice (缓存，0 次远端)
  R-->>O: VoiceEntry
  O->>O: normalize / plan / split
  O->>A: prepare(req)        // derive + prepare 步骤，每请求一次
  A->>H: prepare request(s)
  H-->>A: ok
  A-->>O: ready
  loop 每个分段（受 deadline 约束）
    O->>O: queue.acquire
    O->>A: synthesize(segmentReq)
    A->>A: buildRequest
    A->>H: request(signal)
    H-->>A: bytes
    A->>AU: sniff / validate
    AU-->>A: AudioAsset
    A-->>O: VoiceResult
  end
  O->>AU: compose / limits
  AU-->>O: AudioAsset | multi
  O-->>S: Outcome(audio | text | partial | error)
  S-->>U: h(...)
```

关键变化：**讲者解析、自动探测、底模切换不在主链路**。它们由后台预热与 `stale-while-revalidate` 完成；请求只读快照。

### 3.4 核心接口（草图）

```ts
// protocol/types.ts
export interface VoiceRequest {
  protocol: 'svp/1'
  id: string
  text: string
  /** voice = 参数档；params 对插件完全不透明 */
  voice?: { id?: string; name?: string; params: JsonObject }
  language?: string
  style?: string
  speed?: number
  format?: { container?: string; sampleRate?: number; channels?: number }
  deadline: Deadline
  context: {
    source: 'tool' | 'service' | 'command'
    platform?: string
    session?: unknown
  }
  extras?: JsonObject
}

export interface VoiceResult {
  audio: Uint8Array
  format: AudioFormat
  /** 适配器已自行发送（QQ 声聊），上层不要再发 */
  sent?: boolean
  meta?: {
    provider: string
    voiceId?: string
    model?: string
    durationMs?: number
    sampleRate?: number
    channels?: number
    raw?: unknown
  }
}

export interface Deadline {
  at: number
  signal: AbortSignal
  reason?: 'deadline' | 'caller' | 'dispose'
  remaining(now?: number): number
}
```

```ts
// 适配器统一契约（声明式编译产物 / 代码适配器实例）
// host 在构造时注入，调用方法不再传
export interface VoiceAdapter {
  readonly id: string            // 实例 id（目录名，日志/熔断用）
  readonly definitionId: string  // 定义 id（preset / 本地 adapter.json）
  readonly label: string
  readonly capabilities: Capabilities
  synthesize(req: VoiceRequest): Promise<VoiceResult>
  listVoices?(): Promise<VoiceDescriptor[]>
  prepare?(req: VoiceRequest): Promise<void>
  dispose?(): Promise<void>
}
```

---

## 4. 标准协议 SVP/1

### 4.1 设计原则

1. **只描述意图，不描述厂商字段**：`text / voice / language / style / speed / format / deadline` 是共性；厂商私有参数一律进 `voice.params`，插件原样携带。
2. **参数不透明**：插件不校验 `params` 的类型、不枚举允许的键、不做默认值注入；校验由适配器声明 `requires` 完成。
3. **响应自描述**：音频必须带容器、采样率、声道、时长；禁止让上层猜。
4. **单位统一**：毫秒、字节、UTF-8；语言用大写短码（`ZH/EN/JA/...`），与现有讲者 key 对齐。
5. **可版本化**：文件与请求都带 `protocol: "svp/1"`；不兼容变更升 `svp/2`。
6. **可失败**：错误可分类、可判断是否可重试、可带厂商原始信息（截断、脱敏）。
7. **不新增对外端点**：SVP 先是插件与适配器之间的内部契约；要让别的插件直接说 SVP，是后续可选功能，不进本次范围。

### 4.2 核心概念：Voice = 参数档（profile）

这是本次重构最重要的概念变化：

- 在旧模型里，`speaker` 默认等于「厂商的讲者 id」。GPT-SoVITS 没有这个字段，只能硬塞 `gpt_weights`、`sovits_weights`、`ref_audio_path`，于是核心被迫认识这些字段。
- 在新模型里，`voice` 只是一个**命名参数档**：
  - `id` / `name` 用于选择与展示；
  - `params` 是任意 JSON，含义完全由适配器决定；
  - `languages` 用于生成讲者 key（`label/name_LANG`），不参与厂商语义。

同一个协议下，用户可以定义多个档：

```yaml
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

适配器自己决定 `model` 拼成哪个模型路径、`emotion` 对应哪段参考音频。插件全程不知道「模型」「情感」「参考音频」是什么。

### 4.3 对象模型

**VoiceRequest**

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `protocol` | `"svp/1"` | 是 | 协议版本 |
| `id` | string | 是 | 请求 id，用于日志与幂等 |
| `text` | string | 是 | 已归一化的纯文本 |
| `voice.id` | string | 否 | 参数档 id（优先） |
| `voice.name` | string | 否 | 参数档显示名（id 缺失时用） |
| `voice.params` | object | 否 | **不透明参数袋**，原样透传 |
| `language` | string | 否 | `ZH/EN/JA/...` |
| `style` | string | 否 | 通用风格提示；适配器可忽略，也可映射到 `params` |
| `speed` | number | 否 | 1.0 为正常；适配器可忽略 |
| `format` | object | 否 | 期望容器/采样率/声道；适配器可忽略 |
| `deadline` | Deadline | 是 | 绝对截止时间 + 取消信号 |
| `context` | object | 是 | 来源、平台、session（代码适配器用） |
| `extras` | object | 否 | 调用方扩展，不进标准语义 |

**VoiceResult**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `audio` | `Uint8Array` | 音频字节（流式后续用 `AsyncIterable`，v1 先缓冲） |
| `format.container` | `wav/mp3/ogg/flac/pcm/silk/unknown` | 实际容器（嗅探结果，不是声明） |
| `format.sampleRate` | number | Hz，未知可空 |
| `format.channels` | number | 1/2，未知可空 |
| `format.durationMs` | number | 时长，未知可空 |
| `sent` | boolean | `true` 表示适配器已自行发送，上层不要再发 |
| `meta.provider` | string | 实例 id |
| `meta.voiceId` | string | 实际使用的参数档 id |
| `meta.raw` | object | 厂商响应摘要（脱敏、截断） |

**VoiceDescriptor**

```ts
interface VoiceDescriptor {
  id: string
  name: string
  displayName?: string
  languages: string[]        // ['ZH','EN']
  styles?: string[]
  gender?: 'male' | 'female' | 'neutral'
  sampleUrl?: string
  /** 不透明参数，回填到后续请求的 voice.params */
  params?: JsonObject
  raw?: unknown
}
```

**Capabilities**

```ts
interface Capabilities {
  synthesize: true
  listVoices: boolean
  streaming?: boolean
  ssml?: boolean
  speed?: boolean
  style?: boolean
  referenceAudio?: boolean
  formats: string[]          // ['wav','mp3']
  maxChars?: number
  /** true = 有服务端状态（如切底模），prepare 与全部分段需实例级串行 */
  stateful?: boolean
  delivery?: 'return' | 'session'   // session = 适配器自行发送
}
```

**VoiceError**

```ts
type ErrorClass =
  | 'AUTH' | 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST'
  | 'RATE_LIMIT' | 'SERVER' | 'TIMEOUT' | 'CONNECT'
  | 'CANCELLED' | 'UNSUPPORTED' | 'EMPTY' | 'UNKNOWN'

class VoiceError extends Error {
  errorClass: ErrorClass
  retryable: boolean
  retryAfterMs?: number
  status?: number
  provider?: { id: string; status?: number; body?: string }
  hint?: string
}
```

### 4.4 四向映射 + 状态回传

| 方向 | 输入 | 输出 | 声明式位置 | 代码钩子 |
| --- | --- | --- | --- | --- |
| 请求 | `VoiceRequest` | 厂商 HTTP 请求 | `synthesize.*`、`prepare[].request` | `synthesize()` |
| 响应 | 厂商响应体 | `VoiceResult` | `synthesize.response` | 返回值 |
| 讲者 | 厂商列表 | `VoiceDescriptor[]` | `listVoices.response` | `listVoices()` |
| 错误 | 状态码/响应体 | `VoiceError` | `errors` | `mapError()` |

**状态回传（capture）** 是第五个机制，不是第五个方向：

- `prepare[]` / `synthesize` / `listVoices` 可以把响应里的值 `capture` 到适配器状态；
- 后续表达式用 `state.*` 读取；
- 典型用途：切底模后记住「已加载的模型路径」，下次跳过；或厂商返回临时 token，后续请求带上。
- 状态是**每实例、内存内**的，重载后清空；最多 100 个键；不落盘、不打印。

「正向反向」不是口号：讲者列表映射出的 `VoiceDescriptor.params` 会合并进后续请求的 `voice.params`；`capture` 把响应里的路径/token 带回去。这样厂商的「模型 id / 参考音频 / 情绪」等字段不需要插件认识。

### 4.5 现有 5 个后端 → 6 个预设映射

| 后端 | 现有字段 | 新预设 | 参数档示例 | 实现 |
| --- | --- | --- | --- | --- |
| vits-simple-api | `id`、`type`、`noise`、`length`、`reference_audio` | `vits-simple-api` | `params: { type: BERT-VITS2, noise: 0.6 }` | 声明式（`map/pick/if` 处理类型差异；字段校验太严时保留代码预设） |
| GPT-SoVITS v2 | `gpt_weights`、`sovits_weights`、`ref_audio_path`、`prompt_text` | `gpt-sovits-v2` | `params: { model, emotion, prompt_text }` | 声明式（derive + prepare） |
| GPT-SoVITS v1 | `refer_wav_path`、`prompt_text`、`cut_punc` | `gpt-sovits-v1` | 同上 | 声明式（单独预设） |
| gsv-api | `id`、`emotion`、`format`、`language` | `gsv-api` | `params: { id, emotion }` | 声明式 |
| fish-audio | `reference_id`、`format`、`chunk_length` | `fish-audio` | `params: { reference_id }` | 声明式 |
| qq-voice | `characterId` + `session.onebot` | `qq-voice` | `params: { characterId }` | 代码式（副作用） |

结论：5 个后端能力全部保留（GPT-SoVITS 拆 v1/v2，共 6 个预设）；适配实现从 `src/adapters/*.ts` 迁到 `presets/`，核心不再有任何厂商分支。拆开的好处是每个预设只描述一种协议，不需要在一个文件里做复杂分支。

### 4.6 协议版本策略

- 文件里 `"protocol": "svp/1"`；加载时校验主版本，未知版本拒绝并提示。
- `svp/1` 内只做向后兼容的字段新增；删除/改语义升 `svp/2`。
- 内置预设与用户适配器共用同一套校验器与一致性测试。

---

## 5. 适配器体系

### 5.1 三个概念：定义、实例、预设

| 概念 | 文件 | 作用 | 是否可分享 |
| --- | --- | --- | --- |
| **定义** definition | `adapter.json` / `adapter.js` | 协议映射、自动化逻辑、能力声明 | 可以（不含密钥） |
| **实例** instance | `config.yml` | 地址、鉴权、启用开关、参数档、超时覆盖 | 不建议（含密钥） |
| **预设** preset | `presets/<id>/adapter.json` | 随插件发布的内置定义 | 随包只读 |

- 一个定义可以被多个实例复用（同一个协议接两个后端）。
- 实例目录名就是实例 id；定义 id 写在 `config.yml` 的 `adapter` 字段，或本地 `adapter.json` 的 `id`。
- 用户放一个与预设同名的目录 + 本地 `adapter.json`，即可覆盖预设定义。
- 没有 `customAdapters` 数组、没有每适配器的动态 Schema；控制台只配置目录与开关。

### 5.2 目录与实例

```text
presets/gpt-sovits-v2/adapter.json          # 随包，只读
presets/gpt-sovits-v2/config.example.yml    # 示例

data/local-vitspro/adapters/
  gpt-yinlang/
    adapter.json        # 可选：本地定义；没有就用预设
    config.yml          # 必需：实例
  my-openai/
    adapter.json        # 新协议：本地定义
    config.yml
```

`config.yml`：

```yaml
adapter: gpt-sovits-v2      # 定义 id；本地 adapter.json 存在时可省略
label: 本地 GPT-SoVITS
enabled: true
config:
  baseUrl: http://127.0.0.1:9880
  apiKey: ${GPT_SOVITS_KEY}   # 环境变量替换；不写也行
voices:
  - name: 银狼-开心
    id: yinlang-happy
    languages: [ZH]
    params:
      model: 银狼
      emotion: 开心
      prompt_text: 今天也要一起玩吗？
      prompt_lang: zh
timeouts:
  prepareMs: 10000
  firstByteMs: 30000
```

规则：

- 目录名（实例 id）唯一；同一目录内 `adapter.json` 与 `config.yml` 必须匹配：若两处都写了 id，必须一致，否则实例 `invalid`。
- `config` 是自由对象，插件不校验字段；适配器可在 `requires` 里声明必需键。
- `voices` 与预设/远端的讲者合并：实例优先，预设默认值补充，远端列表补充；`params` 浅合并，同键后者覆盖。
- 本地 `adapter.json` 只覆盖**该实例**；要覆盖某个预设的全局定义，建一个与预设同名的目录。
- `timeouts` 可覆盖全局阶段预算，但不能超过总 deadline。
- 没有 `config.yml` 的目录不启用；没有 `adapter` 且没有本地 `adapter.json` 的目录报错。
- 预设在 `presets/` 只读；升级包不会覆盖用户目录。
- 环境变量替换 `${VAR}` / `${VAR:-default}` 对 `config.yml` 与 `adapter.json` 的字符串都生效。

### 5.3 声明式规范（GPT-SoVITS 示例）

下面这个文件完整表达用户说的场景：**没有 speaker，模型就是「讲者」，情感是参考音频；路径由自动化逻辑拼出来，再带回后端**。

```json
{
  "protocol": "svp/1",
  "id": "gpt-sovits-v2",
  "label": "GPT-SoVITS v2",
  "capabilities": {
    "synthesize": true,
    "listVoices": false,
    "formats": ["wav"],
    "maxChars": 500,
    "stateful": true,
    "delivery": "return"
  },
  "connection": {
    "baseUrl": "{{ config.baseUrl }}",
    "auth": { "type": "none" }
  },
  "profile": {
    "derive": {
      "gpt_weights": "GPT_weights_v4/{{ params.model }}-e5.ckpt",
      "sovits_weights": "SoVITS_weights_v4/{{ params.model }}_e1_s199.pth",
      "ref_audio": "refs/{{ params.model }}/{{ params.emotion }}.wav"
    }
  },
  "prepare": [
    {
      "when": "{{ derived.sovits_weights }}",
      "cache": "sovits:{{ derived.sovits_weights }}",
      "request": {
        "method": "GET",
        "path": "/set_sovits_weights",
        "query": { "weights_path": "{{ derived.sovits_weights }}" }
      }
    },
    {
      "when": "{{ derived.gpt_weights }}",
      "cache": "gpt:{{ derived.gpt_weights }}",
      "request": {
        "method": "GET",
        "path": "/set_gpt_weights",
        "query": { "weights_path": "{{ derived.gpt_weights }}" }
      }
    }
  ],
  "synthesize": {
    "method": "POST",
    "path": "/tts",
    "headers": { "Content-Type": "application/json" },
    "body": {
      "text": "{{ text }}",
      "text_lang": "{{ language | lower | default('zh') }}",
      "ref_audio_path": "{{ derived.ref_audio }}",
      "prompt_text": "{{ params.prompt_text | default('') }}",
      "prompt_lang": "{{ params.prompt_lang | lower | default('zh') }}",
      "media_type": "wav",
      "streaming_mode": false
    },
    "response": { "mode": "audio" },
    "timeout": { "firstByteMs": 30000 }
  },
  "voices": {
    "source": "manual",
    "defaults": [
      {
        "name": "银狼",
        "id": "yinlang",
        "languages": ["ZH"],
        "params": {
          "model": "银狼",
          "emotion": "开心",
          "prompt_text": "今天也要一起玩吗？",
          "prompt_lang": "zh"
        }
      }
    ]
  },
  "errors": {
    "byStatus": {
      "401": "AUTH",
      "403": "AUTH",
      "404": "BAD_REQUEST",
      "429": "RATE_LIMIT",
      "5xx": "SERVER"
    },
    "retryable": ["TIMEOUT", "CONNECT", "SERVER", "RATE_LIMIT"]
  }
}
```

执行顺序：

1. 选中 `voice`，合并 `params`（预设默认值 < 实例 voices < 选中档 < 请求 extras）。
2. 计算 `profile.derive`：`derived.gpt_weights`、`derived.ref_audio` 等。
3. 顺序执行 `prepare`：`when` 为真才发；`cache` 命中则跳过；失败即中止。
4. 执行 `synthesize`：body 里的 `{{ derived.* }}` 就是「带回去的路径」。
5. 可选 `capture` 把响应写进 `state`，供下次使用。

> 这个例子里，插件完全不知道 `model` / `emotion` / `prompt_text` 是什么。它只做三件事：把选中的 `params` 交给 `derive`、按 `prepare` 发请求、把 `derive` 结果填进 `synthesize`。换一个协议，只是换 `derive` 和 request，不需要改插件。这正是「没有 speaker 的协议」也能接入的原因：**参数档 + 派生 + 前置步骤 + 状态回传**，而不是给核心加厂商字段。

**请求构造**

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `method` | GET/POST/PUT | 默认 POST |
| `path` | 模板字符串 | 与 `connection.baseUrl` 拼接；支持 `{{ }}` |
| `query` | 对象 | GET 查询参数 |
| `headers` | 对象 | 与 `connection.headers` 合并，后者优先 |
| `body` | 对象 | 按 `bodyType` 序列化 |
| `bodySpread` | 表达式（返回对象） | 合并进 body，显式字段优先；用于透传厂商参数 |
| `querySpread` | 表达式（返回对象） | 合并进 query |
| `headersSpread` | 表达式（返回对象） | 合并进 headers |
| `bodyType` | `json` / `form` / `multipart` / `raw` | 默认 json |
| `files` | 数组 | multipart 文件：`{ field, path, filename?, contentType? }` |
| `timeout` | 对象 | 阶段超时，最终受总 deadline 约束 |

> 参数合并是**浅合并**：`params`、`bodySpread`、显式字段按顺序覆盖，同键后者优先。需要剔除键用 `pick` / `omit`，例如 `{{ params | omit(['type']) }}`。

**连接与鉴权**

| `auth.type` | 字段 | 说明 |
| --- | --- | --- |
| `none` | — | 不鉴权 |
| `bearer` | `token` | `Authorization: Bearer <token>` |
| `x-api-key` | `key`、`header?` | 默认 `X-API-KEY`，可改头名 |
| `basic` | `username`、`password` | HTTP Basic |
| `header` | `name`、`value` | 任意自定义头（如签名） |
| `query` | `name`、`value` | 查询参数（少数厂商） |

- `connection.headers` 与请求级 `headers` 合并，请求级优先。
- `requires: ["baseUrl"]` 可在加载时检查实例 `config` 的必需键；缺失则实例 `invalid`，不影响其它实例。
- `capabilities.maxChars` 是实例级文本上限；引擎取 `min(全局上限, 该值)`。

**自动探测（可选）**

```json
{
  "probe": {
    "requests": [
      { "method": "GET", "path": "/openapi.json", "expectStatus": [200], "bodyContains": "\"/tts\"" }
    ],
    "score": 50
  }
}
```

`probe` 只用于 `autoDetect` 与 `vitsdebug detect`：后台并行执行，每个请求 ≤1.5s，按 `score` 与命中数排序；**永不进入请求路径**。

**响应模式**

| `response.mode` | 含义 | 额外字段 |
| --- | --- | --- |
| `audio` | 响应体就是音频字节 | `contentType?` |
| `json.base64` | JSON 字段是 base64 | `audioField` |
| `json.url` | JSON 字段是音频 URL，需要再下载 | `urlField`、`download.auth` |
| `task` | 提交任务 + 轮询（v1.1，先不做） | `poll.*` |

**讲者列表**

| 字段 | 说明 |
| --- | --- |
| `voices.source` | `manual` / `remote` / `both` |
| `voices.defaults` | 手动默认档（`VoiceDescriptor` 子集） |
| `listVoices.method/path/query/headers` | 远端请求，同请求构造 |
| `listVoices.response.list` | 列表路径，如 `$.data` |
| `listVoices.response.map` | 字段映射，支持 `params` 子对象 |
| `listVoices.response.capture` | 把全局值写进状态，如默认模型 |

**错误映射**

- `byStatus`：精确码 + `4xx`/`5xx` 通配。
- `byBody`：`[{ "contains": "quota", "class": "RATE_LIMIT" }]`，按顺序匹配，字符串包含（v1 不上正则）。
- `retryable`：覆盖默认可重试集合。
- `retryAfterMs`：可从 `Retry-After` 头读取，或固定值。

**最简 HTTP 适配器**（OpenAI 兼容）只需这么多：

```json
{
  "protocol": "svp/1",
  "id": "openai-speech",
  "label": "OpenAI 兼容 TTS",
  "capabilities": { "synthesize": true, "listVoices": false, "formats": ["mp3", "wav"] },
  "connection": {
    "baseUrl": "{{ config.baseUrl | default('http://127.0.0.1:8000') }}",
    "auth": { "type": "bearer", "token": "{{ config.apiKey }}" }
  },
  "synthesize": {
    "method": "POST",
    "path": "/v1/audio/speech",
    "body": {
      "model": "{{ config.model | default('tts-1') }}",
      "input": "{{ text }}",
      "voice": "{{ voice.id | default('alloy') }}",
      "speed": "{{ speed | default(1) }}",
      "response_format": "{{ format.container | default('mp3') }}"
    },
    "response": { "mode": "audio" }
  },
  "errors": { "retryable": ["TIMEOUT", "CONNECT", "SERVER", "RATE_LIMIT"] }
}
```

### 5.4 简单自动化：derive / prepare / capture / cache

| 能力 | 声明位置 | 说明 |
| --- | --- | --- |
| 派生变量 | `profile.derive` | 从 `params/config/state` 计算路径、模型名、查询参数 |
| 条件 | `when` | 表达式为真才执行；没有 `else`，需要分支就拆预设或写代码适配器 |
| 顺序步骤 | `prepare[]` | 最多 8 步；每步一个请求；前一步失败即中止 |
| 缓存 | `cache` | 字符串键；成功一次后，同键步骤跳过；实例内内存 |
| 状态回传 | `capture` | `{ "stateKey": "$.a.b[0]" }`，从响应 JSON 取值 |
| 读取状态 | 表达式 `state.*` | 后续 `prepare` / `synthesize` 可读 |
| 步骤超时 | `timeoutMs` | 单步上限，默认 5000；总 `prepareMs` 默认 10000 |

**prepare 单步字段**

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `request` | 是 | 同请求构造（method/path/query/headers/body/files） |
| `when` | 否 | 表达式；为假跳过 |
| `cache` | 否 | 字符串键；成功一次后同键跳过 |
| `capture` | 否 | `{ stateKey: "$.path" }`，从 JSON 响应写状态 |
| `timeoutMs` | 否 | 单步超时，默认 5000 |

**执行语义**：

1. `derive` 按声明顺序求值，后面的 derive 可以引用前面的结果；`params` 合并是浅合并。
2. `prepare` **每请求一次**，不随分段重复；`when` 为假跳过；`cache` 命中跳过；任一步失败，整个请求失败（`PREPARE_FAILED`），不继续合成。
3. `prepare` 步骤的响应默认按 JSON 解析；非 JSON 只看状态码。`capture` 只在响应成功（2xx）后执行；路径不存在则忽略并记 debug。
4. `state` 每实例一份，重载即清空；键数上限 100；值只允许 JSON。
5. 没有循环、没有递归、没有任意 JS；需要循环/复杂签名/WebSocket 时写代码适配器或提 issue。
6. 步骤请求也受 `deadline` 约束；`prepare` 总预算耗尽直接 `DEADLINE`。
7. **并发安全**：`prepare` 按实例串行（互斥），避免两个请求同时切底模；`synthesize` 可并发。声明 `capabilities.stateful=true` 的实例，`prepare` + 全部分段在同一把实例锁内串行，防止「A 切了模型、B 又切走、A 再合成」。`derive` 是纯函数，按请求/分段重算，**不得**把请求级变量存进实例字段；实例字段只放 `cache` / `state` 这类跨请求数据。

> `cache` 与 `state` 都是实例内存态：插件重载/适配器文件变更会清空；如果外部后端重启但插件没重载，发 `vitsdebug adapters reload` 强制清空，避免「以为模型还在」。

> 这一步刻意不做「通用工作流引擎」。`derive + prepare + capture + cache` 覆盖「切模型、取 token、拼路径、按情绪选参考音频」这类 80% 需求；再复杂就该写代码或提 issue，而不是把 DSL 养成编程语言。

### 5.5 表达式（受限 DSL）

**语法**（v1 冻结）：

```text
expr      := or
or        := and ("||" and)*
and       := not ("&&" not)*
not       := "!" not | cmp
cmp       := add (("==" | "!=" | ">" | ">=" | "<" | "<=") add)?
add       := filtered ("+" filtered)*
filtered  := primary ("|" filter)*
primary   := literal | path | "(" expr ")"
literal   := string | number | boolean | null | object | array
filter    := ident ("(" arg ("," arg)* ")")?
arg       := expr
path      := ident ("." ident | "[" string | number "]")*
```

- `{{ expr }}` 出现在字符串里是模板插值；整个字符串只有一个 `{{ expr }}` 时保留原类型（数字/布尔/对象），否则转字符串。
- 布尔真值：`false/null/0/""/空数组/空对象` 为假，其余为真。
- 比较只做同类型；类型不同返回 `false`，不抛错（日志 debug）。
- 字符串拼接用模板或 `concat()`，不用 `+` 隐式转换。

**上下文变量**：

| 变量 | 内容 |
| --- | --- |
| `text` | 当前分段文本 |
| `voice` | `{ id, name, params }` |
| `params` | 合并后的参数袋（等价 `voice.params`） |
| `language` / `style` / `speed` / `format` | 请求里的通用提示 |
| `config` | 实例 `config` 对象 |
| `state` | 适配器状态（capture 写入） |
| `derived` | 已计算的派生变量 |
| `host` | `{ version, requestId }` |
| `now` | 当前时间戳（毫秒） |

**过滤器白名单**（纯函数）：

| 过滤器 | 作用 |
| --- | --- |
| `default(v)` | 空值回退 |
| `coalesce(a, b, ...)` | 取第一个非空 |
| `if(cond, a, b)` | 三元 |
| `map({...})` | 枚举映射，如 `VITS → vits` |
| `lower` / `upper` / `trim` | 字符串 |
| `replace(a, b)` | 字符串替换（字面量，不支持正则） |
| `concat(...)` | 拼接 |
| `join(sep)` / `split(sep)` | 数组/字符串 |
| `pick(keys)` / `omit(keys)` | 只保留/剔除对象的键 |
| `basename` / `dirname` / `extname` | 路径处理 |
| `urlencode` / `base64` | 编码 |
| `json` | 序列化为字符串 |
| `number` / `string` / `boolean` | 类型转换 |
| `truncate(n)` | 截断 |

明确不支持：任意 JS、`eval`、`Function`、循环、正则、网络、文件、环境变量读取（环境变量在 `config` 加载时替换，不在表达式里）。表达式在**加载时编译**，语法错误直接拒绝该文件。

### 5.6 代码适配器

CJS 模块，导出工厂；每个实例独立状态：

```js
module.exports = {
  protocol: 'svp/1',
  id: 'qq-voice',
  label: 'QQ 声聊',
  capabilities: {
    synthesize: true,
    listVoices: false,
    formats: ['silk'],
    delivery: 'session'
  },
  create(host) {
    return {
      async synthesize(req) {
        const session = req.context.session
        if (!session?.onebot) {
          throw host.error('BAD_REQUEST', 'QQ 声聊仅支持 OneBot')
        }
        await session.onebot._request('send_group_ai_record', {
          group_id: session.guildId,
          character: String(req.voice?.params?.characterId ?? ''),
          text: req.text
        })
        return {
          audio: new Uint8Array(0),
          format: { container: 'silk' },
          sent: true,
          meta: { provider: 'qq-voice', voiceId: req.voice?.id }
        }
      },
      async dispose() {}
    }
  }
}
```

宿主 API（只暴露这些）：

```ts
interface AdapterHost {
  http: {
    request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse>
  }
  logger: { debug(...a: unknown[]): void; info(...): void; warn(...): void; error(...): void }
  error(cls: ErrorClass, message: string, extra?: Partial<VoiceError>): VoiceError
  config: JsonObject        // 实例 config，已脱敏读出
  state: Map<string, unknown>  // 可选：直接访问实例状态
  version: string
  now(): number
}
```

约束：

- 不允许 `require` 插件内部模块；只给 `host`。
- 不允许跨请求的可变全局状态；状态放 `create()` 返回的实例里，`dispose()` 清理。
- 不得把请求级派生变量存到实例字段；并发请求会互相覆盖。请求级数据放参数或返回值。
- 必须把 `req.deadline.signal` 传给所有 IO；未传视为缺陷（测试会检查）。
- 必须返回自描述的 `format`；不允许「未知格式让上层猜」。
- 模块导出的 `id` 是**定义 id**；实例 id 由目录名在加载时注入。
- **内置代码预设**（如 `presets/qq-voice/adapter.js`）随包受信，不受 `allowCodeAdapters` 限制；用户目录里的 `adapter.js` 默认不加载，开启后等同插件权限，文档必须警示。

### 5.7 加载、覆盖与热加载

```text
发现(scan) → 解析/校验(validate) → 编译(compile) → 激活(active)
                │                     │
                └─ invalid ───────────┴─ error（保留上一版 active）
```

- **发现**：扫描 `presets/` 只取定义；扫描 `adapterDir/` 取实例目录，实例必须含 `config.yml`；忽略 `*.tmp`、`*.bak`、`.*`、`~$*`。
- **定义解析**：本地 `adapter.json` > `presets/<config.adapter>/adapter.json`；都没有则报错。
- **校验**：协议版本、必填字段、id 唯一、表达式可编译、`capabilities` 与实现一致、`requires` 的 config 键存在。
- **实例 id**：目录名；**定义 id**：文件里的 `id`；日志/熔断/请求记录用实例 id。
- **激活**：新注册表构建完成后一次性替换指针；请求开始时捕获适配器引用，在途请求继续用旧实例。
- **回收**：旧实例在途计数归零后 `dispose()`；5s 超时保护，超时只告警。
- **失败隔离**：坏文件记录 `folder + file + error + at`；不影响其它实例，也不清空旧版本。
- **触发**：`fs.watch(adapterDir, { recursive: true })` + 250ms 去抖；按文件内容哈希跳过无变化；`vitsdebug adapters reload` 手动全量。平台不支持递归 watch 时（如 Node 18 Linux），降级为一级目录监听 + `adapterPollMs` 轮询。
- **讲者刷新**：适配器/实例变化后，后台去抖 500ms 刷新讲者；不在 watcher 回调里同步拉取。
- **预设升级**：插件升级后 `presets/` 变化，启动时重新扫描；用户目录不受影响。
- **删除**：实例目录删除 → 实例下线；其讲者从列表移除；在途请求完成。

热加载验收：

1. 新增实例目录 → ≤1s 后 `vitsdebug adapters` 出现，`vitspro` 立即可用。
2. 改坏 JSON/YAML → 旧版本继续工作，状态 `invalid`，修复后自动恢复。
3. 删除目录 → 实例下线；讲者移除；在途请求完成。
4. 改代码适配器 → 新实例生效，旧实例 `dispose` 调用一次。
5. 用户放同名 `adapter.json` → 覆盖预设定义，`vitsdebug adapters` 显示 source=local。

### 5.8 配置、密钥与用户自主

控制台只保留这些（不出现每适配器表单）：

```ts
interface AdapterRuntimeConfig {
  adapterDir: string          // 默认 data/local-vitspro/adapters
  adapterWatch: boolean       // 默认 true
  allowCodeAdapters: boolean  // 默认 false
  enablePresets: boolean      // 默认 true
  autoDetect: {               // 旧 auto 的替代，可关
    enabled: boolean
    url: string
    username: string
    password: string
    apiKey: string
    token: string
    timeoutMs: number
  }
}
```

- `autoDetect` 在后台并行调用所有预设的 `probe`（每个 ≤1.5s），按 `score` 排序；`enabled=true` 时把最高分候选作为**内存实例**（source=auto，行为与旧 `auto` 一致），重启重新探测；写盘用 `vitsdebug migrate --write` 或手写 `config.yml`。用户可发 `vitsdebug detect` 手动触发。
- 实例的地址、密钥、voices、超时覆盖全在 `config.yml`；插件不建动态 Schema。
- `adapterDir` 的相对路径基于 Koishi `baseDir`；默认 `data/local-vitspro/adapters`。
- 环境变量：`${VAR}` / `${VAR:-default}` 在加载时替换；替换后的值只进内存，日志脱敏。
- `config.yml` 权限建议 `600`；插件启动时若发现过宽权限只告警，不拒绝。
- `vitsdebug config` 打印生效配置（密钥打码）；`vitsdebug adapters` 看实例/定义/状态/错误。
- `defaultSpeaker` 仍是动态下拉，选项来自当前讲者列表。
- 用户想改任何默认值都能改；控制台按「基础 / 文本 / 切片 / 音频 / 超时 / 队列 / 熔断 / 高级」折叠。

### 5.9 安全边界

| 风险 | 措施 |
| --- | --- |
| 代码适配器 RCE | 用户目录的 `.js` 默认不加载；`allowCodeAdapters` 显式开启；内置代码预设随包受信；文档警示 |
| 路径穿越 | `realpath` 后必须仍在目录内；符号链接不跟随到目录外 |
| 恶意大文件 | 单文件 ≤ 1MB；解析超时；JSON 深度限制 |
| 表达式注入 | 白名单 AST，无 `eval`；路径只读；过滤器纯函数；深度/长度限制 |
| 密钥泄漏 | `config.yml` 分离；日志脱敏；`${ENV}` 支持；疑似密钥告警 |
| 供应链 | 不自动下载适配器；不执行 `postinstall`；不内置远程注册表 |

### 5.10 什么时候该提 issue

- **90% 的 HTTP TTS**：写 `adapter.json`，不要提 issue。
- **需要签名/HMAC、任务轮询、WebSocket、特殊编码、session 副作用**：先看能否用 `prepare + capture` 组合；不行就写代码适配器。
- **代码适配器也搞不定，或不想写**：按 `.github/ISSUE_TEMPLATE/adapter-request.yml` 提 issue，附协议文档、鉴权方式、一条 curl、讲者列表样例、音频格式。维护者决定是否作为预设内置。
- **原则**：核心不为单个协议加分支；适配需求走文件或 issue，不走插件发版。

---

## 6. 超时治理

### 6.1 原则

1. **一个请求一个总预算**：从进入插件到返回结果，所有阶段共享同一个 deadline。
2. **预算只能向下分配，不能向上借**：子阶段拿 `min(阶段上限, remaining)`。
3. **超时必须取消 IO**：只 race 不 abort 等于没超时。
4. **慢不等于坏**：慢后端用更长预算 + 后台预热解决，不靠无上限等待。
5. **所有等待可解释**：每个阶段记录 `start/end/outcome`，失败带 reason。
6. **所有数字可配**：默认值见附录 B；不在代码里散落 magic number。

### 6.2 Deadline 模型

```ts
interface Deadline {
  at: number                 // 绝对时间戳
  signal: AbortSignal        // 取消信号
  reason?: 'deadline' | 'caller' | 'dispose'
  remaining(now?: number): number
}
```

- 根 deadline 由 `budget.deadlineMs` 生成，默认 **45000ms**；可按来源覆盖（`tool/service/command`）。
- **外层超时不在本插件控制内**：部署时让 `deadlineMs` 小于 ChatLuna / OneBot 的超时（建议取其 70%~80%），否则仍会出现「插件还在合成、外层已经打回」。
- 子 deadline：`child(ms)` 返回 `min(now + ms, parent.at)` 的新 deadline，共享/级联同一个 `AbortController`。
- 取消来源：总预算到期、调用方取消、插件卸载；日志区分。
- `AbortError` 映射为 `CANCELLED`（调用方取消）或 `DEADLINE`（预算到期），不混成 `TIMEOUT`。

### 6.3 阶段预算（默认值，均可配）

| 阶段 | 默认上限 | 超时行为 | reason |
| --- | --- | --- | --- |
| 排队 `queue` | 2000ms | 立即拒绝，不排到死 | `QUEUE_FULL` |
| 讲者解析 `resolveVoice` | 200ms（纯内存） | 缓存未命中 → 用旧快照/快速失败；**绝不远端拉取** | `NO_VOICE` |
| 预处理 `prepare` | 10000ms 总；单步 5000ms | 中止并降级；后台排队预热 | `PREPARE_TIMEOUT` |
| 建连 `connect` | 3000ms | 可重试一次 | `CONNECT` |
| 首字节 `firstByte` | 自适应 5~30s，且 ≤ remaining | 可重试一次 | `TIMEOUT` |
| 空闲 `idle`（流式） | 10000ms | 中止 | `TIMEOUT` |
| 总计 `total` | `deadlineMs` | 中止所有分段 | `DEADLINE` |

预算关系：

```text
remaining = deadline.at - now
stage.timeout = min(stage.cap, remaining - reserve)
reserve = 200ms  // 留给拼接/发送/日志
```

**规则**：

- 任何一个阶段拿到 0 剩余，直接 `DEADLINE`，不再发起新请求。
- 分段并发时共享 deadline；单段超时不影响其它段，但总 deadline 到期全部中止。
- 拼接、发送也算在总预算内。
- 切底模属于 `prepare`：默认阻塞最多 10s；失败则本次转文字，并在后台预热，下次命中缓存。`budget.prepareBlocking=false` 可改为「首次不等，直接后台预热」。

### 6.4 取消与清理

- HTTP 层统一封装 `request(config, signal)`；abort 时销毁请求。
- 适配器同步接口也检查 `signal.aborted`，避免取消后继续解析大响应。
- 每个请求在 `finally` 里：清定时器、释放队列槽、记录 outcome、解除 signal 监听。
- 插件卸载：`ctx.effect(() => () => controller.abort('dispose'))`，避免卸载后仍有回调写日志。
- 后台任务（讲者刷新、预热）用独立 controller，不占用户请求预算；卸载时统一取消。

### 6.5 重试

| 错误类 | 重试 | 说明 |
| --- | --- | --- |
| `CONNECT` / `TIMEOUT` / `SERVER` | 是，默认 1 次 | 退避 `min(300 × 2^n, 2000)` + 0~200ms 抖动 |
| `RATE_LIMIT` | 是，最多 1 次 | `retryAfterMs` 超过 remaining 则直接失败 |
| `EMPTY` | 是，最多 1 次 | 后端偶发空包；仍空则 `EMPTY_AUDIO` |
| `AUTH` / `BAD_REQUEST` / `UNSUPPORTED` | 否 | 重试无意义 |
| `CANCELLED` / `DEADLINE` | 否 | 预算已尽 |

- 重试前必须满足 `remaining > backoff + 2000ms`。
- 分段级重试；整条请求不重试（避免重复音频）。
- 每次重试记入请求日志，`vitsdebug last` 可见 `attempt=2`。

### 6.6 排队与并发

- 全局并发 `maxConcurrent`（默认 4）；每实例并发（默认 2）；`stateful` 实例强制 1。
- FIFO 队列；等待超时 `min(queueTimeout, remaining - 1000)`。
- 排队超时返回 `QUEUE_FULL`（快速失败），不静默堆积。
- 队列指标：当前长度、等待中位数、拒绝数，进 `vitsdebug status`。
- 分段并发默认 2（原来是 1）；受全局/实例并发约束。

### 6.7 熔断（重做）

| 维度 | 旧 | 新 |
| --- | --- | --- |
| 计数 | 连续失败计数 | 滑动窗口（最近 20 次 / 60s） |
| 开闸 | 任意失败累计到 2 | 失败 ≥3 且失败率 ≥50% |
| `AUTH` | 一次永久熔断 | 开闸 5 分钟（可配），管理员提示，半开恢复 |
| `BAD_REQUEST` | 计失败 | 完全不计入可用性 |
| `RATE_LIMIT` | 计失败 | 按 `retryAfter` 开闸 |
| 半开 | `probing` 永久占位 | 单探针租约 10s，超时自动释放 |
| 多分段 | 全部当探针 | 只允许 1 个探针分段，其余快速失败 |
| 作用域 | backend / speaker | 实例 / 参数档，另加定义 id 维度 |

- `vitsdebug on` 仍然一键清空（保留行为）。
- 开闸期间提示与日志必须带 `remainingMs` 与恢复建议。

### 6.8 自适应估算（保留但修正）

- 记录 `serverMs`：从请求发出到最后一个字节；**排除**排队、讲者解析、预热。
- 键：实例 id + 参数档 id + 容器；环形 32 个样本。
- 模型：仍用 `ms ≈ a + b × chars`；样本 <4 用冷启动；异常值按中位数 3 倍截断。
- 建议超时：`clamp(overhead + 2.0 × p50, 5s, 60s)`，再被 deadline 截断。
- 超时样本标记 `censored`，不参与拟合；取消 `bumpPenalty` 的无限放大（最多 1.2 倍，5 次成功后清零）。
- `vitsbench` 保留；结果只影响建议值，不直接决定硬超时。

### 6.9 超时决策表

| 场景 | 行为 | reason | 用户提示 |
| --- | --- | --- | --- |
| 讲者缓存为空（启动中） | 快速失败，后台继续拉 | `NO_VOICE` | 「语音还没准备好，稍后再试」 |
| 讲者缓存过期 | 用旧快照，后台刷新 | 无 | 无 |
| 后端建连失败 | 重试 1 次，仍失败则降级 | `CONNECT` | 「连不上语音后端」 |
| 首字节超时 | 重试 1 次，预算不足则降级 | `TIMEOUT` | 「语音后端响应慢」 |
| 总预算到期 | 中止全部，返回文字/错误 | `DEADLINE` | 「本次语音超时，已转文字」 |
| 调用方取消 | 中止，不提示 | `CANCELLED` | 无 |
| 队列满 | 立即拒绝 | `QUEUE_FULL` | 「语音请求排队已满」 |
| 熔断开闸 | 快速失败 | `CIRCUIT_OPEN` | 「语音服务暂时不可用（Xs 后重试）」 |
| 文本过长（预期） | 不合成 | `TOO_LONG_TEXT` | 静默/轻提示（可配） |
| 音频超平台时长 | 默认转文字 | `TOO_LONG_AUDIO` | 「文本较长，已转为文字」 |

---

## 7. 「打回」治理

### 7.1 定义

`Outcome` 是请求的唯一结果对象，四选一：

```ts
type Outcome =
  | { kind: 'audio'; audio: AudioAsset; partial?: boolean }
  | { kind: 'text'; text: string; reason: Reason }
  | { kind: 'sent'; reason?: Reason }
  | { kind: 'error'; error: VoiceError; reason: Reason }
```

`Outcome` 必须由**唯一出口** `finish()` 产生；业务代码禁止直接 `return h.text(...)`。

### 7.2 Reason 枚举

保留现有 `DegradeCode` 作为兼容别名，新增语义更细的码：

| 组 | Reason | 含义 | 日志级别 | 提示 |
| --- | --- | --- | --- | --- |
| 预期 | `EMPTY_TEXT` | 没有可读文本 | debug | 无 |
| 预期 | `TOO_SHORT` | 低于最小字数 | debug | 无 |
| 预期 | `TOO_LONG_TEXT` | 超过文本上限 | debug | 轻提示（可配） |
| 预期 | `TOO_LONG_AUDIO` | 超过音频时长上限 | info | 说明已转文字/拆分 |
| 配置 | `DISABLED` | 管理员关闭 | info | 无 |
| 配置 | `NO_VOICE` | 无可用参数档 | warn | 可操作提示 |
| 故障 | `CIRCUIT_OPEN` | 熔断开闸 | warn | 剩余时间 + 建议 |
| 故障 | `QUEUE_FULL` | 排队满 | warn | 稍后再试 |
| 故障 | `DEADLINE` | 总预算到期 | warn | 已转文字 |
| 故障 | `TIMEOUT` | 单阶段超时 | warn | 后端慢 |
| 故障 | `PREPARE_TIMEOUT` / `PREPARE_FAILED` | 预处理超时/失败 | warn | 首次稍慢，已转文字 |
| 故障 | `CONNECT` | 连不上 | warn | 地址/进程 |
| 故障 | `AUTH` | 鉴权失败 | error | 检查密钥 |
| 故障 | `RATE_LIMIT` | 限流 | warn | 稍后再试 |
| 故障 | `SERVER` | 5xx | error | 看后端日志 |
| 故障 | `BAD_REQUEST` | 参数/档不匹配 | error | 配置问题 |
| 故障 | `EMPTY_AUDIO` | 返回 0 字节 | warn | 后端异常 |
| 故障 | `UNSUPPORTED_FORMAT` | 无法处理格式 | warn | 反馈适配器 |
| 故障 | `MERGE_FAILED` | 拼接失败已多段发 | warn | 无 |
| 故障 | `ALL_SEGMENTS_FAILED` | 所有分段失败 | warn | 已转文字 |
| 故障 | `DELIVERY_FAILED` | 平台发送失败（风控/格式） | error | 平台拒收，检查格式 |
| 用户 | `CANCELLED` | 调用方取消 | debug | 无 |

**与旧 `DegradeCode` 的兼容**：对外 `VitsDegradeError.code` 仍返回旧码，内部统一用 `Reason`，出口处做一次映射。

| 旧 `DegradeCode` | 新 `Reason` |
| --- | --- |
| `EMPTY_TEXT` / `TOO_SHORT` / `CIRCUIT_OPEN` / `DISABLED` / `TIMEOUT` / `ALL_SEGMENTS_FAILED` | 同名 |
| `TOO_LONG` | `TOO_LONG_TEXT` 或 `TOO_LONG_AUDIO`（按触发点） |
| `NO_SPEAKER` | `NO_VOICE` |
| `BACKEND_ERROR` | `SERVER` / `BAD_REQUEST` / `UNKNOWN` |

旧类型没有的新码，在 `VitsDegradeError` 出口统一折叠，保证外部只依赖旧码也不会崩：

| 新 `Reason` | 对外旧码 |
| --- | --- |
| `TOO_LONG_AUDIO` | `TOO_LONG` |
| `DEADLINE` / `PREPARE_TIMEOUT` | `TIMEOUT` |
| `PREPARE_FAILED` | `BACKEND_ERROR` |
| `NO_VOICE` | `NO_SPEAKER` |
| `QUEUE_FULL` / `EMPTY_AUDIO` / `UNSUPPORTED_FORMAT` / `MERGE_FAILED` / `DELIVERY_FAILED` | `BACKEND_ERROR` |

### 7.3 统一出口

```ts
finish(outcome: Outcome, ctx: RequestContext): ElementLike | never {
  requestLog.record(outcome, ctx)
  if (outcome.kind === 'audio' || outcome.kind === 'sent') return toElement(...)
  if (outcome.kind === 'text') {
    logByReason(outcome.reason)
    notifyIfNeeded(outcome.reason, ctx)
    if (degradeAction(ctx.source) === 'error') throw new VitsDegradeError(...)
    return h.text(outcome.text)
  }
  throw outcome.error
}
```

规则：

1. 每条非音频结果至少一条日志（预期 debug、故障 warn/error），不允许静默。
2. 「预期」与「故障」提示文案分开：前者不吓用户，后者给可操作建议。
3. 同一 reason 的提示节流保留（默认 10 分钟），但**日志不节流**。
4. tool 路径没有 session 时，提示写入日志 + `vitsdebug last`，不丢信息。
5. `partial`（部分段成功）单独标记，不算失败；`all-or-nothing` 是显式配置，命中时 reason=`ALL_SEGMENTS_FAILED`。

### 7.4 可观测性

**请求记录**（内存环形 100 条）：

```ts
interface RequestRecord {
  id: string
  at: number
  source: 'tool' | 'service' | 'command'
  textChars: number
  instanceId?: string
  adapterId?: string
  voiceKey?: string
  stages: Array<{ name: string; ms: number; outcome: string }>
  attempts: number
  outcome: Outcome['kind']
  reason?: Reason
  errorClass?: ErrorClass
  audioBytes?: number
  durationMs?: number
}
```

**指令**：

| 指令 | 作用 |
| --- | --- |
| `vitsdebug last [n]` | 最近 n 条请求：时间、来源、实例、参数档、各阶段耗时、结果、reason |
| `vitsdebug why <文本>` | 干跑：归一化、切片、决策、预算、预计超时，不发请求 |
| `vitsdebug adapters [reload]` | 实例/定义/预设、source、状态、错误；手动重载 |
| `vitsdebug config [check]` | 生效配置（密钥打码）、默认值、覆盖来源；check 列旧字段与无效实例 |
| `vitsdebug detect [url]` | 后台跑预设 `probe`，显示匹配协议、得分、耗时；不写配置 |
| `vitsdebug probe [instance]` | 对实例做讲者/端点诊断（旧 `vitsdebug probe` 保留） |
| `vitsdebug migrate [--write]` | 预览/写出旧 `backends` 到新实例目录 |
| `vitsdebug budget` | deadline、估算模型、建议超时、队列/熔断状态 |
| `vitsdebug status` | 保留；补充队列与最近失败 |

**日志格式**（单行，便于 grep）：

```text
[vitspro] req=ab12cd source=service instance=gpt-yinlang voice=yinlang-happy
  stage=resolve 2ms stage=queue 1ms stage=prepare 820ms stage=connect 18ms
  stage=firstByte 1820ms outcome=audio bytes=48210 reason=- attempts=1
```

（示例为换行展示，实际输出单行。）

### 7.5 提示文案

| 场景 | 文案（示例） |
| --- | --- |
| 超时 | 「语音合成超时（后端 30s 未响应），已转文字。可用 vitsdebug last 查看」 |
| 鉴权 | 「语音服务鉴权失败，请检查 apiKey / 密码；修复后发 vitsdebug on 立即恢复」 |
| 熔断 | 「语音服务暂时不可用，约 28s 后重试；期间自动转文字」 |
| 太长 | 「文本较长，已转为文字（单条语音上限约 55s）」 |
| 太长（音频策略=拆分） | 不发提示，直接多条 |

---

## 8. 音频处理层

### 8.1 边界

- **输入**：字节 + 声明格式 + 适配器能力。
- **输出**：`AudioAsset`（可交付的字节 + 自描述格式 + 时长）。
- **不负责**：网络、鉴权、重试、协议映射、参数档解析。

### 8.2 能力矩阵

| 能力 | v1 目标 | 实现 |
| --- | --- | --- |
| 格式嗅探 | WAV / MP3 / OGG / FLAC / PCM / SILK | 魔数 + 头解析 |
| 声明 vs 实际 | 不一致以实际为准，告警 | 嗅探结果覆盖 |
| 空音频 | 0 字节 → `EMPTY_AUDIO` | 字节长度 |
| WAV 校验 | RIFF/WAVE、fmt、data、采样率/声道/位深 | 纯 JS |
| WAV 拼接 | 同参数直接拼；不同参数不拼 | 纯 JS |
| 多段发送 | 非 WAV / 参数不一致 | `session.send` 补发 |
| 时长估算 | 已知时长优先；WAV 按字节算；其它按码率估 | 纯 JS |
| 时长上限 | 默认 55s；超出默认转文字 | 策略 |
| 重采样/混音 | 可选，纯 JS 线性（质量一般） | 默认关闭 |
| 转码 | 可选 ffmpeg（配置路径 + 探测） | 默认关闭 |
| 去静音/淡入淡出 | 可选 | 默认关闭 |
| 缓存 | 可选 LRU + 磁盘，键=内容哈希 | 默认关闭 |

### 8.3 数据模型与处理计划

```ts
interface AudioAsset {
  bytes: Uint8Array
  format: AudioFormat          // container/sampleRate/channels/durationMs
  source: { instanceId: string; segment: number }
}
```

处理计划（内部默认，不暴露成用户 DSL）：

```text
sniff → validate → normalize(可选) → compose → limit → deliver
```

- `compose`：WAV 同参数拼接；否则多段。
- `limit`：按平台上限检查；超出时按 `audio.oversize`。
- `deliver`：返回 `h.audio`；多段时首段返回、其余 `session.send`。

### 8.4 策略与默认值

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `audio.maxSeconds` | 55 | 平台单条语音上限 |
| `audio.oversize` | `text` | 超限策略：`text` / `multi`；默认转文字，用户可改 |
| `audio.gapMs` | 300 | 拼接段间静音 |
| `audio.fadeMs` | 0 | 段间淡入淡出，0 关闭 |
| `audio.normalizePeak` | false | 峰值归一 |
| `audio.transcode` | `'off'` | `off` / `'ffmpeg'` |
| `audio.ffmpegPath` | `''` | 可执行文件路径 |
| `audio.cache` | `'off'` | `off` / `'memory'` / `'disk'` |

### 8.5 失败语义

| 情况 | 处理 |
| --- | --- |
| 空字节 | `EMPTY_AUDIO`；可重试 1 次 |
| 声明 mp3、实际 wav | 以嗅探为准，继续；记 info |
| 无法识别 | 按声明透传，标记 `unknown`；平台失败则 `UNSUPPORTED_FORMAT` |
| WAV 参数不一致 | 不拼接，多段发送；无 session 时只发首段并 warn |
| 拼接失败 | 降级多段；reason 记录 `MERGE_FAILED`（不算失败） |
| 超时长 | 按 `oversize`；`text` 时 reason=`TOO_LONG_AUDIO` |
| 平台拒收/发送失败 | `DELIVERY_FAILED`；保留平台错误摘要；不自动重试（避免重复发） |

---

## 9. 兼容与迁移

### 9.1 不可变契约

| 契约 | 位置 | 要求 |
| --- | --- | --- |
| `ctx.vits.say({ input, speaker_id?, output? })` | `service.ts` | 签名与返回 `h` 不变 |
| `VitsProService.predict(text, opts)` | `service.ts` | 参数与返回不变 |
| `implements: vits` | `package.json` | 不改 |
| `vitspro <text> -s/-m/-c` | `commands/vitspro.ts` | 行为不变 |
| `vitsbench` | `commands/bench.ts` | 不变 |
| `vitsdebug` 子命令 | `commands/debug.ts` | 旧子命令保留；新增不冲突 |
| `vits_say` 工具 | `chatluna/tool.ts` | 名称、authority、sendAudio 不变 |
| `<voice>` 处理器 | `chatluna/voice.ts` | order/prompt/降级行为不变 |
| 导出 | `index.ts` | `Config`、`name`、`VitsDegradeError`、`BackendError`（作为 `VoiceError` 兼容别名）、通用 types 保留；厂商 `Backend` 类型删除 |
| 配置字段 | `config.ts` | 现有行为配置保留；适配器配置改为目录/YAML |

`source` 由调用方显式传入：`say()` 默认 `service`，`vits_say` 工具传 `tool`，`vitspro` 指令传 `command`，`<voice>` 处理器传 `service`；不再根据输入里有没有标记去猜。依赖旧版 markup 嗅探自动判定 `tool` 的调用方，升级后需显式传 `source: 'tool'`。

### 9.2 删除清单（彻底重构）

| 删除项 | 原因 | 替代 |
| --- | --- | --- |
| `Backend` 厂商联合类型、5 个 Backend 接口 | 核心不应认识厂商 | `VoiceRequest.voice.params` 不透明 |
| `GptSovits2Params`、各厂商 Speaker 字段 | 同上 | 适配器 `params` + `derive` |
| `src/adapters/*.ts` 5 个适配器类 | 适配外置 | `presets/` 文件 |
| `src/adapters/index.ts` 的 `AdapterMap` | 静态枚举 | `Registry` 动态注册 |
| `src/core/detect.ts` | 硬编码协议分支 | 预设 `probe` + 后台探测 |
| `detectSource` 的来源嗅探 | 猜错来源就套错阈值 | 由调用方显式传 `source`（tool/service/command） |
| `config.ts` 的 `backendSchema` / 5 套厂商 Schema | 新增协议要改 Schema | 通用实例 YAML |
| `Pipeline` 类及其导出 | 上帝类、双引擎风险 | `Orchestrator` + 模块化 |
| `auto` 请求路径探测 | 超时根因 | `autoDetect` 后台探测（预设 probe） |
| `core/breaker` 的永久 AUTH | 打回根因 | 滑动窗口 + 长冷却 + 半开 |

> `Pipeline` 是内部类，虽然 `index.ts` 曾导出；0.2.0 移除，CHANGELOG 标 breaking（仅影响直接 import 的高级用户）。

### 9.3 配置迁移

**旧 `backends` 保留一个只做字段搬运的垫片**：

- `config.backends` 改为 `Schema.array(Schema.any()).hidden()`，不再有 5 套厂商 Schema。
- 启动时若存在旧 `backends`，用 `legacy.ts` 转成实例对象：
  - `type` → 预设 id（`GPT-SoVITS2` 按 `apiVersion` 转 `gpt-sovits-v1/v2`）；
  - 已知公共字段（`url`、`baseUrl`、`apiKey`、`username`、`password`、`headers`、`timeout`、`label`、`enabled`）→ `config`；
  - 其余顶层字段（含 `accountId`、`format`、`language`、`authMode`、`apiVersion`、`method`、`config` 等）整体进 `config`，不解释；
  - `speakers[]` → `voices[]`：`name`、`languages` 保留；`id`、`type` 等其余字段全部进 `params`；
  - 不解释 `gpt_weights` 等字段，只搬运。
- `type` → 预设 id 的映射固定为：

| 旧 `type` | 新预设 |
| --- | --- |
| `vits-simple-api` | `vits-simple-api` |
| `GPT-SoVITS2`（`apiVersion=v2`） | `gpt-sovits-v2` |
| `GPT-SoVITS2`（`apiVersion=v1`） | `gpt-sovits-v1` |
| `gsv-api` | `gsv-api` |
| `fish-audio` | `fish-audio` |
| `qq-voice` | `qq-voice` |

- 转换结果进入内存注册表，行为与旧版一致；日志提示一次「已自动迁移，vitsdebug migrate 可写出新配置」。
- `vitsdebug migrate --write` 把每个旧后端写成 `adapterDir/<label>/config.yml`；用户确认后可清空旧 `backends`。写出的文件含密钥，权限建议 `600`，不要提交仓库。
- `backendsFile` 仍读旧 YAML，走同一转换；标 deprecated。
- `auto` 旧配置转成 `autoDetect`，后台探测并生成内存实例（source=auto），不再在请求路径跑；写盘用 `vitsdebug migrate --write`。`auto` 同样用 `Schema.any().hidden()` 读取原始值。
- `0.3.0` 删除 `backends` / `backendsFile` / `auto` / `legacy.ts`；`config check` 提前列出待迁移项。

### 9.4 版本策略

| 版本 | 内容 | 兼容性 |
| --- | --- | --- |
| `0.2.0-alpha.n` | 分支试跑：核心 + 预设 + 热加载 + 超时 | 不公开发布，仅测试 |
| `0.2.0` | 一次到位：所有适配外置、预设、热加载、音频、迁移垫片 | 对外契约不变；配置可迁移 |
| `0.2.x` | 修 bug、补预设、调默认值 | 向后兼容 |
| `0.3.0` | 删除兼容层与旧配置字段 | 需要用户已完成迁移 |
| `1.0.0` | SVP/1 与适配器规范冻结 | 协议稳定 |

发布节奏：`0.2.0` 前不发布半成品；用 alpha 分支给测试用户；正式版一次性替换。

---

## 10. 实施计划

> 工期为单人估算；分支 `refactor/svp`，`main` 保持 0.1.x 可发补丁。

| 阶段 | 内容 | 产出 | 退出标准 | 工期 |
| --- | --- | --- | --- | ---: |
| **P0 基线** | 盘点行为；补 characterization 测试（超时、熔断、降级、来源、5 后端 wire） | 测试基线 + `docs/baseline.md` | §14.7 的 P0 全绿 | 1d |
| **P1 核心** | `protocol` + DSL + `mapping` + `engine`（deadline/outcome/retry/queue/breaker）+ mock adapter | 纯核心 + 单测；无 Koishi 依赖 | §14.7 的 P1 全绿 | 5~6d |
| **P2 适配运行时** | registry/loader/compiler/host；6 个预设（vits-simple-api、gsv-api、fish-audio、gpt-sovits-v1/v2、qq-voice）；YAML 实例；热加载；旧配置垫片 | `presets/` + `runtime` + 迁移 | §14.7 的 P2 全绿 | 6~8d |
| **P3 音频层** | 嗅探/校验/时长；WAV 拼接；多条策略；`oversize`；可选 ffmpeg | `audio/` + 测试 | §14.7 的 P3 全绿 | 3~4d |
| **P4 观测与探测** | 请求日志、`vitsdebug last/why/adapters/config/budget`；预设 `probe` 后台自动识别；issue 模板 | 诊断 + 自动探测 | §14.7 的 P4 全绿 | 2~3d |
| **P5 收口** | 文档（readme/迁移/适配器教程）、CHANGELOG、alpha 回归、发布 | `0.2.0` | §14 全表通过 | 2d |

依赖关系：

```text
P0 → P1 → P2 → P3 → P4 → P5
              ↘ P3 可与 P2 后半并行（P1 完成后）
```

合计约 **19~24 人日**。版本节点：`0.2.0-alpha` ← P4，`0.2.0` ← P5，`0.3.0` ← 兼容层删除。

---

## 11. 测试策略

| 层级 | 内容 | 工具 |
| --- | --- | --- |
| 单元 | 表达式解析/求值、模板、请求/响应/讲者/错误映射、WAV 嗅探与拼接、预算、重试、熔断、Outcome | vitest |
| 契约 | 每个预设：给定 `VoiceRequest` 产出固定 wire 请求；给定响应产出固定 `VoiceResult`/`VoiceError` | mock HTTP + golden |
| 预设一致性 | 从 `presets/` 目录加载，不 import TS 类；校验协议版本、能力、requires、表达式 | vitest + 临时目录 |
| 加载/热加载 | 临时目录增/改/删；坏文件；覆盖预设；在途请求；`dispose` 次数 | vitest + fs |
| 时序 | FakeClock：排队、超时、重试、半开租约、deadline 级联；断言 abort | vitest fake timers |
| 集成 | 真实 Koishi Context + mock 服务；v1 工具 / v2 处理器；指令；文件模式 | 现有 smoke + mock |
| 迁移 | 旧 `backends` 配置 → 实例；`vitsdebug migrate --write`；讲者不丢 | golden fixtures |
| 回归 | 现有 212 条行为用例（迁移后仍通过，最终 ≥212）+ 18 smoke + 敏感信息守卫 | `npm run verify` |
| 混沌 | hang、慢首字节、空响应、401/429/500、超大响应、连接中断 | 本地 mock server |

新增目标：

- 映射/表达式/预算覆盖率 ≥ 90%。
- 超时/取消/熔断必须有时间断言，不靠真实 sleep。
- 每个预设至少 3 条 golden（正常、鉴权失败、空响应）。
- `src` 厂商字段扫描：`grep -R "gpt_weights\|reference_id\|characterId" src` 必须为空（测试断言）。

---

## 12. 风险登记

| 风险 | 概率 | 影响 | 对策 |
| --- | --- | --- | --- |
| 代码适配器被滥用（RCE） | 中 | 高 | 默认关闭；显式开启；文档警示；只从受控目录加载 |
| DSL 膨胀成编程语言 | 中 | 中 | v1 语法冻结；只做 derive/prepare/capture；复杂需求走代码/issue |
| 预设外置后启动变慢 | 中 | 低 | 只解析启用实例；文件缓存；并发扫描；单文件 1MB 上限 |
| 用户 YAML 写错导致无法启动 | 高 | 中 | 逐实例校验；坏实例下线不影响其它；`vitsdebug adapters` 给出文件与行号 |
| 旧配置迁移丢讲者 | 中 | 高 | 字段搬运 golden；讲者数量对比；`vitsdebug migrate` 可回滚 |
| 热加载竞态 | 中 | 中 | 原子替换 + 在途引用 + 串行重载 + 哈希去重 |
| Windows 递归 watch 不稳定 | 中 | 低 | 去抖 + 哈希；失败回退手动 reload |
| 预设与用户定义漂移 | 中 | 中 | 预设带版本；`vitsdebug adapters` 显示 source；升级说明 |
| 音频转码引入原生依赖 | 低 | 中 | 默认关闭；纯 JS 优先；ffmpeg 可选 |
| ChatLuna v2 API 漂移 | 中 | 中 | 鸭子类型 + fake 集成测试 |
| 一次性重构范围过大 | 高 | 高 | 分支开发、alpha、P0 基线、每阶段 verify；不合并半成品到 main |

---

## 13. 已拍板决策

> 2026-12-06 确认：按下列推荐执行。实施中如需变更，写入 §13.2 的变更记录，不静默改。

### 13.1 决策表

| # | 决策 | 结论 | 影响 |
| --- | --- | --- | --- |
| Q1 | 适配器文件布局 | **一目录一实例**：`adapter.json`（定义，可分享）+ `config.yml`（实例，含密钥） | P2 加载器 |
| Q2 | 旧 `backends` 兼容 | **保留一个版本**的字段搬运垫片，`0.3.0` 删除；不参与请求路径 | 迁移成本 |
| Q3 | GPT-SoVITS 实现 | **先声明式**：`derive + prepare + cache`，v1/v2 拆两个预设；搞不定再代码 | P2 工时 |
| Q4 | 自动探测 | **保留**，改为预设 `probe` 后台并行，不在请求路径 | P4 工时 |
| Q5 | 默认预算 | **deadline 45s、prepare 10s、prepareBlocking=true**；要求小于外层超时 | 体验 |
| Q6 | `Pipeline` 导出 | **删除**，CHANGELOG 标 breaking | 高级用户 |
| Q7 | 内置预设数量 | **6 个**：vits-simple-api、gsv-api、fish-audio、gpt-sovits-v1/v2、qq-voice | 维护 |
| Q8 | 发布方式 | **0.2.0 一次到位**，alpha 试跑；不发半成品中间版本 | 发布风险 |
| Q9 | 音频超 55s | **默认转文字**，用户可改 `multi`；`audio.maxSeconds` 可配 | 体验 |
| Q10 | 代码适配器 | 用户目录 `.js` **默认关闭**；内置代码预设随包受信 | 安全 |
| Q11 | 默认值 | 全部进附录 B，可在配置里改；控制台折叠高级项 | 用户自主 |
| Q12 | SVP 对外 | 仅内部协议，**不新增 HTTP 端点** | 范围控制 |

### 13.2 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-12-06 | v1 | 初稿：分层、标准协议、热加载、超时 |
| 2026-12-06 | v2 | 按反馈重写：参数不透明、全部适配外置、简单自动化、默认值总表 |
| 2026-12-06 | v2.1 | 接受 Q1~Q12，补齐可执行验收标准（§14） |
| 2026-12-06 | v2.3 | 明确 DoD「src 0 厂商字段」的范围：核心四层（protocol/mapping/audio/engine）与 runtime 常规代码必须为 0；src/runtime/migrate.ts 是 0.1.15 字段搬运垫片，允许出现旧字段，随 0.3.0 一并删除。	ests/core/layering.test.ts 固化该例外。 |
| 2026-12-06 | v2.2 | P2 落地记录：`if`/`concat` 为管道过滤器；`Outcome.audio.extra` 承载多段；引擎故障统一产出 `text` Outcome（出口按 `degrade` 决定抛错/回文字）；旧 `backends` 编译为内存实例（不写盘）；`mapping` 额外支持分组讲者列表与 `data` 包装 |

---

## 14. 验收标准

### 14.1 验收原则

1. **可重复**：每条标准有 ID、操作、期望、验证方式；能自动化的必须自动化。
2. **双环境**：干净环境（新 `data`、无旧配置）与升级环境（0.1.15 配置）各跑一遍。
3. **双基准**：0.1.15 的行为基线 + 本任务书的目标（G1~G12）。
4. **门禁**：P0~P5 每阶段全绿才进入下一阶段；0.2.0 发布前 §14 全表通过。
5. **证据**：命令输出、测试报告、`vitsdebug` 输出、`npm pack` 清单；手工项留日志/录屏。
6. **不豁免**：P0/P1 问题不通过不得发布；P2 可延期但必须建 issue 并记录。

### 14.2 功能验收（F）

| ID | 验收项 | 操作 / 前置 | 期望结果 | 验证 | G |
| --- | --- | --- | --- | --- | --- |
| F01 | 参数不透明 | mock 适配器接收 `params: { foo: { bar: 1 }, emoji: "😀" }` 并合成 | wire 中原样出现；插件不改名/不校验/不丢键；`src` 搜不到厂商字段 | 单测 + grep | G8 |
| F02 | 零发版接入 | 新建 `adapterDir/demo/adapter.json + config.yml`，不写 TS；`vitsdebug adapters reload`；`vitspro` 合成 | ≤1s 变 active；`source=local`；正常出音频 | acceptance 脚本 | G1 |
| F03 | GPT 自动化 | mock GPT：首次银狼-开心；再次同档；换情绪；换模型 | 首次 set sovits + set gpt + tts；同档只 tts；换情绪只 tts 且 ref 路径变；换模型重新 set；`capture` 可读 | 场景测试 | G1/G3 |
| F04 | 代码适配器 | 加载 `presets/qq-voice`；mock OneBot session；合成 | `send_group_ai_record` 调一次；Outcome=`sent`；不再发 `h.audio` | 场景测试 | G2 |
| F05 | 预设 parity | 6 个预设各跑正常请求；HTTP 预设与 0.1.15 golden 对比，qq-voice 对比 OneBot 调用序列 | method/path/headers/body 逐字段一致（允许新增可选字段；密钥打码） | golden | G9 |
| F06 | 讲者解析 | manual / remote / both；多语言；重复名；`speaker_id`；`defaultSpeaker` | key 规则 `label/name_LANG`；id 稳定从 1 开始；默认档正确；重复不崩 | 单测 | G9 |
| F07 | 音频层 | WAV 拼接、mp3 多条、声明/实际格式不一致、空音频、56s、54s、参数不一致、无 session | WAV 拼一条；mp3 补发；嗅探优先；空=`EMPTY_AUDIO`；56s 文字；54s 音频；参数不一致多条；无 session 首段 + warn | 单测 + fake session | G7 |
| F08 | 集成契约 | `say`、`predict`、`vitspro -s/-m/-c`、`vitsbench`、`vits_say`、`<voice>` | 签名/返回/行为与 0.1.15 一致；工具与处理器仍工作 | 集成 + smoke | G9 |
| F09 | 热加载 | 新增/修改/删除/坏文件/覆盖预设/改 `config.yml`/在途请求 | 新增 ≤1s；坏文件保留旧版；删除下线；覆盖 source=local；在途用旧实例；`dispose` 一次 | 场景测试 | G11 |
| F10 | 诊断 | `last/why/adapters/config/detect/probe/migrate` | 字段齐全；能定位阶段/reason；`migrate --write` 产出可解析文件 | 手工 + 脚本 | G6 |
| F11 | 自动探测 | mock 3 种协议，`autoDetect`/`vitsdebug detect` | 并行、≤1.5s/请求、最高分胜出、`source=auto`、不发合成 | 场景测试 | G1/G3 |
| F12 | 旧配置迁移 | 用 0.1.15 五后端配置启动；`migrate --write`；重启 | 讲者数量/key/speaker_id 与旧版一致；新文件可启动；日志提示一次 | 迁移 fixture | G10 |
| F13 | 默认值 | 遍历附录 B 的键，设置边界值 | 全部存在、可读写；非法值报键名与范围；`vitsdebug config` 可见 | 配置测试 | G12 |

### 14.3 非功能验收（N）

| ID | 验收项 | 操作 / 前置 | 期望结果 | 验证 | G |
| --- | --- | --- | --- | --- | --- |
| N01 | 预算与取消 | 后端 hang 30s，`deadline=8s` | 8.0~8.5s 返回文字/错误；reason=`DEADLINE`；fake server 在 100ms 内看到连接关闭 | 时间断言 | G4/G5 |
| N02 | 请求路径零远端 | 预热后连续 100 次正常合成，统计适配器远端调用 | `listVoices`=0、探测=0；`prepare` 远端请求=0（缓存命中）；冷启动允许 1 次 | 计数器 | G3 |
| N03 | 排队与背压 | 100 并发，全局 4/实例 2，queue 2s | 不超并发；超时返回 `QUEUE_FULL`；内存不随请求线性涨 | 压测 | G4 |
| N04 | stateful 串行 | 两个不同模型并发请求同一 GPT 实例 | 服务端无 set/tts 交错；一个等待；最终路径正确 | mock 记录序列 | G5 |
| N05 | 性能 | 10k 次映射、10k 次解析、启动 6 预设 + 5 实例 | 映射 P95 <1ms；解析 <0.1ms；启动不高于 0.1.15 基线 +200ms | benchmark | G12 |
| N06 | 泄漏/长稳 | 连续 reload 100 次 + 1h 空闲 | 无重复监听/定时器；RSS 增长 <10%（GC 后）；无 unhandled | soak | — |
| N07 | 可观测 | 100 条混合请求（成功/超时/401/太长） | 100% 有 outcome 与 reason；ring 保留 100；日志不含密钥 | 脚本断言 | G6 |
| N08 | 配置边界 | 非法 deadline、负并发、超大 maxChars | 启动时报键名与范围；不进入半初始化状态 | 配置测试 | G12 |
| N09 | 平台 | Windows + Linux（Node 18/20/22） | watch 正常或降级轮询；无崩溃；热加载仍生效 | CI/手工 | — |
| N10 | 稳定性 | 全量 acceptance 跑 3 次 | 无 unhandledRejection / uncaughtException；结果一致 | 运行器 | — |

### 14.4 兼容与迁移验收（C）

| ID | 验收项 | 操作 / 前置 | 期望结果 | 验证 | G |
| --- | --- | --- | --- | --- | --- |
| C01 | 旧配置启动 | 0.1.15 的五后端配置原样启动 | 无报错；讲者数量/key/speaker_id 与旧版一致；合成可用 | 迁移 fixture | G10 |
| C02 | 旧文件模式 | `backendsFile` 旧 YAML 启动 | 同 C01；日志标 deprecated | fixture | G10 |
| C03 | 公开 API | 调 `say`/`predict`/`vitspro`/`vitsbench`/`vits_say`/`<voice>` | 签名/返回/权限/降级行为不变 | 集成 | G9 |
| C04 | 行为测试 | 迁移现有 212 条行为用例 + 18 smoke | 全部通过，最终 ≥212；纯类型/适配器单测等价迁移 | `npm run verify` | G9 |
| C05 | 旧 auto | 旧 `auto` 配置启动 | 生成 `source=auto` 实例；请求路径不探测；行为可用 | 场景 | G10 |
| C06 | 迁移产物 | `vitsdebug migrate --write` | 文件可解析；密钥仅在 `config.yml`；权限提示；重启等价 | 脚本 | G10 |
| C07 | 音频默认 | 55s 边界与覆盖 | 56s 默认文字；`oversize=multi` 时多条；54s 音频 | 场景 | G7 |
| C08 | ChatLuna | v1 工具 + v2 `<voice>` | 注册成功；order/prompt/降级不变；能出音频 | 集成 | G9 |

### 14.5 安全验收（S）

| ID | 验收项 | 操作 / 前置 | 期望结果 | 验证 |
| --- | --- | --- | --- | --- |
| S01 | 代码适配器 | 用户目录放 `.js`，默认启动 | 不加载；`vitsdebug adapters` 标 skipped；内置 `qq-voice` 仍加载 | 场景 |
| S02 | 路径穿越 | 符号链接/`../` 指向目录外 | 拒绝加载；日志给路径；不影响其它实例 | 单测 |
| S03 | 表达式注入 | 尝试 `process`/`require`/`eval`/超深嵌套/超长字符串 | 解析失败或拒绝；无代码执行；深度/长度限制生效 | 单测 |
| S04 | 密钥 | 日志、`vitsdebug config`、错误信息 | 密钥打码；`${ENV}` 不落日志；迁移文件权限提示 | 检查 |
| S05 | 文件限制 | 2MB adapter、超深 JSON、坏 YAML | 拒绝并保留旧版；不影响其它实例 | 单测 |

### 14.6 文档与交付验收（D）

| ID | 验收项 | 期望结果 | 验证 |
| --- | --- | --- | --- |
| D01 | 10 分钟教程 | 未接触过项目的人按 readme 成功接入一个 mock HTTP TTS | 观察/录屏 |
| D02 | 适配器规范 | `docs/adapter-spec.md` 覆盖字段、DSL、示例、错误码、限制 | 评审 |
| D03 | 迁移指南 | 0.1.15 → 0.2.0 步骤、旧字段映射、回滚办法 | 评审 |
| D04 | issue 模板 | `.github/ISSUE_TEMPLATE/adapter-request.yml` 可提交，字段齐全 | 提交测试 |
| D05 | npm 包内容 | `npm pack` 含 `presets/`、`docs/`、`lib/`、readme；不含 node_modules/tests/密钥 | 清单检查 |
| D06 | CHANGELOG | 标 breaking、迁移、默认值变化、删除项 | 评审 |
| D07 | 证据包 | 验收记录、测试输出、`npm pack` 清单、关键日志 | 归档 |

### 14.7 阶段门禁

| 阶段 | 必须通过 | 证据 |
| --- | --- | --- |
| P0 | 212 行为用例 + 18 smoke 基线；5 后端 golden；`docs/baseline.md` | `npm run verify` 输出 |
| P1 | F01、N01、N10、S03；核心 0 个 `koishi` import；mock 全链路 | 单测 + grep |
| P2 | F02~F06、F09、F11、F12、C01~C06、N02~N04；6 预设加载；旧配置迁移 | acceptance + smoke |
| P3 | F07、N05；WAV/MP3/OGG/空/超时矩阵 | 音频测试报告 |
| P4 | F10、N07、D02~D04；探测不在请求路径 | 场景 + 日志 |
| P5 | §14 全表；干净环境 + 升级环境；`npm pack`；D05~D07 | 验收记录 + 发布清单 |

### 14.8 验收流程

1. **冻结基线**：在 0.1.15 上跑 `npm run verify`，保存 212/18 输出与 5 后端 golden。
2. **准备环境**：
   - 干净环境：新 `data`，无旧配置，按 readme 从零配置。
   - 升级环境：复制 0.1.15 的 `data` 与配置，安装 0.2.0。
3. **自动验收**：`npm ci && npm run verify`；新增 `npm run acceptance`（P1 起提供）跑 F/N/C/S 的自动化子集。
4. **手工验收**：热加载增/改/删/坏文件；控制台配置；`vitsdebug` 全部子命令；D01 教程由非作者完成。
5. **升级演练**：0.1.15 启动 → 升级 0.2.0 → 检查讲者/key/speaker_id → 发一条语音 → `migrate --write` → 清旧配置 → 重启。
6. **证据归档**：结果写入 §14.11 模板，附命令输出、日志、`npm pack` 清单。
7. **签署**：维护者 + 至少一名测试者；P0/P1 全绿才可发布。
8. **发布**：按 §9.4；发布前不得提交半成品或上传测试包。

### 14.9 预设验收矩阵

| 预设 | 正常 | 401/403 | 空响应 | 超时 | 特殊 |
| --- | --- | --- | --- | --- | --- |
| vits-simple-api | ✓ | ✓ | ✓ | ✓ | 讲者类型端点、参考音频文件 |
| gsv-api | ✓ | ✓ | ✓ | ✓ | 角色列表、情绪、wav/ogg |
| fish-audio | ✓ | ✓ | ✓ | ✓ | base64/url 响应、params 透传 |
| gpt-sovits-v1 | ✓ | ✓ | ✓ | ✓ | v1 字段、GET |
| gpt-sovits-v2 | ✓ | ✓ | ✓ | ✓ | 切模、derive 路径、缓存 |
| qq-voice | ✓ | — | — | — | session 发送、无 session 报错 |

### 14.10 完成定义（DoD）

- [ ] F01~F13 全部通过，且有自动化或明确手工记录。
- [ ] N01~N10 全部通过；N06 长稳无泄漏。
- [ ] C01~C08 全部通过；升级演练完成。
- [ ] S01~S05 全部通过；无高危问题。
- [ ] D01~D07 全部通过；文档可操作。
- [ ] P0~P5 门禁全绿；无 P0/P1 未关闭问题。
- [ ] `src` 0 个厂商字段；核心 0 个 `koishi` import。
- [ ] 6 个预设从 `presets/` 加载；同名用户目录可覆盖。
- [ ] 默认值总表与 Schema 一致；`vitsdebug config` 可查。
- [ ] `npm run verify` 全绿；CHANGELOG 记录 breaking 与迁移。

### 14.11 验收记录模板

| 项 | 填写 |
| --- | --- |
| 版本 / commit |  |
| 环境 | OS / Node / Koishi / 干净或升级 |
| 执行人 / 日期 |  |
| 执行命令 |  |
| 结果 | 通过 / 失败（附 ID） |
| 证据 | 日志、测试输出、`npm pack` 清单 |
| 结论 | 通过 / 有条件通过 / 不通过 |

### 14.12 不通过处理

- **P0 阻断**：停止进入下一阶段，修复后重跑全部门禁。
- **P1 阻断**：发布前必须修复；确需豁免，需维护者 + 测试者书面同意并建 issue。
- **P2 可延期**：记录 issue，不影响 0.2.0；在 0.2.x 修复。
- 同一验收项连续两次失败，回到设计评审，不带病推进。

---

## 附录 A：现状模块清单

| 文件 | 行数 | 现状 | 目标 |
| --- | ---: | --- | --- |
| `src/core/pipeline.ts` | 1025 | 编排/讲者/超时/熔断/发送 | 拆到 engine，删除类 |
| `src/core/detect.ts` | 372 | 硬编码探测 | 删除，预设 `probe` |
| `src/config.ts` | 515 | 5 套厂商 Schema | 通用配置 + 默认值表 |
| `src/types.ts` | 266 | 5 个 Backend + 厂商参数 | protocol 类型 + 不透明 params |
| `src/adapters/vits-simple-api.ts` | 392 | 适配器类 | `presets/vits-simple-api` |
| `src/adapters/gpt-sovits2.ts` | 428 | 适配器类 | `presets/gpt-sovits-v1/v2` |
| `src/adapters/gsv-api.ts` | 210 | 适配器类 | `presets/gsv-api` |
| `src/adapters/fish-audio.ts` | 83 | 适配器类 | `presets/fish-audio` |
| `src/adapters/qq-voice.ts` | 54 | 适配器类 | `presets/qq-voice`（代码） |
| `src/adapters/base.ts` | 223 | 适配器基类 | 拆分到 protocol/mapping/host |
| `src/core/estimator.ts` | 163 | 测速 | engine |
| `src/core/breaker.ts` | 209 | 熔断 | engine（重写） |
| `src/core/scheduler.ts` | 51 | 并发/超时 | engine（重写） |
| `src/core/plan.ts` | 65 | 决策 | engine |
| `src/core/split.ts` | 234 | 切片 | engine |
| `src/core/normalize.ts` | 237 | 归一化 | engine（文本） |
| `src/core/merge.ts` + `wav.ts` | 177 | WAV 拼接 | audio |
| `src/core/length.ts` | 72 | 字数 | engine |
| `src/core/notice.ts` | 40 | 提示节流 | engine/observability |
| `src/core/errors.ts` | 89 | 错误 | protocol |
| `src/core/refresh.ts` | 71 | 后台重试 | engine（后台） |
| `src/service.ts` | 102 | vits 服务 | runtime |
| `src/index.ts` | 174 | 装配 | runtime |
| `src/commands/*` | 412 | 指令 | runtime |
| `src/chatluna/*` | 253 | v1 工具 / v2 处理器 | runtime |

## 附录 B：默认值总表

> 所有值都可在配置中找到；控制台只显示常用项，其余在「高级」折叠组。`vitsdebug config` 打印生效值。

| 分类 | 配置键 | 默认 | 说明 |
| --- | --- | ---: | --- |
| 总预算 | `budget.deadlineMs` | 45000 | 单请求总预算；必须小于外层超时 |
| 总预算 | `budget.toolDeadlineMs` | 30000 | 工具路径覆盖 |
| 总预算 | `budget.serviceDeadlineMs` | 45000 | 服务/渲染路径覆盖 |
| 总预算 | `budget.commandDeadlineMs` | 45000 | 指令路径覆盖 |
| 阶段 | `budget.queueMs` | 2000 | 排队等待上限 |
| 阶段 | `budget.resolveMs` | 200 | 讲者解析（纯内存） |
| 阶段 | `budget.prepareMs` | 10000 | 预处理总预算 |
| 阶段 | `budget.prepareStepMs` | 5000 | 单步预处理 |
| 阶段 | `budget.prepareBlocking` | true | 预处理是否阻塞本次请求 |
| 阶段 | `budget.connectMs` | 3000 | 建连 |
| 阶段 | `budget.firstByteMs` | 20000 | 首字节基准 |
| 阶段 | `budget.firstByteMinMs` | 5000 | 首字节下限 |
| 阶段 | `budget.firstByteMaxMs` | 30000 | 首字节上限 |
| 阶段 | `budget.idleMs` | 10000 | 流式空闲 |
| 阶段 | `budget.reserveMs` | 200 | 留给拼接/发送/日志 |
| 重试 | `retry.max` | 1 | 额外重试次数 |
| 重试 | `retry.baseMs` | 300 | 退避基数 |
| 重试 | `retry.maxDelayMs` | 2000 | 退避上限 |
| 重试 | `retry.jitterMs` | 200 | 抖动 |
| 并发 | `queue.maxConcurrent` | 4 | 全局并发 |
| 并发 | `queue.perInstance` | 2 | 每实例并发 |
| 并发 | `split.concurrency` | 2 | 分段并发 |
| 熔断 | `breaker.failureThreshold` | 3 | 失败次数 |
| 熔断 | `breaker.windowMs` | 60000 | 统计窗口 |
| 熔断 | `breaker.windowSize` | 20 | 窗口样本数 |
| 熔断 | `breaker.failureRate` | 0.5 | 失败率阈值 |
| 熔断 | `breaker.cooldownMs` | 30000 | 初始冷却 |
| 熔断 | `breaker.maxCooldownMs` | 600000 | 冷却上限 |
| 熔断 | `breaker.authCooldownMs` | 300000 | 鉴权失败冷却 |
| 熔断 | `breaker.halfOpenLeaseMs` | 10000 | 半开租约 |
| 文本 | `text.stripMarkdown` | true | 去 Markdown |
| 文本 | `text.stripEmoji` | true | 去 emoji |
| 文本 | `text.newlineAs` | `space` | 换行处理 |
| 切片 | `split.mode` | `zh_period` | 切片标点 |
| 切片 | `split.maxSegmentChars` | 120 | 单段上限 |
| 切片 | `split.minSegmentChars` | 8 | 单段下限 |
| 切片 | `split.maxSegments` | 8 | 段数上限 |
| 切片 | `split.allowFallback` | true | 找不到标点时退让 |
| 文本 | `toolCall.minChars` | 2 | 工具路径最小字数 |
| 文本 | `toolCall.maxChars` | 300 | 工具路径最大字数 |
| 文本 | `command.maxTextChars` | 2000 | 指令/服务路径上限 |
| 基准 | `bench.enabled` | true | 允许 vitsbench |
| 基准 | `bench.ladder` | `[6,12,24]` | 长度阶梯 |
| 基准 | `bench.repeat` | 2 | 每档重复次数 |
| ChatLuna | `chatlunaV2.enabled` | true | 接管 `<voice>` |
| ChatLuna | `chatlunaV2.order` | 100 | 处理器优先级 |
| ChatLuna | `chatlunaV2.maxChars` | 300 | v2 文本上限 |
| 音频 | `audio.maxSeconds` | 55 | 单条语音上限 |
| 音频 | `audio.oversize` | `text` | 超限策略，默认转文字 |
| 音频 | `audio.gapMs` | 300 | 拼接静音 |
| 音频 | `audio.fadeMs` | 0 | 淡入淡出 |
| 音频 | `audio.normalizePeak` | false | 峰值归一 |
| 音频 | `audio.transcode` | `off` | 转码开关 |
| 音频 | `audio.ffmpegPath` | `''` | 可选 ffmpeg 路径 |
| 音频 | `audio.cache` | `off` | 缓存开关 |
| 音频 | `audio.cacheTtlMs` | 3600000 | 缓存 TTL |
| 音频 | `audio.cacheMaxEntries` | 100 | 缓存条数 |
| 音频 | `audio.secondsPerChar` | 0.18 | 时长粗估（仅上限保护） |
| 估算 | `estimator.samples` | 32 | 环形样本 |
| 估算 | `estimator.minSamples` | 4 | 拟合下限 |
| 估算 | `estimator.penaltyCap` | 1.2 | 惩罚上限 |
| 估算 | `estimator.suggestMinMs` | 5000 | 建议下限 |
| 估算 | `estimator.suggestMaxMs` | 60000 | 建议上限 |
| 估算 | `estimator.factor` | 2.0 | 建议倍数 |
| 估算 | `estimator.overheadMs` | 800 | 固定开销 |
| 观测 | `log.ringSize` | 100 | 请求记录条数 |
| 观测 | `notice.intervalMs` | 600000 | 同原因提示间隔 |
| 观测 | `notice.mode` | `session` | 提示对象 |
| 适配器 | `adapterDir` | `data/local-vitspro/adapters` | 用户实例目录 |
| 适配器 | `adapterWatch` | true | 目录监听 |
| 适配器 | `allowCodeAdapters` | false | 代码适配器开关 |
| 适配器 | `enablePresets` | true | 启用内置预设 |
| 适配器 | `autoDetect.enabled` | false | 后台自动识别 |
| 适配器 | `autoDetect.timeoutMs` | 1500 | 单探针超时 |
| 适配器 | `adapterWatchDebounceMs` | 250 | 文件去抖 |
| 适配器 | `adapterPollMs` | 5000 | 不支持递归 watch 时的轮询间隔 |
| 适配器 | `adapterVoiceRefreshDebounceMs` | 500 | 讲者刷新去抖 |
| 适配器 | `adapterMaxFileBytes` | 1048576 | 单文件上限 |
| 适配器 | `adapterMaxSteps` | 8 | prepare 步数 |
| 适配器 | `adapterMaxStateKeys` | 100 | capture 键数 |
| 适配器 | `adapterDisposeTimeoutMs` | 5000 | 旧实例回收 |
| 讲者 | `voices.ttlMs` | 60000 | 列表 TTL |
| 讲者 | `voices.retryMs` | 5000 | 失败重试间隔 |
| 讲者 | `voices.startupDelayMs` | 5000 | 启动首次延迟 |
| 讲者 | `voices.maxBackoffMs` | 120000 | 后台退避上限 |

## 附录 C：术语

| 术语 | 含义 |
| --- | --- |
| SVP | 本插件的标准语音协议（Standard Voice Protocol），当前 `svp/1` |
| 参数档 profile | 一个命名的 `params` 集合；`voice` 的实际含义 |
| 不透明参数 | 插件不解释、只透传的 JSON 对象 |
| 定义 definition | `adapter.json` / `adapter.js`，描述协议映射与自动化 |
| 实例 instance | `config.yml`，描述地址、密钥、启用状态、参数档 |
| 预设 preset | `presets/` 下随包发布的内置定义 |
| 四向映射 | 请求去、响应回、讲者回、错误回 |
| capture | 把响应写回适配器状态，供后续请求使用 |
| Deadline | 请求的总预算与取消信号 |
| Outcome | 请求的最终结果：audio / text / sent / error |
| Reason | 为什么得到这个 Outcome 的稳定原因码 |
| 打回 | 没有音频产出、请求被提前结束（含转文字与报错） |
| stale-while-revalidate | 用旧讲者快照先服务，后台刷新 |
