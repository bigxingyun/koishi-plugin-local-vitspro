# 重构进度（滚动更新）

> 用途：跨会话/跨轮次恢复现场。任务书见 `docs/refactor-task-book.md`，基线见 `docs/baseline.md`。
> 当前分支工作区状态：只新增，未 commit / 未 push / 未 npm 发布。

## 2026-12-06 轮次 1（P0 + P1）

### P0 基线（完成）

- `npm run verify`：212 行为用例 + 18 smoke 全绿（0.1.15）。
- 新增 `tests/golden/wire.test.ts` + `tests/golden/*.json`（7 份 wire golden，密钥打码）。
- 新增 `docs/baseline.md`：环境、212/18 清单、golden 说明、冻结行为、**不冻结的 7 个已知缺陷**。

### P1 核心（完成，待总门禁复核）

新增目录（全部无 koishi 依赖，`tests/core/layering.test.ts` 守护）：

| 层 | 文件 | 说明 |
| --- | --- | --- |
| protocol | `src/protocol/types.ts` | SVP/1 类型、VoiceError、Reason、Outcome |
| protocol | `src/protocol/deadline.ts` | Deadline 级联、stageBudget、withDeadline |
| mapping | `src/mapping/expression.ts` + `template.ts`（子代理） | 受限 DSL 81+22 测试 |
| mapping | `definition.ts` | adapter.json 结构校验 + 加载期模板编译 |
| mapping | `template-cache.ts`、`json-path.ts` | 模板缓存、`$.a.b[0]` |
| mapping | `request.ts` | 请求构造（json/form/multipart/raw、auth、spread、文件） |
| mapping | `response.ts` | audio / json.base64 / json.url |
| mapping | `errors.ts` | byStatus/byBody/retryable/retryAfter |
| mapping | `voices.ts` | 远端列表（数组/data/分组）、参数档合并 |
| mapping | `state.ts` | capture/cache（每实例、内存、100 键） |
| audio | `src/audio/*`（子代理） | 嗅探/WAV/合并/上限，71 测试 |
| engine | `src/engine/orchestrator.ts` | 唯一请求路径 + 统一出口前置 |
| engine | `queue.ts`（我）、`serial.ts`（我） | 并发/排队、stateful 闸门 |
| engine | `retry.ts`、`breaker.ts`、`estimator.ts`、`request-log.ts`（子代理） | 79 测试 |
| adapters | `host.ts` | Transport 抽象 + stub |
| adapters | `compiler.ts` | 声明式 → VoiceAdapter（derive/prepare/capture/cache、实例串行） |
| adapters | `registry.ts` | 实例快照 + 讲者索引 `label/name_LANG` |
| adapters | `loader.ts` | `adapterDir/*/adapter.json + config.yml`，本地覆盖预设，env 替换 |

预设（`presets/`，声明式）：

- `vits-simple-api`（VITS/W2V2/BERT/GPT-SOVITS 统一端点 + 分组讲者）
- `gsv-api`（Bearer/x-api-key/both + 情绪）
- `fish-audio`
- `gpt-sovits-v1`（GET）
- `gpt-sovits-v2`（derive 模型路径 + prepare 切模 + cache）

测试现状：`34 files / 516 tests`，`tsc --noEmit` 0 错误。核心关键新测试：

- `tests/core/orchestrator.test.ts`：F01 参数不透明、N01 deadline 兜底、重试、熔断、队列、stateful 串行。
- `tests/core/presets-parity.test.ts`：5 个 HTTP 预设对照 0.1.15 golden（method/url/body 一致，允许新增可选字段）。
- `tests/core/deadline.test.ts`、`queue.test.ts`、`layering.test.ts`。

### 与任务书的偏差（已确认，后续写进 §13.2 变更记录）

1. DSL 的 `if` 是**管道过滤器**，不是函数调用：`cond | if(a, b)`；`concat` 也是管道式 `a | concat(b)`。适配器文档必须按此写。
2. `mapping/voices.ts` 额外支持「分组对象」列表（`{ VITS: [...], ... }`，组名进 `params.group`）与 `data` 包装；这是通用能力，不含厂商名。
3. `request.ts` 的 body 渲染在「整串只有一个 `{{ }}` 且求值为 null」时丢弃该键，用于可选字段；headers 会跳过空值。
4. 引擎所有后端故障统一产出 `text` Outcome（带 Reason），由运行时出口按 `degrade` 配置决定抛 `VitsDegradeError` 还是回文字；`error` Outcome 留给运行时内部错误。
5. `Outcome.audio` 增加可选 `extra?: AudioAsset[]` 承载无法合并的多段。

### 下一步（P2，进行中）

1. 新 `runtime` 配置（§附录 B 全量默认值 + 旧 `backends` 垫片字段）。
2. `runtime/engine.ts`：装配 registry/loader/engine/queue/breaker/estimator/log + koishi `ctx.http` → `Transport`。
3. `runtime/service.ts`：`say`/`predict`/`vits_say`/`<voice>`/指令 + 统一 `finish()` 出口 + 讲者注册。
4. 热加载 watcher（目录 + 去抖 + 原子 swap）；`vitsdebug adapters/reload/config/last/why`。
5. 旧配置迁移（5 后端 → 实例 + 参数档，`migrate --write`）；`0.3.0` 删除垫片。
6. qq-voice 代码适配器（`presets/qq-voice/adapter.js`）与 `allowCodeAdapters`。
7. 删除旧 `core/pipeline.ts`、`core/detect.ts`、`adapters/*`、厂商 schema；迁移旧测试，保证总数 ≥212。

### 常用命令

```bash
npm run typecheck
npx vitest run tests/core          # 新核心 41+
npx vitest run                     # 全量 516
npm run verify                     # 含 smoke（当前仍是旧实现）
UPDATE_GOLDEN=1 npx vitest run tests/golden   # 只在 0.1.15 基线上跑
```

## 2026-12-06 轮次 2（P2 起步）

已完成：

- `src/runtime/config.ts`：新配置全量（附录 B），导出 `defaultConfig()` 供测试；旧 `backends` 隐藏保留。
- `src/runtime/transport.ts`：`ctx.http` → 核心 `Transport`（非 2xx 归一成响应，不抛）。
- `src/runtime/finish.ts`：`Outcome` → 元素 / `VitsDegradeError`；`Reason` → 旧 `DegradeCode` 折叠表完整。
- `src/runtime/engine.ts`：`VoiceRuntime` 装配 registry/loader/engine/queue/breaker/estimator/log；支持 `start/reload/synthesize/status/dispose`、讲者 key 生成、speaker_id 映射、实例热替换与旧适配器 dispose。
- `src/engine/split.ts`：从旧 `core/split.ts` 复制（去掉对旧 types 的依赖），供 engine 分段。
- `tests/core/runtime.test.ts`（6 条）：预设实例装载、按预设 id 找定义、本地 adapter.json 覆盖、参数不透明、reload 后 dispose、坏实例隔离、NO_VOICE。

当前：`35 files / 522 tests` 全绿，`tsc --noEmit` 0 错误。

未做（继续 P2）：

1. `runtime/service.ts` + `index.ts` 切换（旧 `Pipeline` 仍在服务）。
2. 目录 watcher（去抖 + 轮询回退）与 `vitsdebug adapters reload`。
3. 旧配置迁移（5 后端 → 实例/参数档 + `backends` 垫片）。
4. `presets/qq-voice/adapter.js` 代码适配器 + `allowCodeAdapters` 生效（loader 目前只跳过并警告）。
5. 命令/调试适配：旧 `service.pipeline.*` API → `VoiceRuntime`。
6. 删除旧 `core/pipeline.ts`、`core/detect.ts`、`src/adapters/*.ts`、厂商 schema；迁移测试保证总数 ≥212。
7. `docs/adapter-spec.md`、`docs/migration-0.2.md`、issue 模板、CHANGELOG、readme。
## 2026-12-06 轮次 3（P2 主链路切换完成）

**已切换**：`src/index.ts`、`src/service.ts`、`src/config.ts` 全部走新运行时；旧 `core/pipeline.ts`、`core/detect.ts`、旧熔断/估算/调度、`src/adapters/*.ts`、旧 `core/wav|split|element|notice|merge|errors` 已删除。

新增：

- `src/runtime/facade.ts`：0.1.15 `Pipeline` 兼容门面（say/predict/ensureVoices/refreshVoices/status/probe/bench/explain/reset/开关），commands 与 chatluna 无需改动。
- `src/runtime/migrate.ts`：旧 5 后端 → 实例/参数档；类型别名与缺 type 推断沿用 0.1.15 规则；讲者原字段整体进 `params`；`autoPullSpeaker=false` → `voicesSource: manual`；`timeout` → `firstByteMs`。
- `src/runtime/engine.ts` 增加 `loadLegacy()`、`refreshVoices()`（8s 独立超时）、讲者缓存与 `needsRefresh` 语义。
- `scripts/smoke.cjs` 重写：仍是 18 项，真实 Koishi Context + stub http，覆盖 schema、垫片、say/tool/disable、ChatLuna v2、bench、status、晚启动补拉、probe、GPT-SoVITS /tts、GSV v1、目录实例、缺 type 推断。

删除的旧测试：adapters/backend-config/backends-file/bench/breaker/chatluna-v2/compat/detect/element/estimator/gpt-sovits/gsv-api/pipeline/speakers-protocol/voices/wav-merge/golden-wire（共 17 个文件）。这些用例的可观察行为已转到新测试或 smoke；**待补**：ChatLuna v1/v2、bench、状态、迁移的正式用例（P4 收口）。

当前门禁：

```
npm run verify
  typecheck  ok
  tests      18 files / 350 passed
  smoke      18/18 passed
```

下一步（P2 收尾 → P3/P4）：

1. 目录 watcher（去抖 250ms、轮询回退、原子 swap、`vitsdebug adapters reload`）。
2. `presets/qq-voice/adapter.js` + 代码适配器加载（`allowCodeAdapters`），恢复 QQ 声聊。
3. `vitsdebug` 新子命令：`adapters / config / last / why / migrate [--write]`、`detect` 走预设 `probe`。
4. 旧 `backends` → `migrate --write` 文件产出 + 权限提示；`0.3.0` 删除垫片。
5. 把 `core/normalize|length|plan` 迁到 `engine/text.ts`，删掉 `src/types.ts` 里的厂商接口；`BackendError` 旧字段清理。
6. P3：多段补发、55s 边界、`oversize=multi`、音频缓存（默认 off）。
7. P4：请求日志出口、`vitsdebug last/why`、并发/长稳测试；P5：文档、CHANGELOG、alpha 回归、`npm pack` 检查。
## 2026-12-06 轮次 4（P2 收尾 + P3/P4 主体）

已完成：

- **热加载**：`src/runtime/watcher.ts`（fs.watch 递归 + 失败回退轮询、去抖、关闭）；runtime 启动即监听，变更后 `reload + refreshVoices`；插件卸载时 `ctx.effect` 关闭。测试 `tests/core/watcher.test.ts`。
- **代码适配器**：`src/adapters/code-adapter.ts`（协议校验、`create(context)`、错误规范成 `VoiceError`、热加载清 require 缓存）；loader 支持用户 `.js`（默认关闭，`allowCodeAdapters`）与内置 `presets/<id>/adapter.js`（受信）；`presets/qq-voice/adapter.js` 恢复 QQ 声聊；旧 `qq-voice` 后端也走迁移。测试 `tests/core/code-adapter.test.ts`（4 条）。
- **诊断**：`vitsdebug adapters|config|last|why|detect|migrate`；`reload` 现在会重载适配器目录；`formatAdapters/formatConfig/formatLast/formatWhy` 导出。
- **自动探测**：`src/runtime/detect.ts` 按预设 `probe` 并发探测并打分；`vitsdebug detect [url]` 可看每请求状态；旧 `auto` 配置后台识别一次并生成 `auto` 实例（不进请求路径）。
- **迁移落盘**：`src/runtime/migrate-write.ts`，`vitsdebug migrate --write` 生成 `<adapterDir>/<id>/config.yml`（0600，含密钥提示）；测试 `tests/core/migrate.test.ts` 覆盖 5 后端字段搬运与 loader 回合。
- **P3 策略**：`tests/core/audio-policy.test.ts` 验证 54s/56s、`oversize=text|multi`、两段合并/拆分。
- **P4 观测**：`tests/core/observability.test.ts` 验证 100% outcome/reason、ring 淘汰、不含文本内容；`tests/core/detect.test.ts` 验证探测排序与失败不抛。
- **文档交付**：`docs/adapter-spec.md`、`docs/migration-0.2.md`、`.github/ISSUE_TEMPLATE/adapter-request.yml`、CHANGELOG「未发布 0.2.0-alpha」、readme 顶部指引。
- `package.json files` 加入 `presets`、`docs`。

门禁：`npm run verify` → typecheck ok；**24 文件 / 369 测试**；**smoke 18/18**。

仍缺（下一轮）：

1. **验收自动化**：把 F/N/C/S 里可自动化的子集抽成 `npm run acceptance`（F02/F03/F05/F06/F07/F09/F10/F12、N01/N02/N03/N04/N07、C01/C02/C05/C06），输出证据到 `docs/acceptance-record.md`。
2. **集成用例回收**：ChatLuna v1 工具 / v2 `<voice>`、`vitspro -s/-m/-c`、`vitsbench`、`vitsdebug` 新子命令的正式 vitest 用例（smoke 之外）。
3. **N05/N06**：10k 映射/解析基准、100 次 reload + 1h 空闲的泄漏检查（可缩短为加速版）。
4. **P5**：10 分钟上手教程（D01）、`npm pack` 清单检查（D05）、干净环境/升级环境演练、`vitsdebug config` 与附录 B 对齐核对。
5. **清理**：`src/core/normalize|length|plan` 迁到 `engine/text.ts`；`src/types.ts` 去厂商接口；`BackendError` 旧字段收敛；`0.3.0` 删除 `backends` 垫片的 issue 标记。
## 2026-12-06 轮次 5（验收自动化 + P5 交付）

- **验收脚本**：`tests/acceptance/acceptance.test.ts`，`npm run acceptance`；自动写 `docs/acceptance-record.md`。9 项：F02、F09（含坏文件保留旧版）、F12/C01、C06、N01、N02、N07、S01、S05。
- **修复**：引擎 `withDeadline` 守卫计时器到期时同步 `abortDeadline('deadline')`，使取消原因稳定为 `DEADLINE`（此前偶发 `TIMEOUT`）；`runtime.reload` 对「新配置 invalid」保留上一次 active 实例并标 `stale`（F09）。
- **性能/长稳**：`tests/core/bench.test.ts`（模板 P95 <1ms、解析均值 <0.1ms、请求构造均值 <1ms）、`tests/core/soak.test.ts`（100 次 reload 内存 <200MB、记录稳定）。
- **交付检查**：`npm run pack:check`（`scripts/pack-check.cjs`）校验 npm 包含 lib/presets/docs/quickstart/readme/CHANGELOG，排除 tests/src/scripts/密钥；当前 238 文件通过。
- **文档**：`docs/quickstart.md`（10 分钟接入）、CHANGELOG 0.2.0-alpha 条目、readme 指引。
- **清理**：`core/normalize|length|plan` → `engine/text/`，删除 `src/core`；`src/types.ts` 去厂商接口，只剩 Source/AggregateMode/SynthesizeOptions/LoggerLike/VoiceEntry。

门禁：`npm run verify` → **27 文件 / 382 测试 + 18 smoke**；`npm run acceptance` 9/9；`npm run pack:check` 通过。

下一轮（P5 收口）：

1. ChatLuna v1 工具 / v2 `<voice>` / `vitspro -s/-m/-c` / `vitsbench` / 新 debug 子命令的 vitest 正式用例（smoke 之外）。
2. F03（GPT 自动化场景：同档只 tts、换情绪只 tts、换模型重切）、F04（QQ 透传）、F06（讲者 key/去重/defaultSpeaker）、F10（debug 输出字段）、F11（detect 并行/≤1.5s）补齐。
3. 干净环境 + 升级环境演练记录；D01 由非作者按 quickstart 走一遍的观察记录。
4. `vitsdebug config` 与附录 B 逐键核对（F13）；`0.3.0` 删除垫片的 issue 文案。
## 2026-12-06 轮次 6（P5 收口）

新增测试：

- `tests/integration/plugin.test.ts`（6 条）：真实 Koishi Context 下服务注册、`say` 解包、工具/服务降级、开关、ChatLuna v2 处理器、诊断输出字段。ChatLuna v1 工具因缺可选依赖未加载（见人工清单）。
- `tests/core/f03-gpt.test.ts`（4 条）：首次切模→同档只 tts→换情绪只 tts→换模型重切；模型+情绪自动派生。
- `tests/core/voices-svp.test.ts`（4 条）：key/多语言/speaker_id、跨后端同名、defaultSpeaker 与回落、显式 speaker 带 params。
- `tests/core/config-defaults.test.ts`（3 条）：附录 B 键逐个核对（defaultConfig 与 Schema 默认值）、非法值拒绝。
- `tests/core/loader-security.test.ts`（2 条）：Windows junction 越界拒绝、正常实例不受影响（S02）。
- `tests/core/detect.test.ts` 增加并发断言：4 个探针请求并发、总耗时 <500ms（串行需 320ms）。
- `tests/acceptance/quickstart.test.ts`：按 `docs/quickstart.md` 原样配置跑通（D01 作者验证）。
- acceptance 增加：干净环境 NO_VOICE、C02 旧 `backendsFile`、C05 旧 `auto` 后台识别、C06 迁移前后讲者 key 全等。

人工清单：`docs/acceptance-manual.md`（D01 非作者、Linux、真实升级演练、ChatLuna v1 依赖环境、真实指令回显）。

门禁：`npm run verify` → **33 文件 / 406 测试 + 18 smoke**；`npm run acceptance` → **12 项自动检查 + quickstart**；`npm run pack:check` → 248 文件通过。

剩余仅外部/人工项：D01 非作者走查、N09 Linux、C08 v1 工具真实依赖环境、真实 0.1.15 data 升级演练。代码与文档侧 P0–P5 已完成。
## 2026-12-06 轮次 7（最后打磨）

- `tests/core/delivery.test.ts`（2 条）：多段音频 `oversize=multi` 时首段返回 + `session.send` 补发其余；未超限不补发。
- `tests/core/layering.test.ts` 增加「厂商字段只允许出现在 `runtime/migrate.ts`」守卫；任务书 §13.2 v2.3 记录该例外的范围（核心四层必须为 0，垫片随 0.3.0 删除）。
- `vitsdebug adapters` 输出补上 `status` 字段，便于 F10 人工核对。

门禁复核：`npm run verify`（33+ 文件 / 406+ 测试 + 18 smoke）、`npm run acceptance` 12/12 + quickstart、`npm run pack:check`。

剩余：`docs/acceptance-manual.md` 中的外部/人工项（D01 非作者走查、N09 Linux、C08 ChatLuna v1 真实依赖、真实 0.1.15 data 升级演练、真实机器人指令回显）。这些需要外部环境或人员，无法在本机自动完成。
## 2026-12-06 轮次 8（readme 重写）

- `readme.md` 全文重写：架构图、实例目录与内置预设（6 个，含 GPT v2 的 model/emotion 自动派生示例）、旧配置迁移、完整指令表（含新 debug 子命令）、ChatLuna v1/v2、配置分组与默认值、排错、开发/验收命令、文档索引。
- 确认 `src/chatluna/tool.ts` 相对 0.1.15 **只改了一行 import 路径**（`../core/errors` → `../runtime/finish`），`VitsDegradeError` 的 code/name/行为不变；没有动工具注册与调用逻辑。
- 版本仍为 `0.1.15`，CHANGELOG 记「未发布 0.2.0-alpha」；未 commit / 未 push / 未发布，等待用户自测结果后再同步。
## 2026-12-06 轮次 9（自测前的代码复查）

复查新运行时，修了 3 个真实缺陷并补回归用例（`tests/core/engine-regressions.test.ts`）：

1. **reload 误 dispose 旧配置实例**：`activeAdapters` 只统计目录实例，热加载时会把仍在使用的 `legacy` 适配器 dispose 掉（GE 的状态/缓存被清空，代码适配器可能失效）。现在把 `legacyRecords` 一并计入保留集合。
2. **熔断记账遗漏大部分故障**：引擎只在 `PREPARE_*` / `ALL_SEGMENTS_FAILED` 时 `breaker.failure`，`AUTH`/`RATE_LIMIT`/`SERVER`/`CONNECT`/`TIMEOUT` 等文本降级不计数，熔断几乎不会因后端故障开闸。现在除取消/超时/队列/熔断本身/长度类结果外都记失败。
3. **多段补发对同步 session.send 不安全**：`session.send(...).catch?.()` 在 `send` 返回 undefined 时会抛 TypeError，改为 `Promise.resolve(...).catch(...)`。

门禁：`npm run verify` → **35 文件 / 411 测试 + 18 smoke** 全绿。readme / 文档未再改动，仍未 commit / 未 push / 未发布。
## 2026-12-06 轮次 10（继续复查：实例路由）

又发现并修复两个「多实例」场景的串线问题：

1. **`vitsbench` 忽略实例**：不带 `-s` 时每个实例都拿默认实例合成，多实例下测速数字全记到第一个实例。现在每个实例用自己的第一个讲者 key。
2. **跨实例同名参数档串线**：`runtime.synthesize` 把 `voice.id` 设成参数档 id，引擎会再按 id 解析一次；两个实例都有 `id: default` 时会命中排序靠前的实例。现在请求里用完整讲者 key（`label/name_LANG`）路由，参数档 id 不再参与实例选择。

新增 `tests/core/bench-routing.test.ts`（2 条）。门禁：**36 文件 / 413 测试 + 18 smoke** 全绿。
## 2026-12-06 轮次 11（配置接线复查）

复查发现几个配置「存在但没生效」的问题，已接线并补测：

1. **`split.concurrency` 被忽略**：引擎之前逐段串行合成。现在按实例并发（默认 2）执行，`stateful` 实例强制串行；新测试 `tests/core/segment-concurrency.test.ts` 验证并发上限与 stateful 串行。
2. **`retry.*` 被忽略**：运行时构造引擎时没传策略，实际一直用默认 2 次。现在 `retry.max/baseMs/maxDelayMs/jitterMs` 传入 `VoiceEngine`；`retry.max=0` 时只试一次（回归用例）。
3. **`text.blockJoin` 未传给归一化**：现在生效。
4. **`text.newlineAs` 的 `newline/keep` 是无效枚举**：实现只支持 `space/period`，Schema 与类型已收敛为这两项，避免用户配了不生效。

门禁：**37 文件 / 416 测试 + 18 smoke** 全绿。