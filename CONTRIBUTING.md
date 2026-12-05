# Strata Browser 仓库管理与协作规范

本文档约定本仓库的分支模型、双远端同步方式、提交规范、安全红线与发版流程，确保代码在本地 NAS 备份与 GitHub 私有仓库间保持清晰、可控、可追溯。

---

## 1. 分支管理策略

| 分支 | 定位 | 规则 |
|---|---|---|
| `main` | 稳定主干 / 默认分支 | 始终保持可构建、可运行状态；对应 GitHub 仓库默认分支 |
| `refactor/v2-edge-ui` | v2 架构演进与日常开发分支 | 当前活跃开发线；阶段性稳定后快进或 PR 合并至 `main` |
| `feat/<name>` | 新功能开发分支 | 从 `main` 或当前开发主线拉出，完成后合并并清理 |
| `fix/<name>` | 缺陷修复分支 | 聚焦单一问题，附复现步骤与验证结果 |

### 推荐日常节奏

1. 新需求或中大型改动先切出独立分支（`feat/*` 或 `fix/*`），保持小步提交。
2. 每次合并进 `main` 前执行类型检查与基础验证：
   ```bash
   npm run ui:typecheck
   npm run ui:build
   ```
3. 重要版本节点在 `main` 上打附注标签（如 `git tag -a v2.0.0 -m "Release v2.0.0"`）并推送到 GitHub。

---

## 2. 双远端管理（GitHub `origin` + 本地 `nas`）

本仓库同时配置两个远端：

- **`origin`**（GitHub **私有仓库** `CharityLi/strata-browser`）：作为云端主仓、版本发布（Releases / Tags）与 Issue / PR 管理中心。
- **`nas`**（局域网 NAS 裸仓）：保留用于本地高频自动快照与内网灾备。

### 同步建议

```bash
# 查看所有远端
git remote -v

# 推送主干与当前分支到 GitHub（私有仓库）
git push origin main
git push origin refactor/v2-edge-ui

# 推送版本标签到 GitHub
git push origin --tags

# 需要时同步本地 NAS 备份
git push nas refactor/v2-edge-ui
```

> **注意**：不要强制覆盖（`git push --force`）`main` 分支；如确需重写历史，必须先确认影响范围并完成备份。

---

## 3. Commit 信息规范

推荐使用 [Conventional Commits](https://www.conventionalcommits.org/) 风格，中文描述简洁清晰：

- `feat(模块): 新增功能`（如 `feat(sidebar): 侧栏站点支持独立宽度记忆`）
- `fix(模块): 修复问题`（如 `fix(auth): 修复 Google 登录页 UA 兼容`）
- `polish(模块): 交互/视觉打磨`
- `refactor(模块): 架构或代码重构`
- `docs: 文档更新`
- `chore: 构建、依赖、配置或发版维护`

---

## 4. 安全与仓储健康红线

1. **严格保持仓库私有（Private）**：除非明确评估脱敏并获得授权，严禁将本仓库切换为 Public。
2. **严禁提交任何敏感信息**：
   - `.signing/`、证书私钥（`*.p12`、`*.pem`、`*.key`、`*.keychain-db`）
   - 运行时凭据与令牌（`credentials.json`、`device.key`、`gateway-token.txt`、`.env*`）
   - 客户生产数据、真实账号密码或含敏感业务信息的原始截图
3. **控制仓库体积**：单个文件不超过 5MB；打包产物（`dist/`）、依赖目录（`node_modules/`）、验收截图（`shots/`）与构建缓存均由 `.gitignore` 忽略。

---

## 5. 发版检查清单（Release Checklist）

发布新版本（如 `v2.x.y`）前，请逐项核对：

- [ ] `package.json` 中的 `version` 已更新，且与 `CHANGELOG.md` 顶部条目一致
- [ ] `npm run ui:typecheck` 与 `npm run ui:build` 通过，无报错
- [ ] 使用纯净提交打包验证：`FXK_BUILD_REF=HEAD ./build.sh`
- [ ] 验证核心链路：容器新建/切换隔离、垂直页签分组、右侧共享侧栏、下载弹层、`fxkctl list` 网关连通
- [ ] 合并至 `main`，打版本 Tag 并推送到 GitHub `origin`，在 GitHub 创建对应 Release 说明
