# 更新日志

## 2.2.0（2026-12-05）

> 控制层全面重构（对标并超越 Ego）：主进程自动检测控制光效、单次批处理执行引擎、CDP AXTree 无障碍树快照、全量通用原语、`strata` 通用 CLI 与零硬编码 Token 的 MCP 插件桥接。

### 新增
- **主进程自动检测控制光效与壳层原生流光（`src/main/agent/auto-detect.js`、`agent-activity.js`、`ViewportHost.tsx`）**：
  - 统一网关路由感知 + 底层 `wc.debugger` 控制命令监听（自动过滤地区覆写 `Emulation.*` 与 DevTools 调试），任何控制通道（HTTP / MCP / `/debug/eval` / `/debug/cdp` / `/batch`）均自动点亮对应容器与页签；
  - `ViewportHost` 原生 3px 呼吸流光边框（`WebContentsView` 自动内缩 3px，零网页 DOM 侵入、导航/切前台不断、不触发站点风控）+ 顶部 26px 纤细接管状态条（显示 Agent 身份、当前动作与一键暂停 F6 / 活动详情）；
  - 修复 v2 UI 订阅 `fxk:agent-activity` 时 `containers/tabs` 字段错位导致壳层标记不亮的旧 Bug，并广播至全部独立拖出窗口；
  - 页内光标降级为可选轻量增强（移除全屏重阴影光幕、支持多 Agent 独立宿主、`visibilitychange` 同步与 Google 认证页免注入）。
- **批处理引擎 + CDP AXTree 快照 + 观测诊断（`batch.js`、`ax-snapshot.js`、`diagnostics.js`）**：
  - 新增 `POST /containers/:id/batch` 与 MCP `run_batch`：单次提交多步操作链（支持 `ifExists`、`saveAs`、`{{var}}` 插值、`extract`），将多轮往返压为一次调用；
  - 新增 `GET /containers/:id/snapshot?mode=ax|text|dom` 与 `GET /containers/:id/text`：基于 CDP `Accessibility.getFullAXTree` 生成 `@1..@N` 紧凑语义树（穿透 Shadow DOM、零 `getComputedStyle` 布局抖动）；
  - 新增全量通用原语：`hover`、`scroll`、`select`、`upload`、`back`/`forward`/`reload`，以及 `GET/POST /containers/:id/diagnostics`（Console、4xx/5xx 网络错误与 `alert/confirm` 弹窗防卡死自动应答）。
- **通用 CLI 与 MCP 桥接（`bin/strata.mjs`、`bin/strata-mcp-bridge.mjs`）**：
  - 新增全局通用 CLI `strata`（自动发现 `Strata/gateway.json`、自动携带 `x-fxk-agent`）与 stdio↔HTTP MCP 桥接器，配套 `strata-browser` Antigravity 插件与通用 Skill。

### 修复与提速
- **修复 MCP 5 工具必崩**：补齐 `handleMcp` 缺失的 `scripts` 与 `silentByDefault` 上下文，删除重复 `/debug/ui-eval` 路由，MCP `serverInfo` 与 `/health` 统一上报 `strata-browser`。
- **通用站点点击提速 ~5×**：`_diagnose` 仅对纷享销客或显式 `diagnose:'crm'` 启用 3×400ms 表单轮询，通用站点跳过白等且 `_mutEnd` 缩至 120ms。
- **重写 `waitFor` 轻量探测**：支持 `text`（检查 `document.body.innerText`）、`selector`、`url`、`ref`，不再循环拉取全页 `snapshot(400)`。
- **CDP 生命周期协调**：避让 `accounts.google.com` 防 `rrk=46`，Agent 主动 attach 的 debugger 闲置 90s 自动释放。
- **修复 `fxkctl`**：优先发现 `Strata/gateway.json`，补齐 `containers`/`tabs` 子命令与 `--tab` 参数。
- **修复新建后台页签丢失首个 URL（停在 `about:blank`）**：`warmView` 预热只发 `{containerId, tabId}`，渲染层收到 `ensure-view` 时 store 可能还没同步到该页签，查不到 `url` 就退化成 `about:blank` 建视图，之后 `createdViews` 已标记、页签永久空白，必须再 `goto` 一次才加载。改为预热时补齐 `partition/url/zoom`，渲染层 `job` 优先、`store` 兜底。
- **修复接管状态条出现后原生视图错位**（`ViewportHost.tsx`）：`ResizeObserver` 只在尺寸变化时回调，接管条 / 收藏栏这类「把画布整体下移、高度由 flex 吸收」的布局变化会漏同步，导致 `WebContentsView` 停在旧坐标——表现为页面顶部被裁、底部留白、页面内部工具栏挤在一起。改为几何上报去重 + 200ms 巡检兜底，任何漏网的位移在 200ms 内自动收敛。

## 2.1.6（2026-12-03）

> 新增容器级「地区环境（指纹预设）」，支持一键创建 US / JP / SG / UK 等原生隔离环境容器。

### 新增
- **地区环境预设（`src/shared/region-profiles.js`、`src/main/region-profile.js`）**：提供美国西岸（洛杉矶）、美国东岸（纽约）、日本东京、新加坡、英国伦敦 5 套内置预设，全部走 Electron / Chromium 原生能力（零 JS 原型篡改补丁）：
  - `Accept-Language` 与 `navigator.language(s)` 走会话级 `session.setUserAgent(CHROME_UA, acceptLanguages)`；
  - 时区（`Intl` / `Date`）、ICU Locale 与地理定位走 CDP 原生 `Emulation.setTimezoneOverride` / `setLocaleOverride` / `setGeolocationOverride`，覆盖容器内所有已有/新建页签与弹窗；
  - 默认容器不挂载 debugger（零开销），且完全兼容「Google 登录页使用 Firefox 身份」开关与内核级 WebRTC 封堵。
- **新建与编辑 UI（`SimpleModals.tsx`、`TopBar.tsx`）**：
  - 顶栏 `+` 按钮升级为**一键式原生菜单**：左键直接点选「🇺🇸 一键美区容器 / 🇺🇸 一键美区临时容器 / 标准容器 / 更多地区」零表单直建，仅在需要自定义名称或独立代理时进入弹窗；
  - 容器右键菜单新增「地区环境 ▸」子菜单一键热切换，无需打开弹窗；
  - 「自定义新建」与「账号与证书」弹窗内改为一键式地区胶囊按钮（替代下拉框）；顶栏容器标签显示地区徽标（如 `US` / `JP`）。
- **网关支持**：`POST /containers` 支持传 `region` 字段，新增 `POST /containers/:id/region` 支持运行时切换地区预设。

### 修复
- **临时容器分区对齐（`src/main/view-host.js`）**：修复 `normalizePartition` 仅放行 `persist:` 而把临时容器的 `temp:fxk-*` 改写为 `persist:fxk-*` 的问题，使临时容器的纯内存隔离、容器级独立代理与地区预设均能正确命中同一 Session。

## 2.1.5（2026-12-03）

> WebRTC 泄露封堵升级为 Chromium 原生内核级策略（与 Edge WebRTC Control 一致）。

### 升级
- **内核级 WebRTC 策略（`src/main/webrtc-policy.js`、`src/main/index.js`）**：Electron 44.7.0 的原生 API 挂在 `webContents.setWebRTCIPHandlingPolicy` 上（而非 `session`）。现通过 `app.on('web-contents-created')` 全局对所有标签页、弹窗与预览窗口统一设置 `disable_non_proxied_udp`：
  - 主文档与所有跨域/同源 `iframe` 一并堵死，局域网 IP 与非代理 UDP 公网 srflx 均不泄露（ICE 候选为空 `[]`）；
  - 移除 2.1.4 的页面级 JS 覆写 `src/preload/webrtc-guard.cjs`，不再让 `new RTCPeerConnection()` 异常抛错，也不留下可被风控识别的 JS 补丁指纹；
  - `GET /health` 的 `webrtc` 字段返回当前实际策略名（默认 `disable_non_proxied_udp`）；仍支持启动前设 `FXK_WEBRTC=default`（或 `default_public_interface_only`）临时放宽。

## 2.1.4（2026-12-02）

> WebRTC 泄露封堵（页面级，不依赖扩展）。

### 新增
- **WebRTC 泄露封堵（`src/preload/webrtc-guard.cjs`、`src/main/webrtc-policy.js`）**。在页面主世界把 `RTCPeerConnection` / `webkitRTCPeerConnection` / `RTCDataChannel` 换成构造即抛 `NotAllowedError` 的类：站点既拿不到 host 候选（192.168.x、100.121.x、IPv6），也拿不到 STUN 回来的公网 srflx。所有容器网页生效。
- **临时放宽**：启动前设 `FXK_WEBRTC=default` 可恢复原生 WebRTC（排查视频通话故障用）。
- **可观测**：`GET /health` 新增 `webrtc` 字段（`block` / `default`）。

### 为什么不用插件 / 命令行开关（实测记录）
- 「WebRTC Control」这类扩展靠 `chrome.privacy.network.webRTCIPHandlingPolicy`，Electron 未实现 `chrome.privacy`，装了不生效；
- Electron 44.7.0 的 `Session` 上没有 `setWebRTCIPHandlingPolicy`（类型声明有、运行时 undefined）；
- `--force-webrtc-ip-handling-policy` / `--webrtc-ip-handling-policy` / `--enforce-webrtc-ip-permission-check` 全部被忽略：开关在命令行里，候选照样出现 `192.168.2.x`、`100.121.x.x`、`fd7a:…` 和公网出口 IP。
- 代价：网页音视频通话不可用（鱼仔明确要求「堵死泄露」，接受该取舍）。

## 2.1.3（2026-12-02）

> 分组新建页签修复 + 起始页换装 limestart。

### 修复
- **分组头新建空白页签（`src/ui/components/Sidebar.tsx`）**。2.1.1 为了精简分组头，把「+」删掉后只能在右键菜单里新建，鱼仔反馈「分组原生的新建页签功能」不可达。现在分组头固定一个按钮位：**有快捷网址的分组保留星标**（点开就是那批快捷入口），**没有快捷网址的分组显示「+」**，点一下就在该分组里新建空白页签（自动带上 `groupId`，分组折叠时自动展开）。右键菜单「新建标签页」保持不变。

### 变更
- **起始页整体替换为 `https://www.limestart.cn/`（`src/main/container/paths.js`、`src/main/container/tabs.js`、`src/main/container-manager.js`）**。新页签、⌘T、底部「新建标签页」、分组内「新建空白页」、新容器、关光页签后的兜底页统一打开 limestart；空白输入（`''` / `about:blank` / `about:newtab` / 旧版内置 `newtab.html`，含带 `?recent=` 的历史地址）统一归一成 limestart，老数据里指向内置起始页的页签在下次启动时自动迁移。内置 `newtab.html` 保留为内部兜底页。
- **空白页不参与「最近关闭」与页签去重**：limestart 起始页不再写进最近关闭列表，多个空白页也不会被「去重」一键关掉。

版本号规则：主版本.次版本.修订号，与 `package.json` 的 `version`、应用 Info.plist 的 `CFBundleShortVersionString`、设置面板底部显示、`GET /health` 的 `version` 字段保持一致。

## 2.1.2（2026-12-01）

### 新增
- **「已卸载」页签有了独立标识（`src/ui/store/useBrowserStore.ts`、`src/ui/components/Sidebar.tsx`、`src/ui/styles/global.css`）**。鱼仔反馈「睡眠页签是浅色月亮图标，未加载的页签应该如何显示」。此前 `fxk:view:recycle` 只用来销毁视图，前端不记录任何状态，被内存守护拆掉的页签和正常页签长得完全一样，点开才发现要重新加载。
  现在前端维护 `recycledTabs` 集合：**休眠（冻结）= 浅色月亮**（页面还在内存里，点开即醒）；**已卸载 = 云下载图标 + 标题压暗**（webContents 已被拆，点开要重新拉一遍）；固定页签磁贴对应压暗 62% + 右下角空心圆点。`onEnsureView` / 关闭页签时自动清除标记。两种状态一眼可分，不再靠猜。

## 2.1.1（2026-11-30）

> 体验修复版：解决「页面切走十几秒就被销毁重载」，分组头按钮精简，字段 API 名只在业务列表页显示。

### 修复
- **后台页签不再被过早销毁（`src/main/power.js`）**。鱼仔反馈「页面切走十几秒就销毁了」。根因不是 15 秒冻结，而是内存守护 `enforceMemoryBudget` 的回收路径完全没有时间门槛：当前配置 `keepAlive=memory`、`maxLiveViews=6`、`memCeilingGB=3`，而实际开了 8 个容器，视图数必然超 cap；加上系统可用内存与 swap 使用率触发了 `sysTight`，回收阈值进一步降到 `ceiling*0.75`。第 3/4 条回收按「最久未用 / 占用最大」直接 drop，于是刚切走的大页面（列表页）下一轮 30 秒 sweep 就被拆视图，切回来等于重新打开（滚动位置、表单内容全丢）。
  现在新增 `RECYCLE_GRACE_MS`（默认 90 秒，可用 `FXK_RECYCLE_GRACE_MS` 覆盖）：最近还被看过的页签不参与 lite-mode / view-cap / mem-ceiling 三条回收路径；单页签严重泄漏（≥1GB）仍立即回收。同时把 memory 模式的存活上限按注释原意修为 `max(maxLiveViews*2, keepRecentTabs)`，不再只取 `maxLiveViews`。
- **冻结不再打断加载**（`power.js`）。`freeze()` 里原来的 `wc.stop()` 会把没加载完的页面直接掐断，切回来是半截页面；现在加载中的页签跳过冻结，等下一轮 sweep。
- **短冻唤醒不再重载**（`power.js`）。白屏哨兵 `guardBlank` 只在冻结超过 60 秒（`BLANK_GUARD_MIN_MS`）时才跑，避免为「可能白屏」把还有状态的活页面 reload。
- **停放冻结默认 15 秒 → 120 秒**（`settings-defaults.js`、`SettingsModal.tsx`、`settings-ipc.js`、`index.js`）。设置面板仍可 3~600 秒自调。

### 变更
- **分组头只保留一个按钮**（`src/ui/components/Sidebar.tsx`）。按鱼仔要求删除「+」与「编辑」铅笔，只留快捷入口星标；在组内新建页签的入口移到分组头右键菜单「新建标签页」，编辑分组仍走右键菜单。
- **字段 API 名徽标只在业务列表页显示**（`src/main/inject/builtin/fxk-helper.user.js` v1.13.1）。新增 `onlyOnHashPatterns: ['paasapp/list']` 白名单：只有 `#paasapp/list/` 列表页挂表头徽标，其余页面（管理后台、首页、详情页）整页不注入并清理已有徽标；白名单置空可退回旧的全站显示行为。

## 2.1.0（2026-11-29）

> 体验全面升级版：换装 **G1 冰蓝薰衣草液态玻璃双轨环** macOS 规范图标、修复 9 项高频交互缺陷、新增 6 大容器与智能体效率功能，并完成旧版 v1 界面彻底收敛。

### 新增功能（F1 ~ F6）
- **网址智能路由到指定容器（F1）**：设置中心新增「网址路由」规则配置，支持按域名/网址片段将外部链接与跨容器新开链接自动路由到指定容器打开。
- **一次性临时隔离容器（F2）**：支持新建纯内存隔离的「临时容器」（顶栏 `+` 右键或 `Option+点击` 一键新建），关闭即彻底清空 Cookie 与缓存且不持久化。
- **容器级独立代理（F3）**：新建容器与容器认证弹窗支持按容器独立配置代理（`http://` / `socks5://` / `direct://` 或跟随系统），切换实时生效。
- **链接轻预览浮窗 Glance（F4）**：新增原生居中轻预览浮窗（`src/main/glance-host.js`），链接右键选择「轻预览打开（Glance）」即可复原容器登录态快速预览，支持一键转为正式标签页或按 `Esc` 关闭。
- **右侧共享侧栏快捷键与未读红点（F5）**：支持 `Option+S` 切换最近侧栏站点、`Option+1~4` 秒切前 4 个站点，自动识别页面标题未读数在侧栏图标右上角渲染红点角标。
- **智能体活动抽屉与页签一键去重（F6）**：点击顶栏网关绿点打开「智能体活动与控制」抽屉，查看近期操作审计流并支持一键暂停/恢复外部代理写入（暂停态返回 HTTP 423）；左侧垂直页签栏底部新增「去重」按钮一键清理同容器重复页签。

### 视觉与交互修复（B1 ~ B9）
- **全新 G1 应用图标**：采用冰蓝薰衣草液态玻璃双轨环，按 macOS HIG 规范裁切 1024×1024 透明连续曲率圆角与柔和投影，全套替换 `.icns` / `.png` / `.ico`。
- **弹层与表单排版修复**：根治地址栏联想弹层（`omni`）`rect` 模式双重坐标偏移；全局修复按钮在行内表单中被挤压竖排溢出（分组规则、重载映射、脚本安装、工作区保存）。
- **已保存密码与令牌全链路升级**：新增 AES-256-GCM 加密令牌（Token）存储与按需解密；弹窗按填写字段逐项完整展示（备注、企业名称、企业账号、用户名），密码与令牌/开发者证书默认遮罩、支持小眼睛显隐与一键复制，新增顶部搜索与手动添加，修复改密后旧明文缓存与误点遮罩丢数据。
- **核心交互精修**：内置起始页自动跟随主壳浅/深色主题；移除左侧垂直页签栏分组头双击重命名（保留右键重命名）；修复地址栏侧栏按钮高亮反转；固定页签网格支持鼠标中键关闭；修复顶栏拖拽排序偶发吞改动与拖入折叠分组落位脉冲反馈。

### 工程瘦身
- 彻底下线旧版 v1 渲染层与旧浮层宿主，精简 37,500+ 行遗留代码与历史脚本；前端构建产物改为按需自动编译不入库，并配置 `.gitattributes` 校准仓库语言统计。

## 2.0.0（2026-11-27）

> 里程碑大版本：正式更名为 **Strata**，完成 v2 Edge 风格界面重构（React 19 + TypeScript + Vite）与原生视图体验打磨，并接入 GitHub 私有仓库进行规范化管理。

### 核心变更

- **品牌升级与数据迁移**：项目由 FXK MultiContainer / Fx Browser 正式更名为 **Strata**（`com.strata.browser`），更换全新 macOS 规范应用图标并自动兼容历史用户数据目录迁移。
- **v2 Edge 风格 UI 重构（`src/ui/`）**：引入 React + TypeScript + Vite 构建体系，提供 12 套内置配色主题、Edge 原生感容器页签、5 列固定页签网格、折叠图标栏分组条带/角标、FLIP 平滑拖拽排序动画与页签拖拽分离窗口（Drag-to-Detach）。
- **右侧共享浮层侧栏增强**：侧栏站点与主页面共享 Google OAuth Firefox UA 及站点补丁预加载；修复窗口回切误收侧栏；内置侧栏抖音默认网页全屏、解除静音与最高画质。
- **认证、下载与页签细节**：修复凭据提示弹层叠放层级、恢复分组快捷键、支持 Google 拒绝页回跳解包；优化下载完成图标动效与自动展开下载弹层；新增 `stripTitleBadge` 标题未读角标清理设置；优化书签新标签打开位置。
- **仓库与工程规范化**：更新面向 Strata v2.0.0 的 `README.md`，新增 `CONTRIBUTING.md`、Issue/PR 模板与敏感凭据忽略规则。

## 0.5.52（2026-11-21）

> 这一版是「交互三件 + 两件后台行为」：控件尺寸收敛成一套令牌、下载进度不再一帧一跳、所有弹层点外面都能收起来（点网页区、点侧栏区、点页签栏都算）；后台页签从「看不见就冻结」改成「先节流、停放满 15 秒才冻结」，正在出声和正在下载的页签豁免；侧栏宽度改成每个站点各记一份。层级契约不动（见 `reports/ux-spec.md` F 节；本轮**新增 F.13「弹层点外部关闭」与 F.14「后台页签生命周期」，并作废 F.4.1 D-2 第 ③ 条**）。证据见 `reports/ui-round5-survey-2026-11-21.md`、`reports/ui-fix-round5-2026-11-21.md`、`reports/ui-full-sweep-panels-2026-11-21.md`。

### 新增

- **后台页签分级停用：节流 → 15 秒冻结 → 出声/下载豁免**（`src/main/power.js` 重写）。**修复前**：页签一不可见就走「冻结」，后台页面立刻被冻住，切回来要重新加载，滚动位置和刚填的一半内容都没了。**现在分两级**：① **停放（park）**——页签一变成不可见（切页签、切容器、视图被隐藏、窗口最小化）就 `setBackgroundThrottling(true)`，rAF 停、`setInterval` 压到 1 秒，同时通过 `onParkChange` 通知上层静音并暂停媒体；② **冻结（freeze）**——停放满 `parkFreezeSeconds`（默认 **15 秒**，`src/main/container/settings-defaults.js:65`）才 `Page.setWebLifecycleState('frozen')`。冻结不 reload，DOM 与滚动位置保留；切回走 `views:visible` → `unpark` → `thaw`，先解冻再显示。**三条豁免**：Agent 正在操作的容器（`power.js:121-134` 查 `manager.agentActiveOf`）、有 progressing 且未 paused 的下载（注入的 `isFreezeBlocked`）、停放时正在出声的页签（`power.js:344`，整段只节流不冻结）。**顺带修一个真缺陷**：原 `sweep` 里的 `if (keep.has(t.id)) continue` 让「切到别的容器后，旧容器的主页签」永远不冻结（`power.js:338-346` 注释记录），现在只有真正可见的才跳过。
- **侧栏宽度每个站点各记一份，可拖、双击复位**。**修复前**：侧栏只有一个全局宽度，给 A 站拖到 520、切到 B 站还是 520，用户每换一个站点都得重拖。**现在**：主进程 `state.siteWidths`（`src/main/sidebar.js:175`）按 `siteId → px` 存，`layoutHost` 用 `widthOf(activeId)` 回落全局宽度（`:209`）；IPC `fxk:sb:resize` 收 `{ width, siteId }`（`:1048`）、preload 透传 `sb.resize(width, siteId)`（`src/preload/sidebar-preload.cjs:10`）。渲染层拖动时用 rAF 实时 `sb.resize(x, activeId)` 跟手（`src/renderer/sidebar.js:264`），松手才 `rememberW` 落盘（`:279-281`，主进程 200ms 防抖），双击复位只影响当前站点（`:286-288`），删站点时清掉它的宽度（`src/main/sidebar.js:974`）。

### 修复

- **所有弹层点外面能收起来了——包括点网页区和点侧栏区**（鱼仔 2026-11-21 原话「点网页没反应、面板也不关」）。**修复前**：面板（历史/下载/收藏/命令面板/查找条/主题/已保存密码/设置/添加网站）是 `mode=fit` 的小浮层，浮层视图只裁到面板那一小块（+8px 内边距）；矩形外面是网页区和侧栏这两个**独立的 WebContentsView**，那一下点击既进不了浮层也进不了壳 —— 就是黑洞：面板不关，网页也没响应，得点第二次。**修法**：面板登记 `dismissOnOutside` 后，`panel-host.js` 的 `syncOutsideCapture()`（`:120`）把「外部点击捕获」打开，`overlay-bridge.js` 的 `coverRect()`（`:342`）把浮层矩形扩成「整块内容区」——从 `#viewport` 顶部（地址栏下沿）到窗口底、**x:0 通栏**，因此能同时接住网页区和左侧侧栏区；浮层页里的透明 `.ov-cover` 接住那一下 `mousedown` 回传 `outside`，壳侧 `dismissTopOnOutside()`（`panel-host.js:108`）**只关「栈顶且登记了 `dismissOnOutside`」的那一层**，一次点击最多关一层，与 Esc 同一口径。**为什么不用 `mode=full`**：full 会连带 `yieldSidebar` 把侧栏收起来（0.5.49 才把「铺满」和「让位」拆开），cover 只改几何、不动让位。**顶栏和页签栏故意不盖**：盖上去会让「点 ★/⏱/⤓ 只关面板、按钮不响应」，把那一次点击留给壳自己的 `document mousedown` 监听（`overlay-bridge.js:332-341` 注释写了这个取舍）。**实测**：9 个弹层逐个验证点页签栏 / 点网页区 / 点侧栏区都能收起，收起后 `host.visible=false`、无残留拦截层、侧栏能再打开（`sidebar` 矩形 246 ↔ 1）。**顺带修掉两个真 bug**：① `handle.update` 把 `cover` 字段抹掉，导致首帧没有捕获层；② `pending.onCmd` 把 `ev`/`outside` 当未知指令丢弃，使查找条点外面无效。
- **下载进度不再一帧一跳**。**修复前**：每来一条进度就用 `style.width` 直接改宽度，10 个大文件同时下时进度条闪成频闪灯，未知总大小时（`total=0`）只能画一个静止的 0%。**现在**：已知总大小用 `transform: scaleX()`（不再写 `width`，全文件已无 `style.width`），过渡 `.12s` 且带 `prefers-reduced-motion` 兜底；未知总大小画一条 indeterminate 光带（`@keyframes dlIndet` 1.05 秒）；进度推送在渲染层合并到 **100ms**（约 10fps，`src/renderer/panels/downloads.js:467-482`），数据本身不合并。

### 变更

- **按钮统一规格 B01–B12**（`reports/ui-fix-round5-2026-11-21.md` §2 是完整对照表）。新增四个控件令牌：`--ctl-lg: 32px`（顶栏 / 地址栏 / 面板头部的主按钮）/ `--ctl-md: 26px`（星标、rail 收起、行尾操作）/ `--ctl-sm: 24px`（行内小按钮的最小高度）/ `--ico-lg: 16px`（配 32px 按钮的图标边长），见 `src/renderer/styles/base.css:63-71`。落地：`.icon-btn` 由 28×28/13px 改为 **32×32/16px**（`styles/stage.css:23-25`）；删掉 `misc.css:608` 的 26×26 特例；star 22→26、rail 22→26、`dl-ico-btn` 28→32、`dl-act` 26 且 svg 15→16、`hist-act` 行内最小 26×24、`mini-act` 最小高度 24。**页签关闭按钮只到 22，不上 26**：26 会把 32 高的页签行撑到 40，页签栏整体变厚。

- **用户脚本的跨站请求现在需要显式授权（`// @connect <域名>`）—— 这是安全收口，不是 bug**。**修复前**：脚本（或借脚本闭包执行的本页 JS）对任意地址发 `GM_xmlhttpRequest` / `GM_download` 都不被拦，等于把「替用户读任意站点 / 把任意文件落盘」的能力白送出去（t125 实测：页面 JS 可以借脚本闭包跑起特权请求）。**现在**：只有「本页同源 ∪ 本页命中的窄匹配脚本声明的 `@connect` 域」能连，其它一律拒；两个入口（请求 / 下载）共用同一判据。装过的脚本升级后如果突然不工作，先去 **设置 → 用户脚本** 看「最近被拦截」——那里写着哪个域被拦、为什么、加哪一行 `@connect` 能放行。证据见 `reports/ui-fix-userscript-privilege-2026-11-22.md`、`reports/ui-fix-userscript-connect-semantics-2026-11-22.md`。

  一个最小可用的脚本头（要连 `api.example.com` 就必须显式写 `@connect`）：

  ```js
  // ==UserScript==
  // @name         我的脚本
  // @match        *://www.example.com/*
  // @connect      api.example.com
  // ==/UserScript==
  ```

  没有 `@connect` 行 = 只能读本页同源；写 `@connect example.com` 时连 `api.example.com` 也放行（裸域含子域）；写 `@connect *` 不算授权，会被拒绝并在设置页点名是哪个脚本声明的。
- **`@match` 现在支持写端口**（`*://host:8080/*`）。**修复前**：写端口的脚本被当成「主机名里带冒号」，永远不注入 —— 用户以为脚本坏了，作者以为客户端不支持。**现在**：显式端口参与匹配。**注意**：以前写端口、实际从不生效的脚本，更新后会**突然开始工作**，这是修好的行为，不是行为变更。
- **`@connect` 的裸域现在覆盖子域**（写 `example.com` 即授权 `api.example.com`，与油猴生态惯例一致）。`@match` 保持精确语义（`*://example.com/*` 不匹配 `www.example.com`）；`@connect *` 仍被拒绝，但拒绝文案会点名是哪个脚本声明的通配授权、并提示改成具体域名。
- **设置 → 用户脚本：每个脚本显示授权域，列表下方新增「最近被拦截的请求」**。授权域是脚本声明的 `@connect` 集合（通配的会标注「已按安全策略忽略」）；拦截记录给出域名、通道（跨站请求 / 下载）与修法。这是给用户回答「我的脚本为什么不工作了」的出口 —— 以前唯一的可见面是脚本自己的 `onerror`，网页里什么都看不到。规则见 `reports/ux-spec.md` F.16（R19.1–R19.4）。

### 已知限制

- 五处表单弹窗（新建容器 / 重命名 / 删除确认等，`src/renderer/panels/modal.js`）**故意不登记 `dismissOnOutside`**：点到外面就关会把已经填了一半的内容丢掉，宁可要求用户按取消/Esc。`reports/ux-spec.md` F.13 把这一类登记为豁免。
- 「添加网站」弹层在侧栏独立视图里绘制，跨视图的那一半外部点击要改 `src/main/sidebar.js` 才能收，本轮未做（侧栏内部点 scrim 已可关）。
- 点击外部现在是「**先关面板，并吞掉这一次点击**」，不再穿透给网页 —— 这是有意的语义变更，理由与判据见 `reports/ux-spec.md` F.13（原 F.4.1 D-2 第 ③ 条作废）。
- **Google 系登录在内部浏览器里仍然会被拒**（提交账号后返回 `v3/signin/rejected`「此浏览器或应用可能不安全」）。把 UA / Client Hints 改成真 Chrome **不能**通过 —— 四组对照全部被拒（`reports/ui-google-login-fix-2026-11-21.md` §8），所以本版不再尝试伪装，改成在拒绝页给「用系统浏览器打开」的降级入口（§5）。不要把「UA 自洽」读成「Google 可登录」。
- **平台认证器（passkey / Touch ID）需要重新签名后才可用**。`app.configureWebAuthn({touchID})` 已在 app ready 前调用且不崩（`src/main/index.js:113-136`），但当前自签构建缺 `keychain-access-groups` 授权、也没有有效 team identifier，实测 `isUserVerifyingPlatformAuthenticatorAvailable()` 仍为 `false`、`create({platform})` 挂起（隔离实例 7450 开 / 7453 关两套完全一致，报告 §4 与 §12）。真可用需要带 `keychain-access-groups=<TeamID>.com.fxbrowser.app.webauthn` 重新签名，再按报告 §12.3 复验。
- **跨设备 passkey 需要更高内核版本**。Electron 44.7.0 的 `ConfigureWebAuthnOptions` 只有 `touchID`，凭据设备绑定、不同步 iCloud 钥匙串，「用 iPhone 上的 passkey 登录」当前做不到（报告 §4.2、§12.4），只能等内核升级。

## 0.5.51（2026-11-21 · 补记）

> 这一版只做两件事：把表头 `th` 的内容盒从 47 收到 45，让表头表**外框**回到 47；构建脚本固化 `entitlements` 与启动方式。证据见 `reports/ui-verify-header-round4-2026-11-21.md`、`reports/verify-evidence-header-t31/`。

### 修复

- **表头量纲**：`th` 内容盒 47 → 45，表头表外框回到 **47（±1）**。真机尺寸 fixture 上，表头底边与数据首行的关系由 `diff=+1.5`（表头压住首行 1.5px）变为 `diff=-0.5`，跨进 ±1 区间；三张表头表（左固定 / 主 / 右固定）必须等高 47，只要有一张不是 47，最右「操作」列立刻错位（F.12.3）。
- **已知取舍（T31-03）**：`th` 内容盒少 2px 后，标题与下方灰字徽标由「留白 3px」变成「贴住」（fixture 实测相切、`overlapTitle=0`，不重叠不裁字）。若真机看着挤，正确方向是徽标改绝对定位后不参与行盒，**不是**把高度加回去（加回去 A3 复发）。

### 变更

- **构建**：`build.sh` 固化 `entitlements.plist` 与启动方式，默认 ad-hoc 签名，避免本地证书导致 amfid 拒载。

## 0.5.50（2026-11-21）

> 这一版不动层级契约（见 0.5.49 与 `reports/ux-spec.md` F 节），修的是「开关语义」和「内置脚本把两件事画错了」：面板按钮点开之后收不回来、叠开面板先关下层会残留镜像标记、用户脚本菜单在 9 个容器上堆成 54 条、纷享列表的表头 API 名徽标把表体 thead 撑高 16.5px。证据见 `reports/ui-fix-2026-11-20.md` §9–§11、`reports/ui-fix-menus-2026-11-21.md`、`reports/ui-verify-toggle-round2-2026-11-21.md`、`reports/header-probe-2026-11-21.md`。

### 修复

- **面板按钮第二次点击能收回了**（下载 / 历史 / 命令面板 / ⌘F 查找 / 收藏夹 / 主题 / 已保存密码七个入口）。**修复前**：这些入口只有「打开」这一半，第二次点击的 `show` 序列是 `true / true / true`，浮层视图 `host.visible` 也恒为 `[True] [True] [True]`（HEAD `ae0bb41` 隔离实例实跑），面板只能靠 Esc 或点面板外面关。**根因**：开/关判断散在各面板自己的调用点，没有唯一表达处 —— 有的文件只导出 `openXxx()`，按钮直接调它，于是「已经开着」这一状态根本没人判。**修法**：`panel-host.js` 新增 `togglePanel(mask, opts)`（`:232`）—— 已开走 `hidePanel` 返回 false；未开且没有 `beforeShow` 就同步 `showPanel`；有 `beforeShow`（要取数据）则先准备再显示，绝不为 toggle 改成「先开再取」（R2：内容到位才显示），准备期间连点由 `preparing` 忽略。七个入口全部改为调它：`downloads.js:412`、`history.js:119`、`palette.js:58`、`favorites.js:282`、`theme.js:119`、`credential.js:411`、`find.js:355`（`findApi.toggle = isOpen() ? close() : open()`），设置面板另由 `settings.js:1042` 的 `toggleSettings()` 以 `panel-host.isPanelOpen(mask)` 为判据（不看 class —— 浮层接管绘制后 class 与「入口是否开着」是两套状态）。**修复后实测**：五入口 + ⌘F + 已保存密码三连点全部 `false → true → false → true`，16ms × 16 帧采样 0 帧出现「class 已关但 `host.visible` 仍 true」，关闭 300ms 内 `host.visible=false`。
- **叠开面板「先关下层」不再残留镜像标记**。**现象**：开下载 A → 开历史 B → 点下载关掉 A，A 的 `.mirror-src` 留在 DOM 里（`residual=2`），再把 B 也关掉仍然剩 1（`afterAll=1`）。肉眼与功能测试都看不出来 —— 它污染的是「壳 DOM 里这一份只用来量尺寸」这个 per-element 旗标，残留元素下次被连带显示时仍是 `visibility:hidden`。**根因**：`panel-host.js:179` 的 `hidePanel` 在 `syncMirrorNow(true)` 之后写的是 `if (!stack.length) mask.classList.remove(MIRROR_SRC)`，把 per-element 旗标当成了「整个壳要不要绘制」的全局开关；而浮层画什么由 `collectMirrorRoots` 按「当前打开集合 + styleShows」重建，从不读这个标记，被关的 mask 也早已 splice 出栈。**修法**：无条件摘（`panel-host.js:203`），语义改为「谁被关，谁摘标记」。**防复发**：`scripts/entry-sweep.mjs` 新增 `MIRROR_PROBE`（`:138`）+ `mirrorProbeOk`（`:173`）+ 首条入口前只跑一次的 `mirrorProbe()`（`:181`），断言两条 —— ① 被关掉的 A 不在残留名单里；② 两层全关后 `.mirror-src` 归零；`resetHard`（`:392`）在 RESET 之前采样（RESET 自己会 wipe，跑完再探恒为 0），失败时 md 顶部打 ❌ 并 `exitCode=1`。**判别力**（同一隔离实例、同一脚本、只把 `panel-host.js` 换回 HEAD 写法）：旧写法 `residual=2 / ids=[histMask,dlMask] / afterAll=1` → FAIL；新写法 `residual=1 / ids=[dlMask] / afterAll=0` → OK（`residual===1` 是预期：还在显示的 B 必须保留标记）。
- **用户脚本菜单不再重复成 54 条**（鱼仔 2026-11-20 18:00、2026-11-21 03:56 两次直报）。**修复前**：设置 → 高级 → 用户脚本里，内置脚本「纷享销客实施助手 v1.13.0」下面的 GM 菜单按钮按 9 个容器 × 6 条全量返回，卡片被撑到截断。**根因四处叠加**：① 修复前 `userscripts.js` 的 `out.menus` 把该脚本所有页面注册过的菜单全量返回、不按 wcId 聚合（现 `userscripts.js:358` 已改为 `out.menus = latestMenus(s.id)`）；② `registerMenu` 的去重键是 `(wcId, name)`，而内置脚本把实时状态拼进名字（「切换：字段解锁（当前开）」），开关一变名字就变、旧条目留着 —— 同一个页面也会叠；③ `clearMenusOf` 只由 `userscript-ipc.js:12` 在该页面重新 bootstrap 时调，webContents 销毁时全仓没有钩子；④ `findMenu` 只按 name 取第一条，点击可能打到别的容器/后台视图（用户体感「点了没反应」，toast 弹在看不见的页面上）。**修法**：菜单身份改用脚本自己声明的 `menuId`（`fk-unlock` / `fk-copyid` / `fk-headers` / `fk-objs` / `fk-probe` / `fk-dump`，`src/main/inject/builtin/fxk-helper.user.js:3043-3064`，**一经发布不要改**），显示文案与身份彻底分离；键改 `(wcId, menuId)`（`userscripts.js:512`）；`latestMenus()`（`:539`）按身份分组、每组取最近文案，条数恒为 6；`watchMenuOwner()`（`:502`）挂 `wc.once('destroyed')` 做清理；`findMenu(scriptId, { menuId, name, wcId, preferWcIds })`（`:562`）优先命中活动容器的页面、name 仅作老脚本回退；preload 桥此前把 `menuId` 丢在白名单外，已在 `src/preload/userscript-host.cjs:55-59` 透传，并让 `GM_registerMenuCommand` 支持第三参 `{ id }`。**实测**：三个容器各 6 条；同页三轮注册仍是 6 条（文案「当前开/关」来回变）；真实 toggle 三轮 6 / 6 / 6；两个方向点击只作用在当前活动容器（另一容器 localStorage 无该键）；删掉两个页签后 `us.list()` 的 menus 归 0 —— 证明是被 `destroyed` 真清掉，不是被聚合掩盖。
- **纷享列表表头字段 API 名徽标重写**（内置脚本 v1.13.0，鱼仔 2026-11-21 要求恢复常显）。**事实**：纷享列表不是一张表，而是六张 —— 表头三张（左固定 `j-header-fixed` / 主 `tb j-header-tb` / 右固定 `j-header-fixed`）+ 表体三张，表体表各自还带一个**空壳 thead**，默认高度 0。**修复前的错**：旧 `scanHeaders()` 以「`tbody tr` 非空」作为挂徽标的前提，而表头表结构上就没有 tbody —— 真表头整张被跳过，表体表的空壳 thead 反被当成表头挂了 98 枚徽标，把那层从 0 撑到 16.5px：数据行整体下移 16.5px、右固定「操作」列的表体没有这段高度、整列错位 16px，而真正带中文标题的 98 个表头 th 一枚徽标都没有。**修法（t25/t27 定稿形态，不再是 t18 的「标题过半 + display:block」）**：① 角色判定改**结构判据** `looksLikeHeaderTable()`（`fxk-helper.user.js:2621-2627`）—— thead 里有 th 行（`pickHeaderRow()`，`:2375`）**且这张表自己没有 tbody 元素**（`hasBodyRows()`，`:2633-2639`）才是表头表；「标题过半」降级为列内辅助结论（`:2654-2657`），**禁止再用 tbody 行数判**；② 数据行降级为字段名取样源 `bodyRowsForHeader()`（`:2798`）；③ `HEADER_MIN_H = 47`（`:2080`）由 `applyHeaderHeight()`（`:2874-2899`）**一个函数、同一个常数一次性抬三张表头表**（标题行 19 + 徽标行 18 + 留白 10 = 47），th 写 `style.height`（table-cell 的 `min-height` 会被忽略，而 `height` 语义就是「至少这么高」），夹住表头的定高容器同步写 `minHeight`（`headerClipAncestor()`，`:2853`），不动 `height` / `overflow`，横向滚动原样保留；④ **徽标改绝对定位，不再参与列宽**：`buildApiBadge()` 写 `position:absolute; left:6px; right:8px; bottom:2px; max-width`（`:2171-2194`，`:2179`），定位祖先由 `ensurePositionedTh()`（`:2238-2247`，只在 computed position 为 static 时补一次 relative）保证，宽度由 `clampBadgeWidth()`（`:2260-2270`）按列宽写死像素（下限 12px），徽标行高钉死 16px（`:2352-2354`）—— 于是列宽只由标题行决定，与 API 名长短完全无关（t23 A7「100 列里 20 列偏移、最大 1.71px」由此消失）；⑤ 表体空壳 thead 的徽标全部摘除、高度回 0（`scanHeaders()` `:2982-2985` + `resetHeaderHeights()` `:2904-2924`），视图切换 / recycle 时幂等还原；⑥ 滚动复查带上配对表头表（`headerTablesForBody()`，`:2820`；调用 `:2956-2966`），防 recycle 后串列；⑦ **兄弟表兜底**（结构变体防御）：`adoptSiblingHeaderTables()`（`:2671-2698`）把「同容器、列数 ≤ 3、thead 至少 1 个中文标题（T26-02 的校验）、且页面上存在宽表体」的固定列兄弟表补回表头组 —— 万一宿主给表头表补了空 tbody、主判据失效，这条会把左右固定表头捞回来，否则又回到「左右矮 18.5px + 徽标全丢」；⑧ **单表结构回退**：页面上没有独立表头表时（详情页子表 / 日志页表格），`promoteSingleTableHeaders()`（`:2753-2769`）按三条护栏整表提升，位置在兄弟兜底之后、表体 thead 清零之前（`:2971-2976`）—— 晚一步就会闪一帧「挂上 → 被清掉」；三条护栏（可见数据行 ≥ 1 / thead 末行 TH ≥ 2 / 至少一个 th 取到真字段名）见 `reports/ux-spec.md` F.12.9；⑨ 窄列不再整体跳过（原 < 60px 不挂），改 `maxWidth` 压缩显示 2~3 个字符 + …（`:2278-2291`），完整名靠点击复制。**验证**：t28 独立验收 A1–A12 + 负向护栏（A/B/C/D/E 五表并存）全 PASS，见 `reports/ui-verify-header-round3-2026-11-21.md`；真实登录态列表待装机后用 `scripts/header-probe.mjs --strict` 复验（命令见 `reports/README.md` §8.1）。**代价**：表头从 30 涨到 47，这是刻意的取舍（用 17px 表头高度换常显且零错位），不是缺陷；本轮遗留 T28-01（徽标与标题重叠 2.5px）已在「已知问题」登记。
- **设置齿轮是开关**：`settings.js:1042` 新增 `toggleSettings()` —— 已开则 `closeSettings()`（同时摘 `body.modal-open`、解冻定格层，成对），未开则 `await openSettings()`；判据用 `panel-host.isPanelOpen(mask)`，不用 `classList.contains('show')`。接线在 `layout.js:183-187`。需要说明：`src/renderer/index.html` 自 0.5.47 删「⚙ 管理面板」起就**没有** `id="btnSettings"`（`sidebar.js:135` 有那条注释），全仓 `btnSettings` 只出现在 `layout.js` 这一行，所以这行是**防御性绑定**（将来补回齿轮即自动是开关语义）；设置当前的真实入口仍是「更多 → 设置…」与主进程应用菜单，这两条按契约保持「强开幂等」，未改成开关。

### 新增

- `scripts/check-layers.mjs` 新增**规则 5：按钮/快捷键入口必须是 toggle**（`:208`），工作区 0 处只开不关、HEAD 版命中 7 处（含 `scripts/check-layers.mjs:21-31` 注释里点名的同族文件），证明规则不是「永远绿灯」的假自检。
- `scripts/header-probe.mjs`：纷享六表结构只读探针，把「挂错表」量成 A1–A7 机读判据（A8/A9 为代码审查项与交互项，探针不打分），默认恒 exit 0、`--strict` 有 FAIL 才 exit 1。0.5.49 修复前基线落在 `reports/header-probe-baseline-2026-11-21.json`。
- `scripts/entry-sweep.mjs` 增补：`--static` 静态矩阵自检（70 条入口，退出码语义同前）+ 上文 `MIRROR_PROBE` 镜像残留回归。

### 文档

- `reports/ux-spec.md` 新增 **F.12「列表表头字段 API 名徽标」**：六表结构事实、判角色规则（禁止用 tbody 行数）、三张表头表等高 47 的高度契约、无标题列的处置、常显是鱼仔 2026-11-21 的决策（D1）、以及 30→47 的取舍登记。
- `reports/README.md` 增补本轮脚本与报告索引、以及 0.5.50 装机后的复验清单（可直接粘贴的命令）。

### 已知问题

- **R-01｜`#credPop` 仍绕过统一入口（沿用 0.5.49，仍未修）**：`src/renderer/panels/credential.js:32`、`:44`、`:76` 仍自己 `classList.add('show')`，没走 `panel-host`。不产生全窗死区（`position:fixed` 居中卡片、无遮罩、60s 自隐），但它在镜像根名单里，镜像走 40ms 观察器，代码路径上仍有 ≤40ms 的壳内自绘窗口。下轮修法：改走 `showPanel`/`hidePanel`，并把 `scripts/check-layers.mjs` 规则 3 的识别方式从「变量名含 `mask`」改成「面板根 id 白名单 + 绑定」（当前 `MASK_TOGGLE_RE` 在 `scripts/check-layers.mjs:135`，只认 `*mask` / `*Mask` 变量名，而 `#credPop` 的变量叫 `pop`，所以漏网）。**行号勘误**：0.5.49 段与 `reports/ux-spec.md` F.10 表里引用的 `check-layers.mjs:119` 是当时的行号，t15 增补规则 5 后已移到 `scripts/check-layers.mjs:135`（`MASK_TOGGLE_RE`），以本段为准。
- **R2-02 / I-01｜`entry-sweep` 的 `judge()` 对「整窗吃点击」的判定仍以 `mode` 与固定阈值为主**：t9 已落 D-1/D-2（遮罩 alpha > 0.05 或内容占比 ≥ 60% 记豁免），但 round 1 / round 2 复验都记了「仍无面积判据、合法 L6 模态可能被报成吞点击候选」；本轮实跑 3 条未触发，改动属另一任务范围。评审口径仍是：`mode` 字段单独不作证据，要看 `contentSize` 与穿透。
- **I-02｜命令面板关闭后 `overlayHost.debugInfo().mode` 仍留 `full`**（`visible=false`、`rect=[0,0,0,0]`）：只是状态字段没复位，无视觉与交互影响。
- **T26-03｜徽标顶与 `.icon-title` 底重叠**（info，t26 round 2 提出）：99 枚徽标 top=168.5、其上方 `.icon-title` bottom=170，重叠 1.5px（视觉上徽标上沿切进标题下缘）。证据 `reports/ui-verify-header-round2-2026-11-21.md` §6 T26-03（`run.json.judge.A5.detail.titleOverlaps`，首条 `overlapTitle:1.5`）。round 3 复核为 2.5px，见下条 T28-01；两条按 verifier 原始定性分别登记，不合并。
- **T28-01｜99/99 枚徽标与 `.icon-title` 垂直重叠 2.5px**（low，round 3 实测）：`run.json → judge.A5.detail` 的 `titleOverlapCount = 99`、`overlapTitle = 2.5px`（例 head-left col2 `top=167.5 / bottom=185.5 / iconTitleBottom=170`）。**几何原因**：th 高 47px（上下 padding 6px）、标题行高约 20px 落在上方、徽标 `position:absolute; bottom:2px` 高 18px 贴在下方 ⇒ 20 + 18 = 38px 与可用内容高 35px 冲突，必然交叠；fixer 把徽标 `bottom` 由 1px 调到 2px（`src/main/inject/builtin/fxk-helper.user.js:2182`）本意修 T26-03，**方向反了**，重叠由 1.5px 增大到 2.5px。**本轮不修的理由**：① 不阻断 —— 徽标未压数据行（A5 offender 0），只是与标题下缘交叠 2.5px，且属几何取舍（47 = 19 + 18 + 10 的高度契约本身没有给标题留出「标题 + 徽标各占满」的空间，要 0 重叠必须把 th 抬到约 50px 或压徽标行高，两者都会动 F.12.3 与三表等高 / 首行对齐）；② 修法需要真机像素复核（隔离实例离屏、`capturePage` 不可用，round 3 局限 3 已记），computed 布局数字与真机亚像素可能有差；③ 下一轮动作：装机后用 `scripts/header-probe.mjs` 量真实 `overlapTitle`，若肉眼可见再在 `HEADER_MIN_H` 或徽标行高里二选一调整，并同步 F.12.3 与探针判据。
- **T28-02｜`scripts/header-verify-t26.mjs` 的 A9 判定有采集竞态**（low，脚本问题不是产品问题）：fixer 自测 PASS，verifier 实跑 FAIL（`followOk=false`），但独立 `--a9-watch` 证明产品 **1ms 就跟随**。根因：`scripts/header-verify-t26.mjs:441` 是固定 `await sleep(700)` 后一次性读结果，不看「是否已经跟上」，页签忙 / 回收慢时天然误判。**后续复跑该脚本若再报 A9 FAIL，不要据此判产品回退**（轮询写法见 `scripts/header-verify-t28.mjs:625-653` 的 `--a9-watch`）。下轮修法：mutate 后轮询徽标文本直至跟随或超时 2s 再判定。
- **T28-03｜`scripts/header-probe-t26-multi.mjs` 的 verdict 文案与退出码冲突**（info）：三种模式都 12/12（EXIT=0），末行仍打印「结论未成立，需人工判读」（`scripts/header-probe-t26-multi.mjs:174-177`：只有 `currentAllTitledLackBadges && headAllTitledHaveBadges` 才给「成立」），易被误读为失败。下轮把 verdict 文案区分「有判别力 / 无判别力」两种，并说明方向① 对 HEAD 无判别力属预期（round 3 §6 的 A12 判别力口径）。
- **t28 独立复验结论（round 3）**：`reports/ui-verify-header-round3-2026-11-21.md` 判 **pass** —— A1–A12 全部 PASS、负向护栏（A/B/C/D/E 五表并存）全 PASS 且判据对 HEAD 有判别力、三条 verify 命令 exit 0；遗留只有上面 4 条 low/info，均不阻断（T28-01 建议下轮顺手修）。0.5.49/0.5.50 的表头域到此收敛，发布不再等复验。

> 版本号一致性（本轮已核）：`package.json:4` 的 `"version"` 已是 `"0.5.50"`；打包产物 `dist/Fx Browser.app/Contents/Info.plist` 的 `CFBundleShortVersionString` 由 `build.sh` 从 package.json 写入（打包后用 `plutil -p` 核）；设置面板底部与 `GET /health` 的 `version` 都读 `app.getVersion()`，同源。**本轮实测**：`dist/Fx Browser.app/Contents/Info.plist` 的 `CFBundleShortVersionString` = 0.5.50、产物内 `Contents/Resources/app/package.json` 的 `version` = 0.5.50，与源码树一致（设置面板与 `/health` 读 `app.getVersion()`，同源）。文档侧无待办，剩下的是鱼仔真机覆盖安装与按 README §8 复验。

## 0.5.49（2026-11-20）

> 这一版把「谁盖住谁」从二十多个散落的 `z-index` 数字收敛成一套分层契约，并修掉它带出来的一串交互问题（遮罩吞点击 / 侧栏打不开 / ⌘F 查找 / 历史记录闪层）。契约正文见 `reports/ux-spec.md` 的 F 节，审计与验收证据见 `reports/ui-layers-audit-2026-11-20.md`、`ui-fix`、`ui-verify`、`ui-review` 四份报告。

### 修复

- **历史记录不再「先出现在页面下层、再跳到最上层」**（鱼仔 m00133「点击历史记录，看起来像是默认在页面下面又重新调起到最高层」）：原来先把面板画进壳 DOM、再等 40ms 观察器去抖才开浮层，中间必然有一帧被网页盖住。现在 `panel-host` 把「决定壳里画不画 → 显示 → 让位 → 立即同步镜像」放进同一个函数，逐帧采样 26 帧里「壳内已显示但镜像未就位」的帧数为 0。
- **⌘F 查找条下面不再有点不动的区域**：浮层视图原来按写死的 500×460 铺开，查找栏只占顶部一行，剩下约 22.6 万像素² 的透明区域把点击全吃掉。现在按查找栏实测尺寸算（484×58），栏外点击正常落到网页。
- **侧栏不会再用过一次浮层就再也打不开**（⌘B 无反应）：原来的让位是一个全局布尔，一旦置真就把侧栏布局直接早退，而复位只挂在「浮层不可见」这一个点上。现在让位是按理由、按矩形的**租约**，任何一条解除都不影响别的，浮层崩溃也会兜底释放。
- **历史 / 下载 / 已保存密码这类小面板不再整窗吃点击**：判据从「根节点有没有 `.modal-mask` 类」反转成默认 `fit`，只有真模态或显式声明才全窗拦截。历史 616×255、下载 396×191、密码 536×254，面板外点得到网页。
- **右键菜单、拖拽卡片打开时侧栏不再整条消失**：「铺满（catch）」和「让位（suppress）」拆成两个字段后，菜单保持全窗接事件但不让任何视图让位。
- **主题面板点开不再闪一下**：它原先直接切 `hidden`、绕过了统一入口，是 0.5.48 里最后一个「壳先自己画、浮层后跟上」的入口（实测 48–54ms 空窗）。改走 `panel-host` 后壳内自绘 0 帧，镜像到位差 ≤1ms。
- **面板外一圈硬边灰框**（鱼仔截图直报）：不是遮罩底色的问题，是镜像面板自带的 24px 大投影被浮层视图矩形按 8px 硬裁。已把限定在镜像树内的投影收紧为 `0 3px 5px`，像素 A/B（alpha 通道）从 9/21/9/49/49/36/90/35 降到 0/0/0/0/0/10/0/0。
- **Esc 一次只关一层**：原来壳内 9 处各自监听 `keydown Escape`，一次 Esc 会连环关掉设置、查找条和模态。现在统一进 `escStack`（捕获阶段截断），设置 + 主题同开时 Esc① 只关设置、Esc② 关主题。
- **按 ⌘F 时侧栏不再整条消失**：查找条是 L2 局部浮层，不该触发整块视图让位。
- **浮层画布会缩回去了**：原来「只放大不缩小」，用过大面板后留一块永久透明死区；现在按新并集重算，允许收缩。

### 重构

- **`--z-*` 成为全仓唯一层级来源**：新增 `src/renderer/styles/layers.css`，七层 L0–L6（`--z-base:0` / `--z-chrome:100` / `--z-inline:900` / `--z-panel:9000` / `--z-transient:90000` / `--z-toast:95000` / `--z-modal:99999`）加同层位次 `calc(+N)`。`src/renderer` 下 `z-index ≥100` 的裸写从 37 处降到 **0 处**，`9999` 一值三用（模态 / toast / 拖影）的情况消失。
- **面板级浮层有了唯一入口** `panel-host.js`（`showPanel` / `hidePanel` / `hideAllPanels` + `installEsc`）：历史、收藏、下载、设置、命令面板、已保存密码、新建容器等模态、主题面板全部改走它，「显示 / 让位 / 恢复」在同一个函数里成对完成。
- **`mode` 与 `yieldSidebar` 解耦**：前者只决定浮层视图几何与是否捕获全窗点击，后者只决定是否让网页/侧栏让位，默认 `fit` + `false`，例外清单登记在 `ux-spec.md` F.10。
- **侧栏让位租约化**：`sidebar.acquireYield` / `releaseYield` / `releaseYields`，按 reason + 矩形引用计数，`layoutHost` 不再早退。
- **视图顺序单一入口**：`view-host.js` 的 `LAYER_ORDER = ['page','sidebarShell','sidebarSite','overlay']` 整体重放，`sidebar` / `view-host` / `overlay-host` 不再各自 `addChildView` 抢层级。
- **清理历史包袱**：删除死文件 `src/renderer/style.css`（1727 行、无任何 HTML 引用）；`.cred-pop` 两份逐字重复的样式收敛到 `styles/agent.css`；壳与浮层两份 HTML 的 CSS 加载顺序统一为 `layers → base → chrome → stage → panels → agent → misc`。
- **浮层进程崩溃兜底**：`render-process-gone` 现在通知壳关闭面板并释放全部 `overlay:` 租约，不再出现「浮层崩了壳还在等回包、侧栏租约不还」。
- **新增两个自检脚本**：`scripts/check-layers.mjs`（四条规则，`exit 0` 才算过）、`scripts/entry-sweep.mjs`（70 条入口矩阵，`--static` 静态自检 + 隔离实例实跑）。

### 文档

- `reports/ux-spec.md` 新增 **F 节「层级与浮层」**，0.5.49 起为强制规范：两套坐标系与硬约束 C0、七层定义与 `--z-*` 变量表、六问定层与 L2→L3 升级判据、跨层规则 R1–R10 与量化判据 D-1/D-2、Esc 与同层排序、`FXK_VIEWS=webview` 退化表、新增浮层检查清单 14 条、例外与折中项登记表（F.10）、落地现状与机器校验（F.11）。
- 新增 `reports/ui-layers-audit-2026-11-20.md`（全量层级清单 O01–O32、时序定位、契约细则、缺陷 A01–A20）、`reports/ui-fix-2026-11-20.md`（修复总表与实测）、`reports/ui-verify-2026-11-20.md`（两轮验收）、`reports/ui-review-2026-11-20.md`（复审）、`reports/ui-entries-2026-11-20.md`（70 条入口矩阵）、`reports/fxk-helper-native-plan.md`（纷享助手内置化设计）、`reports/release-0.5.49.md`（本版发布说明）。

### 已知问题

- **R-01｜`#credPop` 仍绕过统一入口（本轮不修，下轮必修）**：`src/renderer/panels/credential.js:32`、`:44`、`:76` 仍自己 `classList.add('show')`，没走 `panel-host`。**为什么本轮不修**：它不产生全窗死区（`position:fixed` 居中 360px 卡片、无遮罩、60s 自隐），不阻塞发布；改它要同时动「保存密码提示」与「保存结果 toast」两种形态，属行为改动，不在本版范围内。**风险**：它在镜像根名单里（`overlay-bridge.js:252`），镜像走 40ms 观察器，代码路径上仍有 ≤40ms 的壳内自绘窗口（与已修的 E07 同型，尚未实测）。**下轮修法**：① 改为 `showPanel(pop, {...}) / hidePanel(pop)`；② 把 `scripts/check-layers.mjs:119` 规则 3 的识别方式从「变量名含 `mask`」改成「面板根 id 白名单 + 绑定」，否则同类写法继续漏网。
- **R-02｜文档层归属矛盾（本轮已消除）**：`ux-spec.md` 旧 F.2 把 `.cred-pop` 写在 L2，而代码（`styles/agent.css:199` = `calc(--z-panel + 3)`）与 F.9 例外表都是 L3。本版已按代码统一为 L3，并在 F.2 注明「成员归属以 `layers.css` 为准」。
- 其它已登记但本轮不动的技术债（L5 两套 toast、`overlaysOpen()` 硬编码、拖影未实测）见 `reports/ux-spec.md` F.10 的「是否允许 / 到期条件」列。

## 0.5.48（2026-11-20）

### 重构
- **每个侧边栏站点各有一个独立页面**（鱼仔 m01838「点击其他侧边图标时，不应该（影响）其他侧边已经打开图标网页的运行状态」）。原来所有站点共用同一个 `WebContentsView`，点 B 图标会把 A 的页面导航走、状态直接丢失。现在 `host.sites` 是 `Map<站点id, {view, wc}>`：点图标只切换「哪个视图可见」，切走的站点继续在后台跑，回到抖音还是原来那个视频。涉及 `src/main/sidebar.js` 的 `ensureSite(host, id)` / `layoutHost` 里 `for (const [sid, rec] of host.sites)` / `raise(win)` 只把当前站点视图提到壳上层。

### 新增
- **图标右下角运行状态点**（鱼仔 m01838「图标右下角增加运行中/休眠的小圆点」）：主进程 `const running = new Set()` 随状态下发，壳里 `.rbtn .run` —— 运行中是实心主题色，正在播放时变绿呼吸，没打开（或已关闭）是空心点，图标本身淡化到 50%。
- **右键「关闭网页」**（鱼仔 m01838「只有右键退出后，该页面才彻底关闭且不显示状态小圆点」）：销毁该站点的 `WebContents`，后台不再加载，圆点消失；再点图标等于重新打开。原「休眠 / 唤醒」两项合并进这一项（`closeSite()` 替代 `hibernateSite()`，`wakeSite()` 保留为 `activate()` 的别名）。

### 修复
- **纷享实施助手悬浮解锁按钮**（`src/main/inject/builtin/fxk-helper.user.js`）：按钮内容改用 `display:flex; align-items:center; justify-content:center`，表情居中不再偏上（原来 `line-height:32px` 配 `36px` 高 + 2px 边框）；新增 `clampInside()` 把按钮钳在可视区内（拖到边缘就停住、窗口缩放后把旧坐标拉回来），不会再拖出屏幕找不回来（鱼仔 m01838「解锁只读按钮锁定到页面内，表情位置居中」）。

### 变更
- 侧栏收起时的暂停策略只作用于「整体收起」：`layoutHost` 里 `const pauseAll = !open`，展开态切换站点不再暂停别的站点；「后台续播」开着时收起也不暂停任何站点。

## 0.5.47（2026-11-20）

### 调整
- **添加网站改成独立小弹层**（鱼仔 m01715「新增按钮一个小弹层即可，跟随网页弹层大小太丑了UI」）。原来表单铺满整个面板（最宽 1450），现在是一张 300px 宽的卡片，浮在图标条左侧（`right: calc(var(--rail-w) + 12px)`，`top: 12px`），带圆角与投影；面板收起时也能弹（壳在弹层打开时向左临时扩 360px 画卡片，关掉就缩回去）。点卡片外面（透明遮罩 `#scrim`）即关闭。
- **设置面板删除**（鱼仔 m01715「设置删了吧」）：`renderManage` 整段移除，图标条底部的 ⚙ 也一并去掉。站点管理全部收进**图标右键菜单**：刷新 / 后台续播 / 休眠·唤醒 / 重命名… / 从侧边栏移除。
- **收起不再静音**（鱼仔 m01715「收起不需要静音」）：删掉 `setAudioMuted` 相关三处调用。收起时的播放行为只由「后台续播」决定——关着就摁停播放，开着就继续播。
- **后台续播（原「收起后继续静默播放」）并入右键菜单**，作为可勾选项，副标题「收起侧栏时不打断播放」，勾选状态实时反映在菜单里。名字取「后台续播」。
- **图标长按拖拽排序**（鱼仔 m01715「图标长按上下拖拽排序即可」）：按住站点图标 400ms 进入排序态，上下拖动换位，松手写入顺序并落盘。整个动作不会误触发点击/展开。

### 修复
- 弹层、右键菜单与站点视图的层级关系彻底理顺：弹层是壳里的 DOM，原生视图会压在上面，所以弹层打开时站点视图让位（`sb.sheet(true)`），关闭即恢复。

## 0.5.46（2026-11-20）

### 新增
- **站点图标右键改成系统原生菜单**（鱼仔 m01514「弹层关闭时，右键侧边图标也需要弹出功能弹层」、m01480「弹层位置没跟随图标、一弹就白屏」）。原来的菜单画在壳的 DOM 里，会被原生站点视图整块盖住，所以一弹就白屏；定位又用 `right: calc(var(--rail-w) + 10px)` 相对面板算了一次 rail 宽，横向偏 46px。现在改用 `Menu.popup()`：位置按图标坐标换算成窗口坐标精确跟随、面板收起时也能弹、不再触碰站点视图所以不会白屏。
- **休眠（后台不再加载）**：右键菜单新增「休眠（后台不再加载）」/「唤醒（重新加载）」。休眠会把站点页面卸载成 `about:blank`，抖音这类收起后仍在拉流/长轮询的页面彻底停下；图标变淡（置灰 + 降透明度），再点图标或右键唤醒即恢复原地址。
- **收起后继续静默播放**：管理面板新增开关。打开后收起侧栏不摁停播放（仅静音），图标右下角亮一个播放小圆点实时反映在播状态。
- 面板上下边框：站点视图上下各内缩 2px（0.5.45 的 1px 在 Retina 合成下会被吃掉），把壳里画的 1px 框线露出来，三条边框线视觉一致。

### 修复
- 管理面板里的站点 logo 被渲染成 200×200 巨图盖住整行文字（`.srow .ico img` 缺尺寸约束）。
- 管理面板底部操作行不再 `margin-top: auto` 贴底。

## 0.5.45（2026-11-20）

### 修复
- 侧栏面板上下两条框线在真机上几乎看不见（鱼仔 m01434「面边只有左边框」）。原因不是没画，而是用了 `--line`：深色主题下 `hsl(217 26% 27%)` 贴在深色抖音页旁边、浅色主题下 `color-mix(accent 16%, #e0e5ee)` 贴在浅色顶栏旁边，对比度都不足。
- 新增 `--panel-edge`（浅色 `accent 40% + #c7d1e0`／深色 `accent 36% + hsl(h 24% 46%)`），面板上、下、左三条边改用它，三条边亮度一致。

## 0.5.44（2026-11-20）

### 调整
- 侧栏面板最大宽度定在 **1450**（0.5.43 的 1600 太宽，窗口 1696 时几乎把网页挤没）。窗口更窄时仍按「窗口宽 − 图标条 − 60px」自动收缩。

## 0.5.43（2026-11-20）

### 修复
- **收起 / 展开侧栏不再重载页面**：原来点站点图标会走 `activate()`，里面判断「当前 URL ≠ 配置 URL 就 loadURL」。抖音这类页面实际地址常带参数（`?recommend=1`），于是每次展开都被拽回配置首页，滚动位置、播放进度、填到一半的表单全丢。现在只有**切换站点**时才加载，同一站点再展开只让它可见。
- **切到别的 App 时侧栏不再自动收起**：之前靠「壳失焦」判断点击落在浮层之外，但切到别的应用同样会让壳失焦，导致刚打开就被收起来。现在先判断主窗口本身是否还是活动窗口，窗口失焦（点别的 App / 别的窗口）不算「点了浮层之外」；只有焦点交给同一窗口里的网页或顶栏才收。
- **面板上、下没有框线**：面板原本只有左边一条线。现在上、下、左各 1px（右侧紧贴图标条不留线）；站点页是原生视图会盖住面板，所以主进程里把它的上下各内缩 1px，把线露出来。

### 调整
- 面板最大宽度 1280 → **1450**，右侧给网页留的缝从 100px 收到 **60px**（鱼仔「再宽一点」后定 1450 封顶）。
- 面板默认宽度 360 → **560**；存档里如果还是历史默认值（300/320/360/400/460/520/640/720），启动时自动升到 560，手动拖过的宽度不动。

## 0.5.42（2026-11-20）

### 修复
- **侧栏面板去掉顶部标题栏**：原来面板顶部有一条显示站点名 + 刷新/更多/收起 38px 的标题条，占地方也挡内容。收起 ✕ 与刷新 ⟳ 挪到右侧图标条顶部（展开时才出现），顶部动作组只有这两个；原来「⋯ 更多」的菜单改成**站点图标上右键**弹出（展开 / 在标签页打开 / 后退 / 管理侧边栏 / 从侧边栏移除）。
- **刷新按钮一直转圈**：之前用 `webContents.isLoading()` 驱动转圈动画，抖音这类页面有常驻请求，isLoading() 长期是 true，转圈停不下来。现在改成点刷新后只转 2.6 秒。
- **「添加网站」「管理侧边栏」点了看不到东西**：表单和更多菜单是侧栏壳里的 DOM，而站点页是原生视图、永远盖在壳之上，所以这两个浮层打开时站点页必须临时让位——之前没让位，点 ＋/⚙ 看起来完全没反应。
- **面板收起时点 ＋/⚙ 无反应**：现在会先把面板拉起来再显示表单。
- **管理面板内容错乱**：站点图标被渲染成 200×200 巨图，把名称和域名整行盖住（只约束了图标条的 `.rbtn .ico img`，漏了列表的 `.srow .ico img`）。表单与列表内容同时限宽 520px，面板拖到 1280 宽也不会铺满整屏；「＋ 添加网站 / 完成」不再被 `margin-top: auto` 推到面板最底部。
- **网页右侧那条空隙**：`.viewport` 原来留着 `margin: 0 8px 8px 0` 的卡片留白（圆角 + 投影），网页看起来没铺满窗口。现在网页紧贴图标条、紧贴窗口底边；上、下、左各保留 1px 细线维持边界感，右侧不留线。

## 0.5.41（2026-11-20）

### 调整
- 侧栏最大宽度 640 → **1280**（翻倍），默认仍是 360，最小 300。
- 宽度上限同时受窗口约束：不会超过「窗口宽 − 图标条 − 100px」，窗口缩小时自动收缩，永远给网页留出可见区域。

## 0.5.40（2026-11-20）

### 修复
- **拖拽调宽真正生效**：手柄原本放在面板标题栏 `#head` 里面，绝对定位的定位祖先变成了标题栏，所以手柄只有 37px 高——面板正文左侧那一大片根本抓不到，表现为「怎么拖都不动」。现在手柄是 `#panel` 的直属子元素，整条面板左边都能拖。
- **网页右侧多出的空隙**：`stage.css` 里网页区给侧栏留的空白写死 46px，而侧栏壳实际只有 42px，差出来的 4px 就是那条缝。现在三边（主进程 / 主窗口 / 侧栏壳）共用 `src/shared/sidebar-const.js`，网页紧贴图标条。

### 调整
- 图标条 42 → 36px，图标 32 → 30px（配 18px 真图标），整体更窄。

## 0.5.39（2026-11-20）

### 修复
- **侧栏拖拽调宽拖不动**：拖拽期间壳视图会临时铺满到窗口最左侧，鼠标往左移不再跑出视图（之前只能在面板里那 6px 宽度内拖动，一移出去 mousemove 就断）；面板宽度改用 `--panel-w` 固定值，壳视图扩宽时面板不会被拉变形；松手才把宽度写进 sidebar.json。

## 0.5.38（2026-11-20）

### 调整
- **右侧栏更紧凑**：图标条 46 → 42px，按钮 34 → 32px，展开面板默认宽度 400 → 360px，可调范围 300–640px（双击仍然回到默认宽度）。收起状态下网页区更宽。
- **图标条改用网站真实 favicon**：不再用 emoji，站点页面加载时把自己上报的图标地址记进 sidebar.json，下次启动直接显示；还没打开过的站点先按 `站点根/favicon.ico` 取，取不到再退回首字母色块。

## 0.5.37（2026-11-20）

### 新功能
- **右侧共享侧栏（Edge 早期版风格）**：窗口右边缘常驻一条 46px 图标条，点图标在原地展开一块浮层面板，里面直接跑那个网站。面板浮在网页之上、不挤压页面宽度，拖左边缘可在 320–720px 之间调宽（双击回 400px，拖到 320 以下自动收起），宽度和展开状态全局记一份。
- **侧栏的登录态所有容器共用**：侧栏网站在固定分区 `persist:fxk-shared` 里跑，不跟着容器走——在 A 容器登录抖音，切到 B 容器打开侧栏还是登录状态。这是本项目里唯一一处「故意不按容器隔离」的 session，容器页面本身仍然各自独立。
- **侧栏网站可自己加**：图标条底部 ＋ 自定义名称与网址，⚙ 里能排序、重命名、移除；默认预置抖音 / 小红书 / B站 / 微信读书。⋯菜单可以把当前侧栏页「在标签页打开」（走当前容器的登录态，方便要大屏）。
- **内置「纷享销客实施助手」用户脚本（v1.13.0）**：随客户端分发，开箱即用，四个功能——字段解锁、数据 ID 悬停复制、列表表头常显字段 API 名、详情页标题旁显示对象 API 名。设置 → 高级 → 用户脚本里能看到「内置」标记，可以停用，不能卸载。

### 说明
- 原脚本的「对象字段清单导出 / 一键复制」（功能五、XLSX 打包、四个悬浮按钮、相关菜单）已按需求整段删除。

## 0.5.13（2026-11-16）

### 新功能
- **容器可以拖成一个独立窗口**：按住容器胶囊往下拖出容器栏（或右键容器选「在新窗口打开」），这个容器就搬到自己的窗口里，主窗口不再显示它，像 Chrome 拖标签页。独立窗口里有完整的侧栏、地址栏、页签，可以单独最大化 / 最小化 / 移到另一块屏。
- **独立窗口顶部有「收回主窗口」**：点一下（或直接关掉那个窗口）容器就回到主窗口原来的位置，登录态、页签、分组都在。
- **拖出前会拦一道**：容器里有「敲过字但没提交」的页签时先弹确认——独立窗口是重新加载页面的，没保存的表单会丢，别在拖出去的瞬间丢订单。

### 改进
- **智能保活加内存上限（默认 3 GB）**：以前智能保活只按「最多几个视图」算，视图不多但页面吃内存时还是会涨。现在整个客户端超过上限就不再「多留几个」，继续按最久未用回收；当前页签、分屏、固定页签、敲过字的页签仍然优先保。设置 → 性能与内存里可改（1–32 GB）。
- **省内存模式改成「先钉住最近点击的页签」**：以前是超过上限就按时长随机丢，正在用的页签也可能被杀掉重载。现在最近点开 / 切到过的 8 个页签先钉住不回收（可调 2–30），超出的才按最久未用回收。
- **设置面板新增两项**：「省内存：保留最近点击的页签」「智能保活内存上限（GB）」，改完立刻生效。
- **主窗口看得见「已拖出」的容器**：容器搬进独立窗口后，主窗口容器栏末尾出现「⇱ 已拖出 N」——点开可以单独收回或一次性全部收回；容器全被拖走时，空态文案改成「N 个容器在独立窗口里」，不再误报「还没有容器」。

### 修复
- **独立窗口里切页签不再改主窗口的当前容器**：点容器栏 / 切页签只在独立窗口内生效。
- **视图回收不再误删另一个窗口的映射**：容器搬进独立窗口时两边会交叉回收，旧窗口的回收不会再清掉新窗口刚注册的 webContents。
- **双击容器栏空白处最大化的是自己那个窗口**（以前总是最大化主窗口）。

## 0.5.12（2026-11-12）

### 改进
- **账号与证书合成一个入口**：容器右键原来「开发者证书…」「登录账号…」两项各自弹窗，现在合成一项「账号与证书…」，一个弹窗里上块填证书、下块填企业账号 / 账号 / 密码，左边「清除证书」「清除登录账号」，右边取消 / 保存。
- **分组条右侧的「+ / ✎」不再跟着名字跑**：两个按钮包进固定宽度的按钮组贴在最右端，重命名时输入框只占自己的宽度，按钮不会缩到中间，铅笔也不会漂到气泡外面。

### 修复
- **滚动条一次性统一到全局**：全应用只留 base.css 一处 `scrollbar-width: thin` + 半透明滑块（跟随主题：浅色用深字 24%、深色用浅字 24%），删掉之前散落在页签列表、凭据表、设置面板、命令面板、下载列表等处的 7 处重复定义；设置面板右栏不再出现 macOS 默认的白色粗滚动条。

## 0.5.11（2026-11-12）

### 改进
- **已保存的密码：一张卡按「标签 → 网址 → 企业账号 → 账号 → 密码 → 证书」排**：容器组多一行「证书」，四行值的左缘对齐；「复制」挪到右上与「删除」并排，按钮尺寸统一；网站条目的标签（主域名）可以直接点改成自己认得的名字，留空就回落成网址名。
- **点一下就地改，不再弹放大的编辑框**：账号、密码、企业账号、证书、网址，点下去就在原位置变成同样字号同样内边距的输入框，回车保存、Esc 取消，默认全选；不再出现挡住卡片的大输入框。
- **弹窗改成就地改的还有两处**：容器右键「修改名称」和分组「重命名分组」，直接在容器卡 / 分组条上改名，不再弹对话框；分组那个输入框改成深色半透明、宽度跟着名字走，不再是一块白标签。
- **容器登录账号显示的是真正的企业账号**：以前显示的是「登录后进入的企业（账套）」，现在显示登录页「企业账号」那一栏填的内容（如 acepet）；留空即按手机号登录。
- **登录账号弹窗里密码直接明文显示**：编辑容器登录账号时，密码栏显示已保存的真实密码（之前是密文占位），不再出现一排 ****。
- **去掉重复说明**：凭据面板顶部与两个分组下面的说明文字、「网站登录 · 更新日期」那行都去掉了，只留数据本身。

### 修复
- **下拉框与滚动条视觉统一**：面板右侧不再出现 macOS 默认的白色滚动条，统一成细的浅色滚动条。

## 0.5.10（2026-11-12）

### 改进
- **未打开的容器加浅色描边**：每个容器卡按自己的主题色描一圈淡边（底色 9% + 描边 22%，悬停 34%），未选中也一眼能认出是哪个账号；选中态描边更重（42%）并保留左侧色条。
- **已保存的密码：一张卡一个身份，每个值都能就地改**：容器组标签显示容器名，其他网址的标签显示网址名（主域名；guangdianyun.com.cn 这类二级后缀保留三段）。标题行下面是网址、账号、密码，容器组在网址下面多一行「企业账号（账套）」，按「企业账号 / 账号 / 密码」排列。每个值点一下就地变输入框，回车保存、Esc 取消，密码右边留一个「复制」按钮。底部只留「企业登录 / 网站登录 · 更新日期」，不再重复堆账套信息。
- **设置面板固定尺寸**：宽度恒为 1120（原来的「宽」档），高度固定 780（窗口矮时按 88vh 收），切换左侧分类时面板不再跟着内容变高变矮，按钮不会跳；顶栏「窄 / 中 / 宽」和右下角拖拽一起去掉。

### 修复
- **左侧列表页上方那条粗线**：侧栏顶部 3px 容器色带和容器栏下方横线贴在一起像双线，已删除；容器色只留侧栏底色、激活页签色条与顶栏渐变。
- **设置左栏「关于」显示成两行**：分组标题和项名同名，去掉多余的分组标题。

## 0.5.9（2026-11-12）

### 改进
- **每个容器都有自己的主题色（浅色底、不带描边）**：未选中的容器卡不再是统一灰底，改成各自主题色 9% 的淡色底，也不套描边，选中时才有色底 + 色条。老数据里没设过颜色的容器，启动时自动补一个没被占用的颜色并存盘——之前是按 id 哈希算色，6 个容器里会撞出两个同色，看不出区别。
- **已保存的密码：账号改成就地编辑**：账号单独一行，点一下直接变输入框，回车保存、Esc 取消，不再弹编辑面板；密码那行的「修改」同样就地输入。
- **容器登录账号按网址判断**：以前是「这条记录有没有挂在容器上」，现在看域名是不是 fxiaoke，所以 www.fxiaoke.com 归到「容器登录账号」，ERP（wp.cloud2.guangdianyun.com.cn:25807）这类归到「其他网址的账号密码」；老条目只存了容器 id 也能显示出容器名标签。
- **激活容器左侧色条不再压住头像**：色条缩到 3×15，容器卡左侧留出内边距，头像从色条右边开始。

### 修复
- **网页区域外面多套了一层描边**：去掉网页外框那圈 2px 容器色描边，只留卡片阴影，不再和地址栏底线叠在一起。

## 0.5.8（2026-11-12）

### 改进
- **容器主题色浓度退回上一档**：染色位置全部保留（顶栏渐变、顶栏底栏色线、地址栏色线与输入框描边、网页外框、侧栏色带与淡底、激活页签），只把混色比例压回 0.5.6 水平——顶栏 30%→12%、顶栏底线 88%→20%、激活胶囊 26%/62%→15%/42%、侧栏 5%→3%、激活页签 13%→8%、地址栏 9%/45%→4%/18%、地址栏输入框 24%→14%、网页外框 34%→16%。不再是整片粉红和三条粗分割线。

### 修复
- **分组「快捷网址」弹层点网页收不起来**：网页是独立渲染进程，在里面点一下只有网页自己收到事件，壳层的「点外面关闭」监听根本触发不了。现在弹层打开时在网页区盖一层透明壳接住这一下，顺带把弹层收起（点侧栏、顶栏、地址栏照旧直接生效）。

## 0.5.7（2026-11-12）

### 改进
- **容器主题色一眼能分清**：颜色不再只落在「选中胶囊 + 一条 3px 色带」上，现在整条顶部容器栏的底色、顶栏底部 3px 色线、地址栏底部色线、地址栏输入框描边、网页区外框描边、左侧栏色带与极淡底色、激活页签底色与色条，全都跟着当前容器的主题色走。换容器时整屏配色一起变，浅色与深色两套主题都做了混色适配。
- **激活容器胶囊加强**：色底 15%→26%、描边 42%→62%、左侧色条加粗，头像外圈再套一圈容器色，容器名加粗。

### 修复
- **设置里重复的「分组」入口**：「浏览与分组」一页里已经能配分组，左栏却还单列一个「分组」分类。现在合并成同一页：搜索引擎 → 「分组规则（自动分组 / 手动分组）」小标题 → 分组方式 → 规则列表 → 新建分组 → 重新按规则归组；分组头「+」的「去设置里配分组」也直接定位到这一页。

## 0.5.6（2026-11-12）

### 新增
- **容器主题颜色**：右键容器 →「主题颜色」，8 色可选（蓝/紫/粉/橙/青/红/青绿/亮紫，绿色留给 Agent 接管态），另有「主题颜色：跟随默认」恢复自动取色。选中容器的容器卡底色、左侧竖条、标签页色条、侧栏顶部色带一起跟随，深浅两套主题都做了混色适配；颜色存进 `containers.json`，重启不丢。新建容器时自动挑一个还没被占用的颜色，避免两个账号撞色。
- **已保存的密码分两组**：上半「容器登录账号」（每个容器一个身份，多一个「账套（企业）」字段，卡片上标出容器名），下半「其他网址的账号密码」。两组都能展开改站点/账号/密码并保存；容器的账号密码改完，该容器下次打开登录页就用新的。
- **打包前自动备份**（`scripts/backup-state.sh`）：`bash build.sh` 之前先把 `credentials.json` + `device.key` + `containers.json` + 设置/收藏/历史/工作区/脚本/元素记忆 + `userscripts/` + 自签证书（`.signing/`）备份到 `~/DeepSeek/Fx Browser/backups/<时间戳>/`，默认保留最近 5 份，并写 `MANIFEST.txt`（时间、来源、凭据条数、容器数、sha256）。复制用 `ditto --clone`（APFS 写时复制），实测保留 5 份几乎不额外占盘。备份失败会中止打包。

### 修复
- **关页签不再跳到末尾**：以前关掉一个页签会跳到「列表里挨着的那个」，分组后经常跳到完全不相干的位置；现在按屏幕上的可见顺序选后继（关最后一个可见页签时回到它左边那个）。

## 0.5.5（2026-11-12）

### 新增
- **下载面板按 Edge 重做**（⌘J）：标题栏「下载」+ 打开文件夹 / 搜索 / 更多，每行是「类型图标 + 文件名 + 状态行（下载中 xx% / 打开文件 / 已删除）」，悬停出行尾操作（打开 / 在文件夹中显示 / 重新下载 / 删除记录）；新增下载后浮层自动弹出。

## 0.4.3（2026-11-11）

> 从这一版起应用更名 **Fx Browser**（原 FXK MultiContainer），bundle id `com.fxbrowser.app`，产物为 `Fx Browser-0.4.3.dmg`。

### 新增（2026-11-11 发布）
- **应用更名 Fx Browser**：`APP_NAME`、窗口标题、关于面板、设置页显示名、`<Application>` 标签统一改名；`package.json` 改为 `fx-browser` / productName `Fx Browser`。
- **旧数据自动沿用**：启动时若新目录无 `containers.json`、而旧目录 `~/Library/Application Support/FXK MultiContainer` 存在，则继续使用旧目录（避免 4–5 GB 容器数据被"新名字"弄丢）；新旧目录都有数据时用新目录。
- **新图标**：白底圆角 + 三层窗口卡片（`assets/icon-1024.png` → `assets/icon.icns`，`CFBundleIconFile=AppIcon`）。
- **打包脚本 `build.sh`**：生成 `dist/Fx Browser.app`（arm64、`LSApplicationCategoryType=browsers`、http/https URL 处理、public.html 文档类型）；`pnpm run dmg` 产出可分发 dmg（含 Applications 软链）。
- **分层签名 `.tools/sign.sh`**：dylib/so → Helper app（带 JIT entitlements）→ framework → 主 app，由内向外逐层签。整体 `--deep` 一把梭会抹掉 Helper 的 `com.apple.security.cs.allow-jit`，渲染进程起不来。
- **`FXB_USER_DATA` 环境变量**：显式指定 userData 目录，便于隔离冒烟测试（HOME 重定向会让 Chromium 静默退出）。
- **文档**：`docs/Fx-Browser-安装指南.md/.pdf`（含"终端命令修复"章节）、`docs/Fx-Browser-使用手册.md/.pdf`。

### 新增（2026-11-07）
- **点击账号/密码框弹出「已保存的账号」**（Edge 风格）：只在当前容器 + 同站点的已存凭据里选，首字母头像 + 用户名/企业·账号，底部「管理已保存的密码…」直达凭据面板；Esc/滚动/窗口缩放即收起，填完 1.8 秒内不重复弹。填充只填不提交。
- 设置 →「账号与登录」新增开关「点击输入框显示已保存账号」（`settings.loginSuggest`，默认开）。

### 修复
- **非纷享站点被乱填密码**：原 `maybeAutoLogin` 对任何站点都会走通用填充（`genericAutofill` 开关根本不存在 → 永不跳过），且 `pickForAutoLogin({strict:false})` 会借用**别的容器**记的同 host 密码。现在：
  - 自动填充只对 `fxiaoke.com` 生效（`maybeAutoLogin` 与 `fxk:login:need` 双重早退，非纷享返回 `not-fxk`）；
  - 纷享自动登录固定 `strict:true`，只认本容器的凭据（一个容器一个账号身份，绝不跨容器借密码）；
  - 登录页判定只有 `loginish` 正则命中才动。
- **截图会把建议下拉关掉**：`/debug/html-shot` 截 webview 时会把它宽 1px 触发 `resize`；改为「视口真变化（>4px）才收起」。
- **`.tools/install.sh` / `.tools/launch.sh` 装完应用起不来**：从 DSH/Electron 宿主跑脚本时环境里带着 `ELECTRON_RUN_AS_NODE=1` 与 `__CFBundleIdentifier=com.deepseek.dsh`，`open -n` 会原样传给新进程 → 应用以 Node 模式启动、静默退出 0（无窗口、无日志、无 crash、gateway 不响应，极易误判成签名问题）。两个脚本启动前改为 `env -u ELECTRON_RUN_AS_NODE -u __CFBundleIdentifier open -n …` / `unset`。

### 新增（2026-11-08）
- **Agent 操作浮层（HUD）**：页面被接管时整页淡蓝光幕（进入亮起→收拢边缘、呼吸显隐、退出渐隐）+ 跟随光标的小光晕（150px）+ 四角描边；操作卡片主行 = 序号 + 动作 + **中文字段名** + 当前值，下方列出接下来最多 5 步（首步高亮、后续逐级渐隐）。字段名与值从 `.f-g-item` 反查，**绝不显示 CSS 选择器**；调用方可用 `/act` 的 `hud:{title,value,next[]}` 指定人话文案。
- **容器休眠**：右键「关闭容器（保留页签与账号）」→ 容器从容器栏消失、不建 webview，页签/账号/证书全部保留；容器栏末尾「🗂 已隐藏 N」点开可一键唤醒。重启应用后休眠态持久。
- **主窗口位置与大小记忆**：按「屏幕 + 跨屏几何」还原，换坞站/屏序变化时用 `displayId` → 屏幕矩形指纹 → 交集最大屏三级兜底。

### 修复（2026-11-08）
- **zoom≠1 的容器所有 CDP 点击点空**：`driver.js` 的 `pressAt()` 把 rect 中心又乘了一次 `getZoomFactor()`，而 CDP `Input.dispatchMouseEvent` 收的就是 CSS 像素（实测 zoom=1.8 时 x=300 仍收到 `clientX=300`）。表现为点「新建」不打开表单、下拉不展开、候选点不中，但返回里 `selfHit` 仍是 true。
- **最大化/全屏时记错窗口位置**：`window-state.js` 用 `getNormalBounds()` 记几何，macOS 多屏 + zoom 下会返回另一块屏的角落矩形；改用 `getBounds()`，最大化只额外记 `normalBounds` 作诊断。
- **有内容的表单关不掉**：点「取消」会弹「是否保存为草稿」，不点「不保存」永远不关，叠加出多层全屏表单；`fxk closeform` 改为循环探针关到 0。

### 内部
- `credentials.js` 新增 `normHost`/`sameHost`/`candidatesFor`/`rawById`；`login-manager.js` 新增 `suggest({url,containerId})` 与 `fillSuggestion({tabId,entryId})`（三重校验：本容器 / 同站点 / 有密码）；新增 `src/main/inject/fill-cred.js`（主世界 ES5，只填不提交）。

## v0.4.2 · 2026-11-06

### 新增
- **标签页全局搜索**（⇧⌘A）：跨所有容器与分组搜标签页，↑↓ 直达。
- **工作区**：把「容器 + 分组 + 标签页」存成快照，一键整套切换；恢复时复用原分区，登录态不丢。
- **分屏对比**（⇧⌘E）：左右并排、分隔条可拖，支持跨容器。
- **标签页睡眠**：闲置 5 分钟冻结、图标变淡带月牙、底部显示「已休眠 N 个 · 省 X MB」、一键全休眠/唤醒。
- **内置起始页**：时钟问候 + 搜索 + 快捷入口网格（可增删改、抓 favicon）+ 背景（预设渐变/纯色/自定义图片或 GIF/视频、模糊与暗化、明暗自适应配色）。
- **收藏夹 / 历史记录 / 下载面板**（⌘D / ⇧⌘O / ⌘Y / ⌘J），收藏与历史按容器隔离。
- **省内存模式**（⋯ 菜单）：非当前容器不建渲染进程，5 视图 1.3 GB → 1 视图 0.8 GB。
- **GitHub 界面汉化**：571 条词表，页面内开关，只换文本不动代码。
- **通行证（WebAuthn）兜底**：检测登录挂起 → 提示「用 Safari 打开 / 改用密码登录」。
- **标签页状态点**：加载中 / 已加载 / 空闲 / 已休眠 四态。
- **拖拽排序改造**（Edge 手感）：克隆浮层跟随、虚线占位条让位、竖向只跟 Y / 横向只跟 X。
- 本地加密（`device.key` + AES-256-GCM）替代系统钥匙串；Chromium 密码库改 `password-store=basic`。
- 默认浏览器支持（`LSHandlerRank=Default` + `CFBundleDocumentTypes` + 类别 browsers）。

### 优化
- 同时存活视图上限 10 → 6；新增 `GET /debug/mem` 按进程看内存与 URL；⋯ 菜单常驻显示内存占用。
- 标签页图标拿到即常亮，不再淡化；「窗口冻结」概念收敛为标签页休眠。
- 侧栏可收起为 58px 图标条；分组头改为左侧 3/5 实色填充。

### 修复
- **新开标签页 / 从链接打开后整页白屏**（DOM 有内容、画面全白，切一下才好）：`nudge()` 调 `webContents.invalidate()`（0/80/320ms×3）配合 CSS 抖动。
- 工作区恢复后每容器多出 1 个占位标签页（`closeAllTabsOf` 的 `keepPlaceholder`）。
- 「全部休眠」永远休眠 0 个（原来 keep 了所有容器的 activeTab）。
- 地址栏对内置起始页显示一长串 `file://` 路径。
- 标签搜索面板列表撑破卡片；睡眠 pill 文案被截断。
- 弹窗打开时网页仍高亮盖住壳 UI（已随 `<webview>` 架构解决）。

### 部署注意
- 安装到 /Applications **必须用 `ditto`**（`.tools/install.sh`），不能用 `codesign --deep` 重签——会抹掉 Electron Helper 的 entitlements 导致渲染进程起不来。

## v0.4.1 · 2026-10-30

### 新增
- **手册排版引擎升级**：`POST /containers/:id/manual` 新增 `blocks` 参数，支持封面、目录、一/二/三级标题、段落、列表、表格、提示框（注意/说明）、图片（含图注、可指定宽度）、分页符；原 `steps` 用法保持不变，两者可同时使用。
- **标注引擎增强**：箭头支持虚线（`dash`）、双向（`double`）、箭头大小（`headSize`）、标签位置（`labelAt: auto|start|mid|end` + `labelDx/labelDy`）；矩形支持虚线；大图（宽 > 2000px）自动按 2 倍缩放线宽与字号，标注不再显得过细。

## v0.4.0 · 2026-10-30

### 新增
- **版本标识**：设置面板底部显示 `FXK MultiContainer v0.4.0 · Electron · Chromium`；菜单「帮助 → 关于」展示版本；`GET /health` 返回 `version`；打包脚本从 `package.json` 自动读取版本写入 Info.plist。
- **窗口几何记忆**：记住窗口位置 / 大小 / 所在显示器 / 最大化 / 全屏，重启回到原位；「视图 → 窗口在所有桌面显示」可选。
- **侧栏宽度可拖**：左侧标签栏 190–640px 自由拖动，双击复位 244px，宽度持久化。
- **下载面板**：统一下载目录、列表查看、在访达中显示、清空记录。

### 优化
- **内存治理**：每个容器只常驻「当前选中页签」的 webview，其余按需创建，全局上限 10 个按 LRU 回收；Agent 操作前自动 `ensureTabReady`，不再一次性拉起几十个渲染进程。
- **闲置冻结**：默认 30 分钟（原 5 分钟）无人查看才冻结；唤醒时重试 lifecycle resume 并强制重绘，修复「点得动但画面不动」。
- **固定页签**高度收敛到 24px，固定区更紧凑。

### 修复
- 标签页文案统一：新网页 / 新建网页 / 同时保留的网页数 全部改为「标签页」。
- **移出分组被吞**：未分组为空时也保留未分组区作为拖动落点边界，拖出分组不再被最下层分组收走。
- **新建分组位置**：新分组插到所有分组之下、Agent Auto 之上。
- **重新按网址分组**：优先级固定为 CRM(1) → Backstages(2) → 其他分组依次 → Agent Auto 末位，并清空人工归属。
- **设置联动**：关闭「按网址自动分组」时，「强制归组」「分组自动排序」一并关闭（值 + 视觉），修复关闭后仍自动排序、手工拖动无效。
- **分组拖动排序**：原型壳补齐 `reorderGroups` 真实实现，拖动分组头即时生效、刷新不回弹。

## v0.3.0 及更早
- 多容器 cookie 隔离（`persist:fxk-<id>` 分区）、网页标签、分组 / 固定、客户端证书、Agent 网关（HTTP / WS / MCP）、元素记忆与操作剧本。
