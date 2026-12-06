# 0.1.15 → 0.2.0 迁移指南

> 0.2.0 是 SVP/1 分层重构版本。**旧 `backends` 配置可以直接启动**（一个版本内的垫片），但建议尽快迁移到实例目录。

## 1. 最快路径：什么都不改

0.2.0 启动时若检测到旧 `backends` 数组，会把它编译成**内存实例**：

- 讲者数量、key（`label/name_LANG`）、`speaker_id` 顺序与 0.1.15 一致；
- `type` 缺失/写错仍按字段推断；
- `autoPullSpeaker=false` 仍只用手动讲者；
- 日志提示一次迁移命令。

限制：内存实例不会写盘，重启后仍从旧配置重建；`0.3.0` 会删除该垫片。

## 2. 生成实例文件

```bash
# 预演：列出会生成的实例
vitsdebug migrate

# 写入 data/local-vitspro/adapters/<id>/config.yml
vitsdebug migrate --write
```

- 写出的文件默认权限 `0600`（非 Windows）；包含密钥，注意目录权限。
- 写入后可关闭旧配置：清空控制台 `backends` 数组，保留 `adapterDir`。
- 想回滚：删除生成的目录，恢复旧 `backends` 即可。
- 文件模式下 `backendsFile` 指向的 YAML 也可被 `migrate` 读取。

## 3. 字段映射

| 0.1.15 | 0.2.0 |
| --- | --- |
| `backends[].type` | 定义 id（`vits-simple-api` / `gsv-api` / `fish-audio` / `gpt-sovits-v1` / `gpt-sovits-v2` / `qq-voice`） |
| `backends[].label` | 实例 `label` |
| `backends[].url` / `baseUrl` | `config.baseUrl` |
| `backends[].apiKey` / `username` / `password` | `config.apiKey` / `config.username` / `config.password` |
| `backends[].config`（GPT-SoVITS 调参） | 合并进每个讲者的 `params` |
| `backends[].timeout` | 实例 `timeouts.firstByteMs` |
| `backends[].autoPullSpeaker=false` | `voices` 只用手动档（不请求远端列表） |
| `speakers[]` | `voices[]`，**除 `name`/`languages` 外全部进 `params`** |
| GPT-SoVITS 的 `*_weights` / `ref_audio_path` | 原样进 `params`，由预设 `derive` 使用 |
| `auto`（URL 自动识别） | 后台 `probe` 识别一次，生成 `auto` 实例（不在请求路径） |

## 4. 行为差异

| 项 | 0.1.15 | 0.2.0 |
| --- | --- | --- |
| 超时 | 只 race，不中断连接 | Deadline + AbortSignal，真取消 |
| 自动探测 | 请求路径上最多 5 次串行 | 后台预设 `probe`，请求路径零远端 |
| 降级原因 | 少数几个 `DegradeCode` | 细分 `reason`，出口折叠回旧码 |
| 音频超 55s | 按 aggregate 配置 | 默认转文字；`audio.oversize=multi` 可改 |
| 熔断 AUTH | 一次永久打开 | 5 分钟后半开恢复 |
| 适配器 | TS 类 + 厂商 schema | `presets/` + 用户目录，声明式或代码 |
| `Pipeline` 导出 | 有 | 删除（用 `VoiceRuntime` / `VoiceRuntime.pipeline` 兼容门面过渡） |

`VitsDegradeError.code` 仍返回旧码；`say`/`predict`/`vitspro`/`vitsbench`/`vits_say`/`<voice>` 的签名与降级行为不变。

## 5. 常见问题

**Q：控制台里的 `backends` 不见了？**
A：0.2.0 起控制台只配置 `adapterDir` 与开关；实例在目录里。

**Q：讲者列表空了？**
A：先 `vitsdebug adapters` 看实例状态，再 `vitsdebug probe` 看拉取错误；`vitsdebug detect <url>` 可识别协议。

**Q：想改默认预算/并发/音频上限？**
A：`vitsdebug config` 查看全部生效值；配置项见任务书附录 B。

**Q：什么时候必须迁移？**
A：0.3.0 删除旧 `backends` 垫片前完成即可。
