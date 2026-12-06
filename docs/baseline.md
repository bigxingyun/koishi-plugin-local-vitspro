# 0.1.15 行为基线（P0 冻结）

> 任务书 §14.7 P0 产出。重构期间**唯一的 parity 依据**：新实现必须复现这里记录的可观察行为。
> 本文件记录的是「0.1.15 实际做了什么」，不是「应该做什么」；已知缺陷单列在 §7，明确**不冻结**。

## 1. 版本与环境

| 项 | 值 |
| --- | --- |
| 包版本 | `0.1.15`（发布版，`npm view` 同版本） |
| commit | `2c68fa0` |
| 分支 | `main`（重构在 `refactor/svp` 上进行） |
| OS | Windows 11 (10.0.22631) |
| Node | v24.20.0（`engines: >=18`） |
| npm | 12.2.1 |
| Koishi | 4.18.11 |
| vitest | 5.0.5 |
| 运行时依赖 | `@initencounter/vits@^0.0.3`、`js-yaml@^4.1.0` |

## 2. 基线结果

```
npm run verify
  typecheck  tsc --noEmit            ok
  test       vitest run              22 files / 219 tests   pass   (212 行为 + 7 golden)
  smoke      tsc && smoke.cjs        18 checks             pass
```

| 指标 | 基线值 | 采集方式 |
| --- | --- | --- |
| 行为测试 | **212**（21 文件） | `npx vitest run` |
| wire golden | **7**（`tests/golden/`） | `UPDATE_GOLDEN=1 npx vitest run tests/golden` |
| 冒烟检查 | **18** | `npm run smoke` |

| 测试耗时 | ~1.6s | vitest 输出 |
| `verify` 总耗时 | ~25s（含 tsc 两次） | 本机实测 |
| 源码规模 | 34 文件 / 6137 行 | `src/**/*.ts` |
| 测试规模 | 23 文件 / 3639 行 | `tests/**/*.ts` |

重建基线：

```bash
git checkout 2c68fa0
npm ci
npm run verify          # 212 + 18
npx vitest run tests/golden   # 7
```

## 3. 行为测试清单（212）

| 文件 | 用例 | 冻结的内容 |
| --- | ---: | --- |
| `adapters.test.ts` | 10 | 5 个适配器的 form/JSON/URL/鉴权/切模/OneBot 动作 |
| `backend-config.test.ts` | 14 | 后端配置归一化、类型推断、默认值、URL 校验 |
| `backends-file.test.ts` | 4 | YAML 文件模式读取 |
| `bench.test.ts` | 4 | `vitsbench` 长度阶梯与报告字段 |
| `breaker.test.ts` | 9 | 熔断计数、冷却、半开、按 scope 隔离 |
| `chatluna-v2.test.ts` | 6 | v2 `<voice>` 处理器：元素解析、prompt、order、降级 |
| `compat.chatluna.test.ts` | 3 | v1 工具注册与调用契约 |
| `detect.test.ts` | 21 | URL/路径/字段/响应多信号探测与打分 |
| `element.test.ts` | 2 | `<voice>`/`<output>` 解包规则 |
| `estimator.test.ts` | 7 | 自适应超时估算（分位数、冷启动、下限） |
| `gpt-sovits.test.ts` | 13 | v2 切模缓存、字段清洗、语言归一、错误映射 |
| `gsv-api.test.ts` | 13 | v1 角色解析、情绪、鉴权模式、错误提示 |
| `length.test.ts` | 9 | `minChars`/`maxChars` 边界 |
| `no-secrets.test.ts` | 2 | 日志/错误不泄漏密钥 |
| `normalize.test.ts` | 15 | 文本清洗（markdown/emoji/换行/标签） |
| `pipeline.test.ts` | 19 | 端到端：切片、并发、聚合、降级、通知、取消 |
| `plan.test.ts` | 9 | 切分计划（并发度、顺序、合并策略） |
| `speakers-protocol.test.ts` | 19 | 讲者 key 规则 `label/name_LANG`、id、去重 |
| `split.test.ts` | 12 | 中英日切分与回退 |
| `voices.test.ts` | 12 | 讲者注册、动态选项、刷新、默认档 |
| `wav-merge.test.ts` | 9 | WAV 头解析、拼接、参数不一致拒绝 |

**合计 212。** 迁移原则：这些用例按「输入 → 可观察输出」搬运，不按内部类搬运；`pipeline.test.ts` 里针对 `Pipeline` 类内部方法的断言，在 P2 改为对 `VoiceEngine` 的等价断言（数量不减少）。

## 4. 冒烟清单（18）

`scripts/smoke.cjs` 在**构建产物**（`lib/`，CJS）上跑，覆盖测试环境覆盖不到的部分：

1. `Config` schema 默认值
2. `Config` 解析后端联合类型
3. 注册 `vits` 服务
4. 注册指令
5. `say()` 解包标签并返回音频元素
6. 拉到的讲者注册为控制台动态选项
7. 工具路径太短 → `VitsDegradeError`
8. 服务路径降级为文字而不是抛错
9. 关闭语音 → 返回文字
10. ChatLuna v2 `voice` 服务出现后注册处理器
11. `vitsbench` 长度阶梯产出报告
12. 状态输出包含后端信息
13. 后端晚于 Koishi 启动：讲者列表补拉
14. `vitsdebug probe` 返回诊断信息
15. GPT-SoVITS 后端走 `/tts` 并返回音频
16. GSV API v1 走 `/v1/speakers` 与 `/v1/audio/speech`
17. 自动配置：只填 URL 识别协议并拉讲者
18. 手动后端漏写 `type` 时按字段推断

## 5. 五后端 wire 基线

`tests/golden/*.json` 由 `tests/golden/wire.test.ts` 生成/校验，固定输入见测试文件。URL 中的 base 替换为 `{{base}}`，密钥打码为 `***`。

| golden | 覆盖调用 | 必须逐字段一致的点 |
| --- | --- | --- |
| `vits-simple-api.json` | `POST /voice/vits` | form 字段 `text`/`id`/`lang`；`X-API-KEY` + Basic |
| `vits-simple-api-gpt.json` | `POST /voice/gpt-sovits` | `prompt_text`/`prompt_lang` 归一为 `ja`；`preset` |
| `vits-simple-api-speakers.json` | `GET /voice/speakers` | 只收 `VITS` 分组；`lang` → `languages`；`HUBERT-VITS` 丢弃 |
| `gpt-sovits-v2.json` | `GET set_sovits_weights`→`GET set_gpt_weights`→`POST /tts` | 路径 URL 编码；`speed`→`speed_factor`；厂商字段不进 body；默认参数补全 |
| `gsv-api.json` | `GET /v1/speakers` + `POST /v1/audio/speech` | 角色 id 字符串、停用角色过滤、`emotion`、`format`、鉴权模式 |
| `fish-audio.json` | `POST https://api.fish.audio/v1/tts` | Bearer；`reference_id`；默认 `normalize=true`/`latency=normal`；讲者元字段不外泄 |
| `qq-voice.json` | `send_group_ai_record` | 参数 `group_id`/`character`/`text`；`sent=true`；不发 `h.audio` |

**键序不冻结**（JSON 对象比较无序），**数组顺序冻结**（`set_sovits` 必须早于 `set_gpt`，早于 `/tts`）。

## 6. 其余冻结的可观察行为（breaking 判定依据）

| 类别 | 冻结内容 |
| --- | --- |
| 公开 API | `vits.say(text, options)`、`vits.predict(text, options)`、`vitspro -s/-m/-c`、`vitsbench`、`vits_say` 工具、v2 `<voice>` 处理器 |
| 讲者模型 | key = `label/name_LANG`；id 从 1 稳定递增；`defaultSpeaker` 可写 label 或 key；重复名去重 |
| 降级 | `tool: error`（抛 `VitsDegradeError`）/ `service: text` / `command: text`；关闭语音返回文字 |
| 文本 | 切分模式、`maxSegments`、并发上限、聚合 `auto/keep-ok`、55s 上限 |
| 超时 | `auto` 估算、`min/max/factor/overhead/coldStart` 的默认值（行为可改，键名沿用） |
| 熔断 | scope `backend/speaker`、阈值 2、冷却 30s、半开 |
| 日志 | `[vitspro]` 前缀；密钥不落日志（`no-secrets.test.ts`） |
| 兼容 | `@initencounter/vits` 服务形状；`backendsFile` 旧文件模式 |

## 7. 已知缺陷：**不冻结**（重构要修）

以下行为是 0.1.15 的 bug，验收时以任务书为准，不以基线为准：

1. `withTimeout` 只 `Promise.race`，不中断底层请求 → 连接泄漏（`core/pipeline.ts:266-359`）。
2. 请求路径上同步「自动探测」最多 5 次串行（最坏 25s）→ 莫名超时（`core/detect.ts:136-235`）。
3. 超时/失败原因被折叠成少数几个 `DegradeCode`，`reason` 不可区分（`core/pipeline.ts:728-742`）。
4. 队列与并发控制没有统一入口，`scheduler.ts:28-51` 只做计数。
5. 熔断 AUTH 永久打开，需要重启（`core/breaker.ts:136-141`）。
6. `detectSource` 靠响应文本猜协议，误判会写进配置。
7. `Pipeline` 是 891 行 god class，5 个厂商接口 + 5 个 schema 全部塞在 `types.ts`/`config.ts`。

基线只保证「正常路径的输出形状」；上述症状允许并预期改变。

## 8. 更新流程

- **新增**特征化用例：先写「输入 → 期望」，不动 golden。
- **修改** golden：必须同时更新本文件 §5 的说明，并在 PR 里说明「为什么 0.1.15 的行为不值得保留」。
- 生成命令：`UPDATE_GOLDEN=1 npx vitest run tests/golden`（只允许在 0.1.15 基线上跑）。
- 重构期间 `npm run verify` 必须始终全绿；golden 只允许**新增可选字段**通过，不允许删除/改名。
