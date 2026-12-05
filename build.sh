#!/bin/bash
# 把项目打成可直接双击的 macOS 应用：dist/Fx Browser.app
set -euo pipefail
cd "$(dirname "$0")"

# 从哪个源码树打包。默认用工作树（含未提交改动）；给 FXK_BUILD_REF=<git ref> 时
# 从该提交导出干净源码 —— 成员正在改样式/改代码时，用它可以确保半成品不进包。
CODE_ROOT="."
CLEANUP=""
if [ -n "${FXK_BUILD_REF:-}" ]; then
  git rev-parse --verify --quiet "${FXK_BUILD_REF}^{commit}" >/dev/null || {
    echo "FXK_BUILD_REF=$FXK_BUILD_REF 不是有效提交" >&2; exit 1; }
  CLEANUP="$(mktemp -d)"
  trap 'rm -f "$CLEANUP/node_modules"; rm -rf "$CLEANUP"' EXIT
  git archive "$FXK_BUILD_REF" src package.json tests vite.config.ts tsconfig.json 2>/dev/null | tar -x -C "$CLEANUP"
  # 复用当前仓库的 node_modules，使 Vite 8 从临时目录加载 vite.config.ts 时能正确解析依赖
  ln -s "$PWD/node_modules" "$CLEANUP/node_modules"
  CODE_ROOT="$CLEANUP"
  echo "==> 源码取自 git ref ${FXK_BUILD_REF}（工作树里的未提交改动不会进包）"
fi

VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$CODE_ROOT/package.json" | head -1)"
[ -n "$VER" ] || { echo "读不到 package.json 版本号" >&2; exit 1; }
APP_NAME="Strata"
BUNDLE_ID="com.strata.browser"
echo "==> 打包 $APP_NAME v$VER"

# 打包前先备份容器状态 / 账号密码库 / 登录态分区 / 自签证书。
# 为什么要拦一道：credentials.json 里的密码由 userData/device.key 解密，
# 只留 json 不留 key 等于把已保存的账号全丢了；各容器的登录 Cookie 在 Partitions/ 里。
# 备份失败就中止打包（缺一份数据比晚一分钟严重）。确认要跳过：FXK_SKIP_BACKUP=1 bash build.sh
if [ "${FXK_SKIP_BACKUP:-0}" != "1" ]; then
  if ! bash scripts/backup-state.sh; then
    echo "备份失败，已中止打包；确认无风险可用 FXK_SKIP_BACKUP=1 重跑" >&2
    exit 1
  fi
else
  echo "==> 跳过打包前备份（FXK_SKIP_BACKUP=1）"
fi

SRC="node_modules/electron/dist/Electron.app"
APP="dist/$APP_NAME.app"

if [ ! -d "$SRC" ]; then
  echo "缺少 Electron 运行时，先执行：bash .tools/install.sh && bash .tools/postinstall.sh" >&2
  exit 1
fi

echo "==> 构建 v2 前端界面（Vite + React + TS）"
if [ ! -x ./node_modules/.bin/vite ]; then
  echo "缺少 vite，无法构建 v2 前端。请先安装依赖：npm install（或 bash .tools/install.sh）" >&2
  exit 1
fi
if [ "$CODE_ROOT" = "." ]; then
  # 工作树模式：直接从 src/ui 构建输出到 src/renderer-v2
  ./node_modules/.bin/vite build
else
  # FXK_BUILD_REF 模式：从导出的干净源码树构建，输出也要落在该树里（进包的是 $CODE_ROOT/src）
  ./node_modules/.bin/vite build --config "$CODE_ROOT/vite.config.ts"
fi

echo "==> 清理旧产物"
rm -rf "$APP"
mkdir -p dist

echo "==> 复制 Electron 运行时"
# 用 ditto 而不是 cp -R：保留符号链接、扩展属性与签名封条，
# 否则 Electron Framework 里的 symlink 会被展平，签名校验直接失败。
ditto "$SRC" "$APP"

echo "==> 注入应用代码"
rm -rf "$APP/Contents/Resources/default_app.asar"
RES="$APP/Contents/Resources/app"
mkdir -p "$RES"
cp "$CODE_ROOT/package.json" "$RES/"
cp -R "$CODE_ROOT/src" "$RES/"
# 硬断言：包里必须带上 v2 前端产物，缺失立即报错（防止静默打出缺 UI 的坏包）
[ -f "$RES/src/renderer-v2/index.html" ] || { echo "打包产物缺 $RES/src/renderer-v2/index.html（v2 前端未构建成功）" >&2; exit 1; }
[ -f "$RES/src/renderer-v2/popover.html" ] || { echo "打包产物缺 $RES/src/renderer-v2/popover.html（v2 前端未构建成功）" >&2; exit 1; }
mkdir -p "$RES/node_modules"
cp -R node_modules/ws "$RES/node_modules/"
[ -d node_modules/semver ] && cp -R node_modules/semver "$RES/node_modules/" || true
mkdir -p "$RES/tests"
[ -d "$CODE_ROOT/tests/fixtures" ] && cp -R "$CODE_ROOT/tests/fixtures" "$RES/tests/" || true

echo "==> 修改 Info.plist"
PLIST="$APP/Contents/Info.plist"
PB=/usr/libexec/PlistBuddy
$PB -c "Set :CFBundleName $APP_NAME" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleName string $APP_NAME" "$PLIST"
$PB -c "Set :CFBundleDisplayName $APP_NAME" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleDisplayName string $APP_NAME" "$PLIST"
$PB -c "Set :CFBundleIdentifier $BUNDLE_ID" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$PLIST"
$PB -c "Set :CFBundleShortVersionString $VER" "$PLIST" 2>/dev/null || true
$PB -c "Set :CFBundleVersion $VER" "$PLIST" 2>/dev/null || true
$PB -c "Set :LSApplicationCategoryType public.app-category.browsers" "$PLIST" 2>/dev/null || true
$PB -c "Set :NSHumanReadableCopyright 多账号隔离容器浏览器" "$PLIST" 2>/dev/null || true

echo "==> 应用图标（白底）"
if [ -f assets/icon.icns ]; then
  cp assets/icon.icns "$APP/Contents/Resources/AppIcon.icns"
  $PB -c "Set :CFBundleIconFile AppIcon" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleIconFile string AppIcon" "$PLIST"
else
  echo "（缺少 assets/icon.icns，沿用 Electron 默认图标）"
fi

echo "==> 声明为 http/https 处理程序（决定能否出现在 系统设置→默认网页浏览器）"
# 没有 CFBundleURLTypes 时，LaunchServices 不会把本 app 当成浏览器候选，
# 系统设置里的「默认网页浏览器」下拉就看不到它。
# 2026-11-05 二次排查：只写 Alternate 时 LaunchServices 认得（LSCopyAllHandlersForURLScheme
# 能列出 bundle id），但「系统设置 → 桌面与程序坞 → 默认网页浏览器」下拉里
# 仍然只显示 Edge / 夸克 / Safari —— 那三个的 LSHandlerRank 都是 Default。所以改成 Default
# （Default 只表示「本 app 自认为适合打开」，不会顶掉用户已选的默认值），并补上浏览器都会
# 声明的 CFBundleDocumentTypes（public.html / public.xhtml）与 browsers 分类。
$PB -c "Delete :CFBundleURLTypes" "$PLIST" 2>/dev/null || true
$PB -c "Add :CFBundleURLTypes array" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0 dict" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:CFBundleURLName string $BUNDLE_ID.http" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:CFBundleTypeRole string Viewer" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:LSHandlerRank string Default" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string http" "$PLIST"
$PB -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string https" "$PLIST"
echo "==> 声明 html/xhtml 文档处理器（提高被系统认定为浏览器的概率）"
$PB -c "Delete :CFBundleDocumentTypes" "$PLIST" 2>/dev/null || true
$PB -c "Add :CFBundleDocumentTypes array" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0 dict" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:CFBundleTypeName string HTML Document" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:LSHandlerRank string Default" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes array" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string public.html" "$PLIST"
$PB -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:1 string public.xhtml" "$PLIST"
echo "==> 代码签名"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
# 默认 ad-hoc 签名。原因（2026-11-21 实测）：用 .tools/sign.sh 的本地自签证书
# （FXK Local Code Signing）签出来的包，装到 /Applications 后 amfid 会拒：
#   AppleMobileFileIntegrityError Code=-423 "The file is adhoc signed or signed by
#   an unknown certificate chain"
# 表现是双击/ open 之后进程 1-2 秒静默退出、无 stderr、不写 app.log，看起来像包坏了。
# 本地证书不在系统信任链里，这条链永远过不去，所以默认走 ad-hoc（build.sh 原本的可用路径）。
# 只有在证书被 security add-trusted-cert 授信之后，才用 FXK_SIGN_LOCAL=1 启用本地签名。
if [ "${FXK_SIGN_LOCAL:-0}" = "1" ] && [ -f .signing/build.keychain-db ]; then
  echo "（FXK_SIGN_LOCAL=1：使用本地证书签名，需证书已在系统信任链里）"
  bash .tools/sign.sh "$APP" || {
    echo "（自签失败，退回 ad-hoc）"
    codesign --force --deep --sign - "$APP"
  }
else
  echo "（ad-hoc 签名：本机直装可用）"
  # 必须带 entitlements：ad-hoc + 空 entitlements 的包在 macOS 上装到 /Applications
  # 后会在 1 秒内静默退出，stderr 只有一行：
  #   ERROR:electron/shell/common/mac/codesign_util.cc:79] task_name_for_pid: (os/kern) failure (5)
  # 不写 app.log。2026-11-21 装机时踩过，六个键缺一不可（allow-jit /
  # allow-unsigned-executable-memory 尤其关键，V8 需要它们）。
  ENT=entitlements.plist
  if [ -f "$ENT" ]; then
    codesign --force --deep --sign - --entitlements "$ENT" "$APP"
  else
    echo "警告：缺 ${ENT}，签出来的包可能启动即崩（见 build.sh 注释）" >&2
    codesign --force --deep --sign - "$APP"
  fi
fi

# 装机提示（2026-11-21 实测）：拷到 /Applications 后必须双击、或用
#   osascript -e 'tell application "Finder" to open POSIX file "/Applications/Fx Browser.app"'
# 启动。禁止在终端里 open 或直接跑二进制 —— 从带了沙盒限制的父进程树启动时，
# amfid 会对每个内嵌 framework 报
#   AppleMobileFileIntegrityError Code=-423 "The file is adhoc signed or signed by an unknown certificate chain"
# 然后进程静默退出，极易误判成包坏了（同一个包经 Finder 打开完全正常）。

echo "==> 完成：$APP"
du -sh "$APP"
