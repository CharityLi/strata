<div align="center">
  <img src="./assets/icon.png" alt="Strata Browser Icon" width="112" />
  <h1>Strata Browser</h1>
  <p><strong>多账号物理隔离容器浏览器 + 本地 AI Agent 自动化网关（v2.1.0）</strong></p>
  <p>
    <img alt="Version" src="https://img.shields.io/badge/version-2.1.0-0f6cbd?style=flat-square" />
    <img alt="Platform" src="https://img.shields.io/badge/platform-macOS-334155?style=flat-square" />
    <img alt="Electron" src="https://img.shields.io/badge/Electron-44.7-2b7de9?style=flat-square" />
    <img alt="React" src="https://img.shields.io/badge/React-19%20%2B%20TypeScript-087ea4?style=flat-square" />
    <img alt="Protocol" src="https://img.shields.io/badge/Agent-HTTP%20%7C%20WS%20%7C%20MCP-10b981?style=flat-square" />
  </p>
</div>

> 一个专为多租户业务操作、多账号并行办公与 AI Agent 协同打造的 macOS 桌面浏览器。基于 Electron + Chromium 原生 `WebContentsView` 与 React + TypeScript 打造，提供物理级 Session 隔离、Edge 风格垂直页签与共享浮层侧栏，以及完整的 HTTP / WebSocket / MCP 自动化接口。

---

## 界面预览（Screenshots）

### 主界面全景 · 浅色（海盐雾蓝）与深色主题

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/images/01-main-light.png" alt="Strata 浅色主界面全景" />
      <br />
      <sub><b>浅色主界面（海盐雾蓝）</b>：顶栏多账号物理隔离容器、5 列固定页签网格、彩色分组、收藏夹栏、内置起始页与右侧共享侧栏图标条</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/images/04-main-dark.png" alt="Strata 深色主界面全景" />
      <br />
      <sub><b>深色主界面</b>：全壳层与内置起始页深色视觉统一，支持一键切换 12 套内置配色</sub>
    </td>
  </tr>
</table>

### 全局命令面板 & 设置中心（外观主题 / 保活与性能）

<table>
  <tr>
    <td align="center" width="33.3%">
      <img src="./docs/images/05-command-palette.png" alt="全局命令面板" />
      <br />
      <sub><b>全局命令面板</b>：跨所有容器与页签即时模糊搜索，直达目标租户页面</sub>
    </td>
    <td align="center" width="33.3%">
      <img src="./docs/images/02-settings-appearance.png" alt="外观与主题设置" />
      <br />
      <sub><b>外观与主题设置</b>：浅/深色模式、12 套柔和主题色、收藏栏与未读角标清理</sub>
    </td>
    <td align="center" width="33.3%">
      <img src="./docs/images/03-settings-power.png" alt="保活与性能设置" />
      <br />
      <sub><b>保活与性能调度</b>：智能保活、活动视图上限、内存上限与 15 秒分级停放冻结</sub>
    </td>
  </tr>
</table>

---

## 架构概览

```mermaid
flowchart LR
  subgraph UI["Electron 主窗口 · React 19 + TS v2 壳层"]
    Top["顶栏：多账号隔离容器切换"]
    Left["左侧栏：固定页签网格 + 垂直分组"]
    Pop["原生弹层：命令面板 / 下载 / 设置 / 凭据"]
  end

  subgraph Views["原生 WebContentsView 分层宿主"]
    C1["容器 A · persist:fxk-A<br/>(独立 Cookie / Storage / Cache)"]
    C2["容器 B · persist:fxk-B<br/>(物理隔离，互不串号)"]
    SB["右侧共享浮层侧栏 · SHARED_PARTITION<br/>(跨容器共享登录态，不挤压主页面)"]
  end

  subgraph Agent["本地 Agent 网关 (127.0.0.1:7331)"]
    GW["HTTP / WebSocket / MCP (17 工具)"]
    CLI["fxkctl CLI & 剧本 / 手册生成"]
  end

  UI --> Views
  Agent -->|CDP 驱动 & 语义快照| Views
```

---

## 一、项目用处与解决的核心痛点

1. **彻底解决「同一浏览器只能登录一个账号」**
   常规浏览器的 Cookie 隔离粒度是 **Profile / Partition** 而非窗口，开再多窗口也共享同一份登录态。Strata 为每个容器分配独立的 Electron 持久化分区（`persist:fxk-<容器id>`），Cookie、LocalStorage、IndexedDB、缓存物理隔离，可同时登录多个企业租户（如纷享销客多公司账号、多套后台/测试环境）且互不串号。
2. **让 AI Agent 安全、可视化地操控真实业务浏览器**
   内置本地 Agent 网关（HTTP + WebSocket + MCP），支持页面语义快照（ref 定位）、点击/填表/按键/等待、带标注截图、剧本录制与回放，以及一键合成 Word（`.docx`）/ PPT（`.pptx`）操作手册，适合企业级 RPA、CRM 实施交付与自动化巡检。
3. **兼顾重度多标签办公与内存/续航控制**
   针对多容器动辄几十个标签页吃内存、后台表单重载丢数据的问题，提供「节流停放 → 定时冻结 → 出声/下载/Agent 豁免」分级生命周期调度，以及「智能保活 / 全部保活 / 省内存」三档策略。

---

## 二、核心功能全景

### 1. 多账号容器隔离与工作区
- **物理级容器隔离**：每个容器拥有独立 `session` 分区、专属名称、颜色标识、独立标签组与登录态；支持容器拖拽排序、双击重命名、右键菜单管理、回收站恢复。
- **工作区快照（Workspaces）**：将当前的「容器 + 分组 + 页签」整体保存为命名工作区，一键切换；恢复时复用原 `partition`，切换工作区不丢登录态。
- **数据目录平滑迁移**：v2.0.0 正式更名为 **Strata**，兼容并自动衔接历史 `FXK MultiContainer` / `Fx Browser` 用户数据目录。

### 2. Edge 风格垂直页签与现代化 UI（v2）
- **React + TypeScript + Vite 重构壳层**：全新 v2 界面，支持 12 套内置柔和配色主题（海盐雾蓝、雾蓝、云白、薄荷、薰衣草、石墨等）及浅色/深色外观。
- **垂直页签与分组管理**：左侧垂直页签栏支持展开/图标栏收起/隐藏、5 列固定页签网格（Pinned Tabs Grid）、自定义分组与颜色标签、基于 URL 片段的自动分组规则（`groupRules`）或纯手动分组、流畅的 FLIP 排序动画与拖拽分离窗口（Drag-to-Detach）。
- **原生视图宿主（`WebContentsView`）**：基于原生视图层级管理（`view-host` / `overlay-host` / `popover-host`），解决传统 `<webview>` 叠层遮挡与弹层裁切问题；所有浮层支持点击外部自动收起。
- **效率工具**：全局命令面板（Command Palette）、收藏夹栏与书签管理、浏览历史检索、页内查找、缩放快捷键、可选去除标题未读角标（`stripTitleBadge`）。

### 3. 右侧共享浮层侧栏（Shared Sidebar）
- **跨容器共享登录态**：与「一容器一分区」正交，右侧栏运行在独立共享分区（`SHARED_PARTITION`），在任意业务容器间切换时侧栏站点始终保持登录，不打断主工作区。
- **浮层无挤压体验**：侧栏以原生浮层叠在主页面上方，展开/收起不重排网页、不白屏、无 resize 抖动。
- **独立站点宽度与站点增强**：每个侧栏站点独立记忆宽度（300px–2400px 拖拽调节、双击复位）；内置 Google 登录页定向 UA 兼容、抖音侧栏默认网页全屏/解除静音/最高画质等体验增强。

### 4. AI Agent 本地网关 & `fxkctl` CLI
- **多协议开放**：本地监听 `127.0.0.1:7331`（冲突自动顺延，运行时信息写入 `gateway.json`），同时暴露 **HTTP API**、**WebSocket 事件流** 与 **MCP（Model Context Protocol）** 工具集。
- **17 项核心 MCP 自动化工具**：`list_containers`、`snapshot`、`click`、`fill`、`press`、`goto`、`wait_for`、`screenshot`、`make_manual`、`new_tab`、`list_groups`、`close_group`、`list_scripts`、`run_script`、`save_script`、`recent_ops`、`switch_tab`。
- **智能定位与可复现剧本**：支持 ref 模型快照与元素记忆、遮罩自动降级 DOM 派发、操作审计日志、将最近操作一键存为可参数化执行的剧本（Scripts）。
- **操作手册自动生成**：支持对截图添加红框/箭头/序号标注，直接拼装导出 `.docx` 或 `.pptx` 标准操作手册。
- **命令行工具 `fxkctl`**：开箱即用的终端操控客户端（详见 `bin/fxkctl.mjs`）。

### 5. 账号凭据库、Passkey 与自动登录
- **本地加密凭据库**：使用 `userData/device.key` 结合 **AES-256-GCM** 加密存储账号密码，支持登录态自动捕获提示、一键回填与多账号选择浮层。
- **业务自动登录 & 认证兼容**：内置纷享销客自动登录流程、Passkey 监听，以及针对 `accounts.google.com` 的定向 Firefox UA 与回跳处理。

### 6. 分级省电与后台页签生命周期管理
- **两级后台停用（`power.js`）**：页签不可见后先进入「停放（Park）」节流并暂停/静音媒体；停放满 15 秒（可配置）自动「冻结（Freeze）」释放 CPU，切回时原地解冻，不重载页面、保留表单与滚动位置。
- **三项智能豁免**：Agent 正在操控的容器、存在进行中下载任务的页签、正在播放声音的页签均自动豁免冻结。
- **三档保活策略**：支持 `smart`（智能保活：固定页签及已输入内容页签防回收 + 内存硬上限保护）、`all`（全部保活）与 `memory`（省内存 LRU + 最近点击保护）。

### 7. 下载管理、用户脚本与站点扩展
- **内置下载中心**：原生下载管理浮层、下载图标动效、完成后自动展开快捷操作，同时内置 HTTP 引擎与 `yt-dlp` 媒体下载任务通道。
- **内置用户脚本宿主（油猴运行时）**：主进程解析 `@match` / `@require` / `@resource` 并本地缓存依赖，支持 `GM_*` API 与菜单命令，内置 GitHub 界面汉化及纷享助手脚本。

---

## 三、技术栈与项目结构

| 维度 | 选型 |
|---|---|
| 桌面运行时 | Electron `^44.7.0`（Chromium 内核 / Node ESM） |
| 前端壳层（v2） | React 19 + TypeScript + Vite 8 + `lucide-react` |
| 通信与网关 | Electron IPC、`ws` WebSocket、本地 HTTP / MCP Server |
| 视图架构 | `WebContentsView` 分层宿主（页面层 / 浮层 / 弹层 / 右侧共享侧栏） |

```text
.
├── src/
│   ├── main/                 # Electron 主进程（窗口、视图宿主、侧栏、凭据、下载、省电调度）
│   │   ├── agent/            # Agent 本地网关（HTTP / WS / MCP、CDP 驱动、截图、标注、手册生成）
│   │   ├── container/        # 容器状态、分组规则、页签管理、UA 与默认设置
│   │   ├── downloader/       # HTTP / yt-dlp 下载任务引擎
│   │   ├── downloads/        # 浏览器下载服务
│   │   ├── inject/           # 页面注入脚本（自动登录、凭据填充、GitHub 汉化、内置脚本）
│   │   └── ipc/              # 模块化 IPC 路由（容器/视图/凭据/下载/设置/查找/脚本等）
│   ├── preload/              # 壳层、WebView、侧栏、弹层与用户脚本 Preload 桥接
│   ├── ui/                   # v2 React + TypeScript 壳层源码（按需 Vite 编译至本地 src/renderer-v2，构建产物不入库）
│   ├── renderer/             # 轻量化内置页面（起始页 newtab、右侧共享侧栏壳 sidebar）
│   └── shared/               # 主进程与渲染层共享常量（如侧栏尺寸契约）
├── bin/                      # fxkctl 命令行工具
├── scripts/                  # 现役运维脚本（状态备份 backup-state.sh、隔离实例 dev-instance.sh、打包与图标生成）
├── docs/                     # 使用手册、安装指南与历史评审资料
├── tests/                    # 测试夹具与验证用例
├── build.sh                  # macOS 应用打包脚本（含自动前置备份 → dist/Strata.app）
├── run.sh                    # 本地开发启动脚本
├── CHANGELOG.md              # 版本更新日志
└── CONTRIBUTING.md           # 仓库管理、分支规范与发版流程
```

---

## 四、快速上手

### 1. 环境准备

- **系统**：macOS（Apple Silicon / Intel）
- **Node.js**：推荐 Node 20+（或使用项目内置 Electron 运行时）

```bash
npm install
```

### 2. 开发模式运行

```bash
# 如修改了 src/ui 下 React/TS 前端代码，先构建或启动热编译
npm run ui:build        # 或 npm run ui:dev
npm run ui:typecheck    # TypeScript 类型检查

# 启动 Strata（开发模式）
./run.sh
```

> **提示**：不要直接用 `open -a node_modules/electron/dist/Electron.app --args <路径>` 启动，macOS 的 `open` 可能丢弃 `--args` 导致加载 Electron 默认欢迎页。

### 3. 打包 macOS 应用（`dist/Strata.app`）

```bash
./build.sh
```

`build.sh` 会按顺序执行：
1. 调用 `scripts/backup-state.sh` 对现有容器配置、加密凭据、`device.key` 与登录分区做 APFS 克隆备份（防止打包误伤本地登录态；如明确跳过可设置 `FXK_SKIP_BACKUP=1`）。
2. 执行 `vite build` 编译 `src/ui` 到 `src/renderer-v2`。
3. 组装 `dist/Strata.app`（`Bundle ID: com.strata.browser`）。
4. 支持通过 `FXK_BUILD_REF=<git-ref> ./build.sh` 从指定 Git 提交打纯净包，避免工作区半成品进入发行包。

### 4. 使用 `fxkctl` 操控容器

```bash
./bin/fxkctl list                              # 列出所有容器与页签
./bin/fxkctl new "测试租户" https://example.com # 新建隔离容器
./bin/fxkctl snap "测试租户"                    # 获取页面语义快照（ref 列表）
./bin/fxkctl click "测试租户" "登录"             # 按文字或 ref 点击
./bin/fxkctl shot "测试租户" out.png --full     # 整页截图
./bin/fxkctl mcp                               # 查看本地 MCP 端点与认证 Token
```

---

## 五、数据安全与隐私约定

- **用户数据目录**：`~/Library/Application Support/Strata/`（包含各容器持久化分区 `Partitions/`、配置与加密凭据）。
- **严禁入库的敏感资产**：
  - `.signing/`、`*.p12`、`*.pem`、`*.key`、`*.keychain-db`（签名私钥与设备密钥）
  - `credentials.json`、`device.key`、`gateway-token.txt`、`.env*`
  - `.gitignore` 与全局 `pre-commit` 钩子已双重拦截大文件（>5MB）与私钥/凭据文件。
- **备份提示**：`credentials.json` 由 `device.key` 加密，迁移或备份环境时必须成对保留，切勿丢失 `device.key`。

---

## 六、仓库管理与文档索引

- 协作与分支管理规范、双远端同步策略、发版检查清单：见 [CONTRIBUTING.md](./CONTRIBUTING.md)
- 历史版本变更记录：见 [CHANGELOG.md](./CHANGELOG.md)
- 使用手册与安装指南：见 [docs/](./docs/)
