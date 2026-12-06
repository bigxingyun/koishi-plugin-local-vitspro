# 人工验收清单（未自动化项）

> 自动化部分见 `docs/acceptance-record.md`（`npm run acceptance`）。
> 本文件记录**必须人工/特定环境**才能完成的项，当前状态如实标注。

## 1. D01 上手教程（需非作者）

- 环境：干净 Koishi 工作目录，只有本插件。
- 步骤：按 `docs/quickstart.md` 从零接入一个 mock HTTP TTS，发一条 `vitspro` 语音。
- 通过标准：全程 ≤10 分钟，无需读源码；遇到报错能按「出问题时」表定位。
- **状态：待执行**（需一名未接触过项目的测试者；执行后把观察记录追加到本文件）。

## 2. N09 平台覆盖

- 已执行：Windows 11 / Node 24.20.0（全部测试 + smoke + acceptance）。
- 待执行：Linux（Node 18/20/22）。重点验证 `fs.watch` 不支持递归时回退轮询、路径分隔符、文件权限提示。
- **状态：Windows 通过，Linux 待 CI 或手工**。

## 3. C05 旧 `auto` 自动探测

- 实现：启动后台用预设 `probe` 并发识别，识别后生成 `auto` 实例并刷新讲者；不在请求路径。
- 自动化：探针并发/排序/失败有单测；`vitsdebug detect` 可手工验证。
- 待执行：起一个真实 vits-simple-api，配置旧 `auto{enabled,url}`，确认日志出现「自动探测：vits-simple-api」且能合成。
- **状态：逻辑有单测，端到端待真实后端**。

## 4. C08 ChatLuna v1 工具

- 已自动化：v2 `<voice>` 处理器、服务 `say/predict`、降级与开关。
- 未自动化：`vits_say` 工具需要可选依赖 `@langchain/core`、`zod`、`koishi-plugin-chatluna` 同时存在。
- 待执行：安装上述依赖后，确认工具注册、参数校验、`VitsDegradeError` 透传。
- **状态：代码路径未改，依赖外部环境，待集成环境验证**。

## 5. S02 路径穿越

- 实现：loader 对实例目录、定义文件做 `realpath` 前缀校验，越界拒绝。
- 自动化：Windows 创建符号链接需要额外权限，测试环境未覆盖。
- 待执行：Linux 下用符号链接指向 `adapterDir` 外部，确认实例 invalid 且其它实例正常。
- **状态：代码已实现，待 Linux 验证**。

## 6. 干净环境 / 升级环境演练

自动化已覆盖：

- 干净环境：空目录启动 → `NO_VOICE`（acceptance）。
- 升级环境：旧 `backends`（控制台与文件模式）启动、讲者 key 一致、`migrate --write` 后重启等价（acceptance）。

待人工：

- 真实 0.1.15 `data` 目录升级到当前构建，按 `docs/migration-0.2.md` 走一遍并观察控制台提示。
- **状态：逻辑已自动化，真实数据目录演练待执行**。

## 7. 观测

- 自动化：请求日志 outcome/reason/stages、环形淘汰、不含文本。
- 手工：`vitsdebug adapters/config/last/why/detect/migrate` 在真实机器人里逐条执行，确认输出可读。
- **状态：格式化函数有单测，真实指令回显待人工确认**。
