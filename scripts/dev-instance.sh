#!/usr/bin/env bash
# 开发/测试实例统一启动器 —— 起测试实例一律走这里，不要再手敲 Electron 命令。
#
# 为什么必须用它：
#   src/main/agent/gateway.js 的调试端点历史上会 win.show(); win.focus(); win.moveTop()，
#   自动化每取一张图就可能把窗口顶到最前、抢走鱼仔的键盘焦点（2026-11-21 实际发生过）。
#   本脚本强制 quiet（不抢焦点 / 不占 Dock）+ 屏幕外，并在启动后自检前台应用，
#   一旦发现抢焦点立即 kill 并报错，避免"静默测试"名不副实。
#
# 用法：
#   scripts/dev-instance.sh start [端口]   # 端口省略则从 7450 起找空位
#   scripts/dev-instance.sh stop  [端口]   # 省略则停所有 /tmp/fxb-dev-*.pid
#   scripts/dev-instance.sh list
#
# 需要主进程 CDP（pmEval 连 9229）时：
#   FXK_INSPECT=1 scripts/dev-instance.sh start 7451
#   端口默认 9229，被占用会自动往上找空位，实际端口打印在 nodeInspect= 一行。
#
# 为什么总是带 --disable-backgrounding-occluded-windows / --disable-renderer-backgrounding：
#   静默实例在 setBounds(-4000,-4000) 的离屏位置上，Chromium 会把这种窗口判成
#   occluded 并停掉渲染器视口更新 —— 浮层矩形、侧栏 bounds 会读到过期值，
#   看起来像"缺陷"，实际是测试环境假象（2026-11-21 verifier 遇到）。
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON="$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"

find_port() {
  local p="${1:-7450}"
  while lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; do p=$((p + 1)); done
  echo "$p"
}
front_app() {
  osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null
}
# 抢焦点的判据是「前台进程是不是我们自己」，不是「前台应用名变没变」。
# quiet 启动会把焦点交还给上一个应用（Electron → 用户原来的 App），名字必然变化；
# 按名字比会每次都误判成抢焦点（t53 实测）。所以这里取前台进程 pid 来比。
front_pid() {
  osascript -e 'tell application "System Events" to get unix id of first application process whose frontmost is true' 2>/dev/null
}
port_free() { ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

start() {
  local want="${1:-}"
  local port
  if [ -n "$want" ]; then
    # 显式给了端口就绝不许静默改号：调用者的 curl / 证据脚本都按这个号写死了，
    # 悄悄换成 7451 只会让请求打到别人的实例上。
    # 2026-11-22 实际踩过（t89）：verifier 的 t91 验收实例在 7450，fixer 以为自己在 7450，
    # 读到的却是别人的 gateway.json —— 脚本既不拒绝也不报占用，只是把端口 +1 了，
    # 而打印出来的信息谁也不觉得有问题。多成员并行时这种「看起来起成功了」最危险。
    port="$want"
    local busy; busy="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)"
    if [ -n "$busy" ]; then
      echo "端口 ${port} 已被占用（pid=${busy}）——本脚本不会替你改端口，请换一个号或先 stop ${port}" >&2
      exit 2
    fi
  else
    port="$(find_port 7450)"
  fi
  local data="/tmp/fxb-dev-$port"
  local log="/tmp/fxb-dev-$port.log"
  local pidf="/tmp/fxb-dev-$port.pid"
  # 目录里还有存活实例就绝不动它：下面会 rm -rf "$data"，删掉活实例的 profile
  # 会让对方的会话/cookie/下载记录当场丢，比杀进程更隐蔽。
  if [ -f "$data/gateway.json" ]; then
    local oldpid; oldpid="$(node -e "try{process.stdout.write(String(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).pid||''))}catch{}" "$data/gateway.json" 2>/dev/null)"
    if [ -n "$oldpid" ] && kill -0 "$oldpid" 2>/dev/null; then
      echo "/tmp/fxb-dev-${port} 仍有存活实例（pid=${oldpid}）——先 stop ${port}，或换端口；本脚本不会删活实例的 userData" >&2
      exit 2
    fi
  fi
  # 默认每次全新 userData（测试要干净起点）。但有些场景必须保留上一轮的 profile：
  # 「重启后旧记录怎么显示」「进程退出后残留状态怎么迁移」这类只能靠保留 profile 才能测。
  # 以前无条件 rm -rf 导致这类场景根本构造不出来（t81 因此只能用等价证据代替，见
  # reports/ui-fix-downloads-2026-11-21.md）。要保留就 FXK_KEEP_USERDATA=1。
  if [ "${FXK_KEEP_USERDATA:-0}" = "1" ] && [ -d "$data" ]; then
    # 注意：变量后面紧跟全角括号必须写成 ${data}，否则 bash 会把括号首字节
    # 当成变量名的一部分（set -u 下报 "data…: unbound variable"）。bash -n 查不出来。
    echo "保留既有 userData：${data}（FXK_KEEP_USERDATA=1）" >&2
  else
    rm -rf "$data"
  fi
  mkdir -p "$data"
  local before; before="$(front_pid)"
  # v2 前端产物缺失或源码有更新时自动重建（src/renderer-v2 不入库）
  local VITE="$REPO/node_modules/.bin/vite"
  local need_build=0
  if [ ! -f "$REPO/src/renderer-v2/index.html" ] || [ ! -f "$REPO/src/renderer-v2/popover.html" ]; then
    need_build=1
  elif [ -f "$REPO/src/renderer-v2/index.html" ]; then
    if (cd "$REPO" && find src/ui vite.config.ts -newer src/renderer-v2/index.html -print -quit 2>/dev/null | grep -q .); then
      need_build=1
    fi
  fi
  if [ "$need_build" = "1" ]; then
    if [ ! -x "$VITE" ]; then
      echo "缺少 vite，无法构建 v2 前端。请先在仓库目录安装依赖：npm install（或 bash .tools/install.sh）" >&2
      exit 1
    fi
    echo "==> v2 前端产物缺失或过期，自动执行 vite build" >&2
    (cd "$REPO" && "$VITE" build >/dev/null 2>&1) || {
      echo "vite build 失败，无法启动实例" >&2
      exit 1
    }
  fi
  # 常用 flag：离屏窗口也要保持渲染器活跃，否则视口/bounds 读到过期值。
  local args=(--disable-backgrounding-occluded-windows --disable-renderer-backgrounding)
  local inspect_port=""
  if [ "${FXK_INSPECT:-0}" = "1" ]; then
    inspect_port="${FXK_INSPECT_PORT:-9229}"
    while lsof -nP -iTCP:"$inspect_port" -sTCP:LISTEN >/dev/null 2>&1; do
      inspect_port=$((inspect_port + 1))
    done
    args+=("--inspect=$inspect_port")
  fi
  ( cd "$REPO" && env -u ELECTRON_RUN_AS_NODE \
      FXB_USER_DATA="$data" FXK_GATEWAY_PORT="$port" \
      FXB_QUIET=1 FXB_QUIET_OFFSCREEN=1 \
      nohup "$ELECTRON" "${args[@]}" . >"$log" 2>&1 & echo $! >"$pidf" )
  local pid; pid="$(cat "$pidf" 2>/dev/null)"
  # 等 gateway.json
  local i=0
  while [ $i -lt 40 ]; do
    [ -f "$data/gateway.json" ] && break
    sleep 0.5; i=$((i + 1))
  done
  if [ ! -f "$data/gateway.json" ]; then
    echo "启动失败，日志尾部：" >&2; tail -20 "$log" >&2; kill "$pid" 2>/dev/null; exit 1
  fi
  # $! 拿到的是 nohup 那一层子进程，实测与真正监听端口的 Electron 差一个 pid
  # （2026-11-21: pid=16329 而实际监听的是 16330），会让 stop 杀错进程。
  # 端口开始监听后以 lsof 的结果为准重写 pid 文件。
  local reallisten=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    reallisten="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)"
    [ -n "$reallisten" ] && break
    sleep 0.3
  done
  [ -n "$reallisten" ] && [ "$reallisten" != "$pid" ] && echo "$reallisten" >"$pidf"
  local token; token="$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('$data/gateway.json','utf8')).token)" 2>/dev/null)"
  sleep 3
  local after; after="$(front_pid)"
  local health; health="$(curl -s -m 3 "http://127.0.0.1:$port/health" 2>/dev/null)"
  # 2026-11-21（t53 裁决）：唯一判据是「前台 pid 是否等于实例 pid」。
  # 前台应用名变化不算抢焦点——quiet 启动本来就会把焦点交还给上一个应用。
  # 只有实例自己变成前台进程才 kill；其它应用抢走前台只告警，不杀（不是我们的问题，杀了会误导排障）。
  if [ -n "$after" ] && [ "$after" = "$pid" ]; then
    echo "!! 抢焦点自检失败：启动后前台进程就是我们自己 (pid=$pid)，立即 kill" >&2
    kill "$pid" 2>/dev/null; rm -f "$pidf"
    exit 2
  fi
  if [ -n "$after" ] && [ -n "$before" ] && [ "$after" != "$before" ]; then
    # 变量后紧跟全角括号必须写 ${after}，否则 bash 把括号首字节当变量名（set -u 下 unbound variable）
  echo "note: 前台从 pid=${before} 变成 pid=${after}（不是本实例，仅告警）：$(front_app)"
  fi
  echo "pid=$pid port=$port userData=$data token=$token"
  echo "health=$health"
  [ -n "$inspect_port" ] && echo "nodeInspect=127.0.0.1:$inspect_port"
  echo "log=$log"
}

# 只杀 pid 文件记录的、确认属于本脚本起的进程。
# 旧实现无条件按端口 lsof -t 盲杀：两人并行时 stop 自己的号会连带杀掉对方正在跑的实例
# （2026-11-22 fixer 撞见 verifier 的 7450 验收现场，没敢 kill —— 但旧脚本会照杀）。
# 端口确实需要强清时加 --force，并且会把要杀的 pid 先打印出来。
stop_one() {
  local p="$1" force="${2:-0}"
  local pidf="/tmp/fxb-dev-$p.pid"
  local pid=""
  [ -f "$pidf" ] && pid="$(cat "$pidf" 2>/dev/null)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null
    # 等它真退出：否则紧接着 start 同一个号会撞「端口已被占用」
    local i=0
    while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 25 ]; do sleep 0.2; i=$((i + 1)); done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null
    echo "stopped $p (pid=$pid)"
  elif [ "$force" = "1" ]; then
    local orphans; orphans="$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null)"
    if [ -n "$orphans" ]; then
      echo "按端口兜底 kill ${p}: ${orphans}" >&2
      for o in $orphans; do kill "$o" 2>/dev/null; done
    fi
    echo "stopped $p (force)"
  else
    echo "$p: 没有本脚本记录的存活进程（pid=\"${pid}\"），未按端口兜底；确需强清请加 --force" >&2
  fi
  rm -f "$pidf"
}

stop() {
  local target="${1:-}"
  local force=0
  [ "${2:-}" = "--force" ] && force=1
  if [ -n "$target" ]; then
    stop_one "$target" "$force"
    return
  fi
  for f in /tmp/fxb-dev-*.pid; do
    [ -f "$f" ] || continue
    stop_one "$(basename "$f" .pid | sed 's/^fxb-dev-//')" "$force"
  done
}

list() {
  for f in /tmp/fxb-dev-*.pid; do
    [ -f "$f" ] || continue
    local p; p="$(basename "$f" .pid | sed 's/^fxb-dev-//')"
    echo "$p pid=$(cat "$f") listen=$(lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 && echo yes || echo no)"
  done
}

case "${1:-}" in
  start) shift; start "${1:-}" ;;
  stop)  shift; stop "${1:-}" "${2:-}" ;;
  list)  list ;;
  *) echo "用法: $0 {start [端口]|stop [端口]|list}" >&2; exit 1 ;;
esac
