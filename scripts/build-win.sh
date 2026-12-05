#!/bin/bash
# 在 macOS 上交叉组装 Windows 免安装版：dist-win/Fx Browser-win-x64/（内含 Fx Browser.exe）
# 用法：bash scripts/build-win.sh [--electron 44.7.0] [--no-zip]
set -eo pipefail
cd "$(dirname "$0")/.."

VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
[ -n "$VER" ] || { echo "读不到 package.json 版本号" >&2; exit 1; }

ELEC_VER="$FXK_ELECTRON_VER"
MAKE_ZIP=1
while [ $# -gt 0 ]; do
  case "$1" in
    --electron) ELEC_VER="$2"; shift 2 ;;
    --no-zip) MAKE_ZIP=0; shift ;;
    *) echo "未知参数 $1" >&2; exit 1 ;;
  esac
done
# 默认与 mac 版同版本：node_modules 里装的是哪个就用哪个，保证两端代码一致
[ -n "$ELEC_VER" ] || ELEC_VER="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' node_modules/electron/package.json | head -1)"
[ -n "$ELEC_VER" ] || { echo "无法确定 Electron 版本" >&2; exit 1; }

APP_NAME="Fx Browser"
OUT="dist-win"
STAGE="$OUT/$APP_NAME-win-x64"
CACHE=".build-win"
ZIP_NAME="Fx-Browser-$VER-win10-x64.zip"
ZIP_URL="https://npmmirror.com/mirrors/electron/$ELEC_VER/electron-v$ELEC_VER-win32-x64.zip"
SRC_ZIP="$CACHE/electron-v$ELEC_VER-win32-x64.zip"

echo "==> 目标：$APP_NAME v$VER · Electron $ELEC_VER · win32-x64（免安装）"

# ---------- 1. Electron 运行时 ----------
mkdir -p "$CACHE"
if [ ! -f "$SRC_ZIP" ] || [ "$(stat -f%z "$SRC_ZIP")" -lt 50000000 ]; then
  echo "==> 下载 Electron $ELEC_VER (win32-x64)"
  curl -sSL --retry 3 -o "$SRC_ZIP.part" "$ZIP_URL"
  mv "$SRC_ZIP.part" "$SRC_ZIP"
fi
unzip -tq "$SRC_ZIP" >/dev/null || { echo "运行时压缩包损坏：$SRC_ZIP" >&2; exit 1; }

echo "==> 组装 $STAGE"
rm -rf "$STAGE"
mkdir -p "$STAGE"
unzip -q "$SRC_ZIP" -d "$STAGE"

# ---------- 2. 注入应用代码（只带运行必需文件）----------
RES="$STAGE/resources"
rm -rf "$RES/default_app.asar"
APP="$RES/app"
mkdir -p "$APP"
cp package.json "$APP/"

# 先构建 v2 前端产物，再复制源码进包（src/renderer-v2 不入库，靠这里现场生成）
echo "==> 构建 v2 前端界面（Vite + React + TS）"
if [ ! -x ./node_modules/.bin/vite ]; then
  echo "缺少 vite，无法构建 v2 前端。请先安装依赖：npm install（或 bash .tools/install.sh）" >&2
  exit 1
fi
./node_modules/.bin/vite build
[ -f src/renderer-v2/index.html ] && [ -f src/renderer-v2/popover.html ] || {
  echo "vite build 后仍未生成 src/renderer-v2/index.html / popover.html" >&2; exit 1; }

# src：排除备份文件、编辑器临时文件、macOS 元数据
rsync -a --exclude='*.bak' --exclude='*.bak2-*' --exclude='.DS_Store' --exclude='*.swp' src "$APP/"
mkdir -p "$APP/node_modules"
cp -R node_modules/ws "$APP/node_modules/"
[ -d node_modules/semver ] && cp -R node_modules/semver "$APP/node_modules/" || true
# 图标（窗口/任务栏用）
mkdir -p "$APP/assets"
cp assets/icon-1024.png "$APP/assets/icon.png"
[ -f assets/icon.ico ] && cp assets/icon.ico "$APP/assets/icon.ico" || true

# package.json 去掉只在 mac 打包用的字段，保持运行期干净
node -e '
const fs=require("fs");const f=process.argv[1];const p=JSON.parse(fs.readFileSync(f,"utf8"));
delete p.scripts; delete p.bin; delete p.devDependencies;
if (p.dependencies) delete p.dependencies.electron;  // 运行时由 exe 自带，不需要装
fs.writeFileSync(f, JSON.stringify(p,null,2)+"\n");
' "$APP/package.json"

# ---------- 3. 精简：只留中文/英文语言包 ----------
if [ -d "$STAGE/locales" ]; then
  find "$STAGE/locales" -type f -name '*.pak' ! -name 'zh-CN.pak' ! -name 'zh-TW.pak' ! -name 'en-US.pak' ! -name 'en-GB.pak' -delete
fi

# ---------- 4. 改名入口 exe ----------
mv "$STAGE/electron.exe" "$STAGE/$APP_NAME.exe"

# ---------- 5. 附带启动说明与快捷方式脚本（纯文本，不含任何用户数据）----------
cat > "$STAGE/启动说明.txt" <<EOF
$APP_NAME v$VER（Windows 10/11 · 64 位 · 免安装）

启动：双击本目录里的「$APP_NAME.exe」。
首次启动会在 %APPDATA%\\Fx Browser 下生成配置与容器数据，与 macOS 版不同步、互不影响。

想让桌面有个带图标的快捷方式：双击「创建桌面快捷方式.vbs」。
不要把本目录里的 exe 单独拷走——它依赖同目录的 dll 与 resources 文件夹。
EOF

cat > "$STAGE/创建桌面快捷方式.vbs" <<'VBSEOF'
' 在桌面创建 Fx Browser 快捷方式（指向本目录 exe，使用本目录 assets 里的图标）
Option Explicit
Dim fso, shell, here, exe, lnk, ico
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
exe = here & "\Fx Browser.exe"
If Not fso.FileExists(exe) Then
  MsgBox "没找到 Fx Browser.exe，请把本脚本放在程序目录里运行。", 16, "Fx Browser"
  WScript.Quit
End If
lnk = shell.SpecialFolders("Desktop") & "\Fx Browser.lnk"
Dim o
Set o = shell.CreateShortcut(lnk)
o.TargetPath = exe
o.WorkingDirectory = here
ico = here & "\resources\app\assets\icon.ico"
If fso.FileExists(ico) Then o.IconLocation = ico
o.Save
MsgBox "已在桌面创建快捷方式。", 64, "Fx Browser"
VBSEOF

echo "==> 自检"
[ -f "$STAGE/$APP_NAME.exe" ] || { echo "缺少 exe" >&2; exit 1; }
[ -f "$APP/src/main/index.js" ] || { echo "缺少主进程入口" >&2; exit 1; }
[ -f "$APP/node_modules/ws/index.js" ] || { echo "缺少 ws 依赖" >&2; exit 1; }
[ -f "$APP/src/renderer-v2/index.html" ] || { echo "缺少 v2 渲染层 index" >&2; exit 1; }
[ -f "$APP/src/renderer-v2/popover.html" ] || { echo "缺少 v2 渲染层 popover" >&2; exit 1; }
[ -f "$APP/src/renderer/sidebar.html" ] || { echo "缺少侧栏渲染层" >&2; exit 1; }
[ -f "$APP/src/renderer/newtab.html" ] || { echo "缺少新标签页渲染层" >&2; exit 1; }
grep -q '"main": *"src/main/index.js"' "$APP/package.json" || { echo "package.json main 字段不对" >&2; exit 1; }
# 纯净性：不许出现任何用户数据/签名/备份
if find "$APP" -type f \( -name 'containers.json' -o -name 'credentials.json' -o -name 'device.key' -o -name '*.pem' -o -name '*.bak' -o -name 'app.log' \) | grep -q .; then
  echo "应用目录里混入了用户数据/备份文件，已中止" >&2; exit 1
fi

du -sh "$STAGE"

# ---------- 6. 压缩分发 ----------
if [ "$MAKE_ZIP" = "1" ]; then
  echo "==> 打包 $OUT/$ZIP_NAME"
  rm -f "$OUT/$ZIP_NAME"
  # 不用 ditto：它写出的 zip 不给非 ASCII 文件名打 UTF-8 标志位(bit 11)，
  # Windows 资源管理器解压时「启动说明.txt」「创建桌面快捷方式.vbs」会变成乱码；
  # python 的 zipfile 会自动置位，两端都认。
  python3 - "$STAGE" "$OUT/$ZIP_NAME" <<'PYEOF'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
base = os.path.dirname(stage)
names = []
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for dirpath, dirnames, filenames in os.walk(stage):
        dirnames.sort(); filenames.sort()
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            arc = os.path.relpath(full, base).replace(os.sep, "/")
            zf.write(full, arc)
            names.append(arc)
print("zip entries:", len(names))
PYEOF
  ls -lh "$OUT/$ZIP_NAME"
fi
echo "==> 完成：$STAGE"
