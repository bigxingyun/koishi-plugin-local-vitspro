# 发布清单（0.2.0-alpha）

> 用户确认自测通过后，按本清单执行。**发布 npm 必须单独确认**；本文件不自动执行任何命令。

## 0. 前置确认

- [ ] 用户自测通过（ChatLuna v1、真实后端、旧配置升级、`vitsdebug` 回显）
- [ ] 工作区 `npm run verify` 全绿：37 文件 / 416 测试 + 18 smoke
- [ ] `npm run acceptance` 13/13
- [ ] `npm run pack:check` 通过
- [ ] 无调试文件、无 `.tgz`、无密钥进入仓库

## 1. 版本与元数据

```bash
# 版本：0.2.0-alpha.0（预发布）；正式版去掉 -alpha.0
npm version 0.2.0-alpha.0 --no-git-tag-version
```

- `package.json` 的 `files` 已含 `lib/presets/docs/locales/readme/CHANGELOG/LICENSE`；
- CHANGELOG 已有「未发布（0.2.0-alpha，SVP/1 重构）」条目，发布时把标题改成实际版本；
- readme 已按 0.2.0 形态重写。

## 2. 最终门禁

```bash
npm run typecheck
npm test
npm run smoke
npm run acceptance
npm run pack:check
npm pack --dry-run
```

检查 tarball：必须含 `presets/*/adapter.json|adapter.js`、`docs/*.md`、`lib/index.js`；不得含 `tests/`、`src/`、`scripts/`、密钥。

## 3. 提交与推送

```bash
git checkout -b refactor/svp          # 若尚未在该分支
git add -A
git status --short                    # 逐项过一遍，确认没有 data/、日志、密钥
git commit -m "refactor: SVP/1 分层重构（0.2.0-alpha）"
git push -u origin refactor/svp
```

建议的 commit 正文：

```text
- 新增 SVP/1 协议与五层架构；核心零 koishi 依赖
- 适配器外置 presets/（6 个）+ 用户目录热加载
- Deadline/排队/重试/熔断重做；Outcome+Reason 统一出口
- 旧 backends/backendsFile/auto 迁移垫片与 migrate --write
- 新增 vitsdebug adapters/config/last/why/detect/migrate
- 删除旧 Pipeline/厂商 schema；测试 416 条 + 18 smoke
```

推送后确认远端分支可见，再决定是否合并到 `main`。

## 4. npm 发布（需再次明确同意）

```bash
npm publish --tag alpha --access public
```

- 首次先 `npm whoami` 确认登录（不要复用临时 `.npmrc`；发布后删除任何临时凭据文件）；
- `alpha` tag 不会覆盖 `latest`；
- 发布后 `npm view koishi-plugin-local-vitspro versions --json` 可能延迟约 1 分钟，404 不代表失败。

## 5. 回滚

- npm：`npm unpublish koishi-plugin-local-vitspro@0.2.0-alpha.0`（24 小时内）或发布修复版本；
- git：`git revert <commit>` / 删除分支；
- 用户侧：恢复旧 `data/local-vitspro/adapters` 备份，把 `backends` 配置放回。

## 6. 发布后验证

- 干净环境 `npm i koishi-plugin-local-vitspro@alpha` 启动，`vitsdebug adapters` 有 6 个预设可被实例引用；
- 升级环境：0.1.15 `data` 启动，确认讲者 key 与 `speaker_id` 顺序不变；
- 观察 24h 日志：`DEADLINE`、`AUTH`、`CIRCUIT_OPEN` 比例是否异常。
