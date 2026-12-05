#!/bin/bash
# 打包前备份：容器状态 / 账号密码库 / 登录态分区 / 自签证书
#
# 为什么要它：credentials.json 里的密码用 userData/device.key 做 AES-256-GCM 加密，
# 只拷 credentials.json 不拷 device.key 就等于把密码全丢了；容器的登录态又在 Partitions/ 里。
# 重建 app、换版本、清 dist 之前先跑这个，出问题能原样回滚。
#
# 用法：
#   bash scripts/backup-state.sh            # 完整备份（关键文件 + Partitions，APFS 克隆，秒级）
#   bash scripts/backup-state.sh --quick    # 只备份关键文件（不含 4G 的 Partitions）
# 环境变量：
#   FXK_USER_DATA   用户数据目录，默认 "~/Library/Application Support/Strata"
#   FXK_BACKUP_DIR  备份根目录，默认 "~/Library/Application Support/Strata/backups"
#   FXK_KEEP        保留份数，默认 5
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$PWD"

MODE="${1:---full}"
if [ -n "${FXK_USER_DATA:-}" ]; then
  UD="$FXK_USER_DATA"
elif [ -f "$HOME/Library/Application Support/Strata/containers.json" ]; then
  UD="$HOME/Library/Application Support/Strata"
else
  UD="$HOME/Library/Application Support/FXK MultiContainer"
fi
OUT_ROOT="${FXK_BACKUP_DIR:-$HOME/Library/Application Support/Strata/backups}"
KEEP="${FXK_KEEP:-5}"

[ -d "$UD" ] || { echo "找不到用户数据目录：$UD" >&2; exit 1; }
mkdir -p "$OUT_ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$OUT_ROOT/state-$STAMP"
mkdir -p "$DEST"

# APFS 上优先克隆（copy-on-write）：同一份数据只多占几 MB，4.2G 的分区也是秒级。
snap() {
  local src="$1"
  local base
  base="$(basename "$src")"
  [ -e "$src" ] || return 0
  rm -rf "$DEST/$base"
  if ditto --clone "$src" "$DEST/$base" 2>/dev/null; then return 0; fi
  cp -R "$src" "$DEST/$base"
}

echo "==> 备份到 $DEST"

echo "==> 1/3 凭据与容器配置"
# device.key 必须和 credentials.json 一起备份，否则密文再也解不开
for f in credentials.json device.key containers.json containers.json.bak \
         settings.json favorites.json history.json recent-closed.json \
         workspaces.json window-state.json gateway.json scripts.json element-memory.json; do
  [ -e "$UD/$f" ] && snap "$UD/$f"
done
for d in userscripts containers-trash; do
  [ -d "$UD/$d" ] && snap "$UD/$d"
done

echo "==> 2/3 自签证书（.signing/，含私钥，不入库）"
if [ -d .signing ]; then
  mkdir -p "$DEST/signing"
  for f in build.keychain-db fxk-local.p12 cert.pem key.pem; do
    [ -f ".signing/$f" ] && cp ".signing/$f" "$DEST/signing/$f"
  done
  [ -d .signing/entitlements ] && ditto ".signing/entitlements" "$DEST/signing/entitlements"
fi

if [ "$MODE" != "--quick" ]; then
  echo "==> 3/3 登录态分区 Partitions（克隆快照，App 可以继续开着）"
  snap "$UD/Partitions"
else
  echo "==> 3/3 跳过 Partitions（--quick）"
fi

# ---- 校验：缺一样就判定备份失败，宁可中止打包 ----
echo "==> 校验"
for f in credentials.json device.key containers.json; do
  [ -s "$DEST/$f" ] || { echo "备份不完整：缺少 $f" >&2; exit 3; }
done
[ -s "$DEST/signing/build.keychain-db" ] || echo "（警告：没找到自签钥匙串 .signing/build.keychain-db）"

CRED_N="$(python3 -c 'import json,sys;print(len(json.load(open(sys.argv[1])).get("entries",[])))' "$DEST/credentials.json" 2>/dev/null || echo '?')"
CONT_N="$(python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print(len(d.get("containers",d if isinstance(d,list) else [])))' "$DEST/containers.json" 2>/dev/null || echo '?')"

{
  echo "备份时间: $(date '+%Y-%m-%d %H:%M:%S')"
  echo "来源目录: $UD"
  echo "模式: $MODE"
  echo "凭据条数: $CRED_N"
  echo "容器数: $CONT_N"
  echo "--- sha256"
  ( cd "$DEST" && shasum -a 256 credentials.json device.key containers.json 2>/dev/null )
  echo "--- 大小"
  du -sh "$DEST"
} > "$DEST/MANIFEST.txt"

echo "   凭据 $CRED_N 条 · 容器 $CONT_N 个"
cat "$DEST/MANIFEST.txt"

# ---- 滚动清理：只留最近 $KEEP 份 ----
# 注意：BSD head 没有 head -n -N（负数是 GNU 扩展），这里先用 wc 算出要删几份。
COUNT="$(ls -1d "$OUT_ROOT"/state-* 2>/dev/null | wc -l | tr -d ' ')"
if [ "$COUNT" -gt "$KEEP" ]; then
  DROP="$((COUNT - KEEP))"
  ls -1d "$OUT_ROOT"/state-* | sort | head -n "$DROP" | while read -r old; do
    echo "==> 清理旧备份 $(basename "$old")"
    rm -rf "$old"
  done
fi

echo "OK 备份完成：$DEST"
