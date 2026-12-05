# Fx Browser 安装指南

> 适用版本：**Fx Browser 0.4.3（Apple Silicon 版）**
> 适用系统：macOS 11 及以上（推荐 macOS 13+）
> 安装包：`Fx Browser-0.4.3.dmg`（136 MB，安装后约 289 MB）
> 更新日期：2026-11-11

---

## 一、这个 App 是干什么的

一句话：**一个窗口里同时登录 N 个同站账号，互不串号。**

每个「容器」都是一个独立的浏览器身份——cookie、登录态、缓存、本地存储全部分开。你在容器 A 登录公司账号、
容器 B 登录客户账号，两个账号同时在线，谁也挤不掉谁。做纷享销客这类"同一网站多账号"的活最省事。

---

## 二、装之前先确认三件事

| 检查项 | 怎么查 | 要求 |
| --- | --- | --- |
| 芯片 | 左上角  → 关于本机 → 「芯片」一行 | 必须写着 **Apple M1/M2/M3/M4…**；Intel 机器装不了 |
| 系统版本 | 同一页面「macOS」一行 | 11.0 或更高 |
| 磁盘空间 | 关于本机 → 储存空间 | 至少空出 1 GB（安装 289 MB，容器数据另算） |

> **Intel Mac 用户**：这一版只编译了 arm64，Intel 机器打开会提示"需要更新的版本"或直接闪退。
> 这不是装错了，是没做 Intel 版本。

---

## 三、安装（4 步，1 分钟）

1. 双击 `Fx Browser-0.4.3.dmg`，会弹出一个白色窗口，里面有 **Fx Browser** 和 **Applications** 两个图标。
2. 把左边的 **Fx Browser** 拖到右边的 **Applications** 文件夹图标上，松手，等进度条走完（大约 10 秒）。
3. 在访达侧边栏点「应用程序」，找到 **Fx Browser**。
4. **先别双击**，往下看第四节——第一次打开需要多一步放行。

> 为什么不能直接双击？这个 App 用的是本机自签名（不是苹果商店的公证签名），
> macOS 会把第一次运行当成"来路不明的软件"拦一下。只需要放行一次，之后正常双击即可。

---

## 四、第一次打开：三种情况，对号入座

### 情况 A：弹「无法打开"Fx Browser"，因为 Apple 无法验证此 App 是否包含恶意软件」

这是最正常的一种。两种放行方式，任选其一：

**方式 1（推荐，最快）**

1. 点弹窗里的 **「打开」旁边的「完成」/「取消」**，先把弹窗关掉。
2. 打开 **系统设置 → 隐私与安全性**，往下滚到「安全性」区域。
3. 会看到一行：*"Fx Browser" 已被阻止使用…*，点它右边的 **「仍要打开」**。
4. 输入开机密码（或 Touch ID）。
5. 回到「应用程序」**再双击一次** Fx Browser，这次弹窗会多一个 **「打开」** 按钮，点它。

**方式 2（右键法）**

在「应用程序」里 **按住 Control 键点 Fx Browser**（或右键）→ 选 **「打开」** → 弹窗里再点 **「打开」**。

### 情况 B：弹「"Fx Browser" 已损坏，无法打开。你应该将它移到废纸篓」

别点"移到废纸篓"。这是下载时带上了隔离标记（quarantine），App 本身没坏。
**直接看第五节，用一条终端命令解决。**

### 情况 C：双击后图标在 Dock 跳一下就没了，没有任何提示

同样先跑第五节的命令；如果还不行，看 5.4 收集日志。

---

## 五、图形界面搞不定？用终端命令修复

> 这一节是给"右键打开、仍要打开都试过了还是打不开"的情况准备的。
> 命令只有一条，复制粘贴即可，**不需要 sudo，不会改系统设置，只清掉这个 App 身上的"来自网络"标记**。

### 5.1 一条命令版（先试这个）

打开「终端」（启动台搜 **终端** / Terminal），粘贴下面整行，回车：

```bash
xattr -dr com.apple.quarantine "/Applications/Fx Browser.app" && open "/Applications/Fx Browser.app"
```

**这条命令做了什么：**

| 部分 | 作用 |
| --- | --- |
| `xattr -dr com.apple.quarantine` | 递归删除 App 包内的隔离属性（-d 删除，-r 递归） |
| `"/Applications/Fx Browser.app"` | 目标路径，引号不能省（路径里有空格） |
| `&& open …` | 上一步成功后立刻启动 App |

如果 App 被拖到了别的位置，把引号里的路径换成你的实际路径。
**不会写路径也没关系**：先敲 `xattr -dr com.apple.quarantine `（结尾留一个空格），
然后把访达里的 **Fx Browser** 图标直接**拖进终端窗口**，路径会自动补全，再回车。

### 5.2 确认修复成功

```bash
# 1) 隔离标记应该已经被清空（输出 0 表示干净）
xattr -l "/Applications/Fx Browser.app" | grep -c quarantine

# 2) 签名应该完整（看到 "satisfies its Designated Requirement" 就对了）
codesign --verify --deep --strict --verbose=2 "/Applications/Fx Browser.app"
```

两条都正常，就可以正常双击打开了。

### 5.3 还是提示"已损坏"？重新拖一次

99% 的"已损坏"是 **dmg 没挂载完整 / 拖拽过程中断了**。做法：

1. 在访达里把旧的 **Fx Browser** 从「应用程序」拖到废纸篓（先退出 App）。
2. 重新双击 dmg，等窗口里的图标完全显示出来（不是灰的）。
3. 重新拖进「应用程序」，这次等复制进度条彻底结束再松手。
4. 再跑一次 5.1 的命令。

> **不要**用 `codesign --force --deep --sign -` 去"重签"这个 App。
> 那样会把内置的权限声明（entitlements）抹掉，结果是能打开、但页面一片空白。
> 真遇到签名损坏，正确做法是重新从 dmg 复制一份干净的。

### 5.4 命令都跑完了还打不开：把日志拿出来

```bash
# 主进程日志（新版路径）
tail -50 ~/Library/Application\ Support/Fx\ Browser/app.log

# 如果你是从旧版 FXK MultiContainer 升级过来的，日志在旧目录
tail -50 ~/Library/Application\ Support/FXK\ MultiContainer/app.log
```

日志里出现 `[ui] probe` 说明界面已经起来了；如果最后一行停在某个 error，把那段发出来即可定位。

### 5.5 完整排查清单（按顺序做一遍）

```bash
# ① 确认是 Apple Silicon（应输出 arm64）
uname -m

# ② 确认系统版本（应 >= 11）
sw_vers -productVersion

# ③ 清隔离
xattr -dr com.apple.quarantine "/Applications/Fx Browser.app"

# ④ 验签
codesign --verify --deep --strict --verbose=2 "/Applications/Fx Browser.app"

# ⑤ 手动启动，能看到报错（关掉终端窗口即退出 App）
"/Applications/Fx Browser.app/Contents/MacOS/Electron"
```

第 ⑤ 步如果打印出 `Killed: 9`，说明签名仍是坏的 → 回到 5.3 重新复制。

---

## 六、第一次启动：建第一个容器

1. 打开后会看到一个空页面，中间写着「还没有容器」，点 **「新建第一个容器」**。
2. 给它起个名字，比如 `公司-销售一部`、`客户-张三`——名字随便起，能区分是哪个账号就行。
3. 容器建好后，地址栏输入网址（例如 `https://www.fxiaoke.com`），正常登录。
4. 想再登一个账号：点顶栏的 **「+」** 再建一个容器，在里面登录第二个账号。
   两个账号互不影响，随便切。

> 记住一句话：**一个账号一个容器。** 不要在一个容器里开两个标签页登两个账号——同一容器的标签页共享 cookie，会互相挤掉。

---

## 七、从旧版 FXK MultiContainer 升级过来

如果你之前装过 **FXK MultiContainer**（v0.4.1 及更早）：

- 新版启动时会自动发现旧数据目录（`~/Library/Application Support/FXK MultiContainer`），
  **容器列表、登录态、分区缓存全部原地沿用**，不需要导出导入。
- 旧 App 可以留着不删，两个 App 的数据是同一份，但**不要同时打开两个**（会抢同一份数据文件）。
- 真要做干净迁移（换电脑 / 重装系统），见《使用手册》第 13 节「数据在哪、怎么备份」。

---

## 八、卸载

```bash
# 1) 退出 App 后删程序本体
rm -rf "/Applications/Fx Browser.app"

# 2) 如需连数据一起删（容器、登录态、缓存全部清空，不可恢复）
rm -rf ~/Library/Application\ Support/Fx\ Browser
rm -rf ~/Library/Application\ Support/FXK\ MultiContainer
```

只删第 1 步 = 卸载程序但保留数据，重装后容器还在。

---

## 九、附录

### 9.1 文件都在哪

| 内容 | 路径 |
| --- | --- |
| 程序本体 | `/Applications/Fx Browser.app` |
| 容器数据（新版） | `~/Library/Application Support/Fx Browser/` |
| 容器数据（沿用旧版） | `~/Library/Application Support/FXK MultiContainer/` |
| 每个容器的浏览器数据 | 上面目录下的 `Partitions/fxk-<容器id>/` |
| 运行日志 | 数据目录下的 `app.log` |
| Agent 网关信息 | 数据目录下的 `gateway.json` |

### 9.2 安装包校验值

```
SHA-256  9415c8a054fdf5a1b845e3ec6b23f6ce2f2703d29b2ecc9d272efa552f52b8d8
```

校验方法（终端）：

```bash
shasum -a 256 ~/Downloads/Fx\ Browser-0.4.3.dmg
```

对得上说明文件没坏、没被篡改。

### 9.3 一页速查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| Apple 无法验证 | 本机自签名，非公证 | 系统设置 → 隐私与安全性 → 仍要打开 |
| 已损坏，无法打开 | 下载带了隔离标记 | `xattr -dr com.apple.quarantine "/Applications/Fx Browser.app"` |
| 双击没反应 | 同上，或签名被破坏 | 先跑上一条；再不行从 dmg 重新复制 |
| 打开一片空白 | 签名被 `--deep` 重签破坏 | 从 dmg 重新拖一份，**不要自己重签** |
| 提示需要更新的 macOS | 系统太旧 | 升到 macOS 11+ |
| 提示"不能在此电脑上使用" | Intel 机器 | 本包只支持 Apple Silicon |
| 更新后又要放行一次 | 每次重新打包签名都会变 | 再点一次「仍要打开」即可 |
