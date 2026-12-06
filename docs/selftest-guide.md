# 自测指南（给环境自测用）

> 目标：用最少步骤确认 0.2.0 重构在你自己的环境里没退化。每条都写「怎么做 / 看什么 / 失败时给我什么」。
> 自动化门禁见 `docs/acceptance-record.md`；本文件只列需要真实环境的部分。

## 0. 准备

```bash
npm run verify        # 应全绿：34 文件 / 409 测试 + 18 smoke
npm run acceptance    # 应 12/12 + quickstart
```

构建后把 `data/local-vitspro/adapters/` 备份一份，便于回滚。

## 1. ChatLuna v1 工具（你重点确认的）

0.1.15 的 `vits_say` 逻辑没有改动，`src/chatluna/tool.ts` 与 0.1.15 的差异只有一行 import 路径。自测：

1. 环境装齐：`koishi-plugin-chatluna`、`@langchain/core`、`zod`；
2. 控制台打开 `chatlunaTool.enabled`，`name` 保持 `vits_say`；
3. 让模型调用一次 `vits_say`（文本 2~300 字），确认：
   - 返回音频元素；
   - 文本 < 2 字时抛 `VitsDegradeError`，`code=TOO_SHORT`；
   - 后端不可用时按 `degrade.tool=error` 抛错，聊天不崩。

失败时给我：`vitsdebug last` 输出、插件日志里 `[vitspro]` 前后 20 行、`vitsdebug adapters`。

## 2. 真实后端（vits-simple-api / GPT-SoVITS / GSV / fish 任一）

1. 按 readme 在 `data/local-vitspro/adapters/<id>/config.yml` 写实例；
2. `vitsdebug adapters` 应显示 `active`、讲者数正确；
3. `vitsdebug speakers` 应出现 `label/name_LANG`；
4. `vitspro -s "<key>" 你好。` 应返回音频；
5. 后端停掉再发：应降级文字（服务/指令路径），`vitsdebug why` 的 reason 为 `CONNECT` 或 `TIMEOUT`；
6. 重启后端，`vitsdebug reload` 后恢复。

失败时给我：`config.yml`（密钥打码）、`vitsdebug probe`、`vitsdebug why`、后端返回的原始状态码/响应体。

## 3. GPT-SoVITS v2 自动派生

1. 用 readme 里 `model` + `emotion` 的写法；
2. 连续两次同一讲者：日志/后端应只在第一次出现 `set_sovits_weights`、`set_gpt_weights`；
3. 换 `emotion` 讲者：只应看到 `/tts`，参考音频路径变化；
4. 换 `model`：应重新切两次底模。

失败时给我：后端请求日志（或 `vitsdebug last` 的 stages）、`params` 实际值（`vitsdebug text` 不含参数，可临时加日志，或者直接贴 `config.yml` 的 `voices`）。

## 4. 旧 0.1.15 配置升级

1. 复制真实 0.1.15 的 `data` 与配置，装当前构建启动；
2. 确认日志没有报错，讲者数量、`label/name_LANG`、`vitsdebug speakers` 的 `[id]` 顺序与旧版一致；
3. 发一条 `vitspro` 确认能合成；
4. `vitsdebug migrate` 预演，再 `vitsdebug migrate --write`；
5. 清空控制台 `backends`，重启，确认行为不变；
6. 回滚：删掉生成的 `adapters/<id>`，恢复旧 `backends` 即可。

失败时给我：迁移前后 `vitsdebug speakers` 对比、`vitsdebug migrate` 输出、插件启动日志。

## 5. 指令回显（真实机器人）

逐条执行并确认输出可读：

```text
vitsdebug
vitsdebug adapters
vitsdebug config
vitsdebug last 5
vitsdebug why
vitsdebug probe
vitsdebug detect http://127.0.0.1:23456
vitsdebug migrate
vitsdebug text 你好，今天天气不错。
vitsdebug on / off
vitsdebug reset
```

重点看：`adapters` 的 status/source、`config` 的 deadline/audio、`why` 的阶段、`migrate` 的实例列表。失败时直接截图或贴文本。

## 6. Linux / Node 18/20/22（可选）

重点：

- `fs.watch` 不支持递归时是否自动回退轮询（日志 `目录监听不可用，改为轮询`）；
- 热加载新增/修改/删除是否 ≤1s 生效；
- 路径分隔符、`0600` 权限提示。

## 7. 结果反馈模板

```text
环境：OS / Node / Koishi / 是否装 ChatLuna v1
步骤：第几节
命令：
期望：
实际：
日志/截图：
```

确认全部通过后告诉我，我再提交/推送（npm 发布另等确认）。
