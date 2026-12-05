#!/bin/bash
# 启动 FXK MultiContainer（直接用项目内 electron 二进制，不依赖系统 node）
set -euo pipefail
cd "$(dirname "$0")"
ELECTRON="./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
if [ ! -x "$ELECTRON" ]; then
  echo "electron 未安装，请先执行：bash .tools/install.sh && bash .tools/postinstall.sh"
  exit 1
fi

# v2 前端产物缺失或源码有更新时自动重建（src/renderer-v2 不入库）
VITE=./node_modules/.bin/vite
need_build=0
if [ ! -f src/renderer-v2/index.html ] || [ ! -f src/renderer-v2/popover.html ]; then
  need_build=1
elif [ -f src/renderer-v2/index.html ]; then
  if find src/ui vite.config.ts -newer src/renderer-v2/index.html -print -quit 2>/dev/null | grep -q .; then
    need_build=1
  fi
fi
if [ "$need_build" = "1" ]; then
  if [ ! -x "$VITE" ]; then
    echo "缺少 vite，无法构建 v2 前端。请先安装依赖：npm install（或 bash .tools/install.sh）" >&2
    exit 1
  fi
  echo "==> v2 前端产物缺失或过期，自动执行 vite build"
  "$VITE" build
fi

exec "$ELECTRON" "$(pwd)" "$@"
