#!/usr/bin/env bash
# 传动比编辑台 · 独立图形入口启动脚本（Linux / macOS）
# 用法： ./start.sh [端口]   （默认 8123，可用 PORT=xxxx ./start.sh）
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-${1:-8123}}"
URL="http://localhost:${PORT}/index.html"
BENCH_URL="http://localhost:${PORT}/index.html#bench"

echo ""
echo "  ================================================"
echo "   传动比编辑台 · 五挡齿轮组 + 赛道试车台"
echo "  ================================================"
echo "   五挡齿轮组场景 : ${URL}#gearbox"
echo "   赛道试车台场景 : ${BENCH_URL}"
echo "   也可直接打开   : bench.html"
echo "   核对脚本       : node tools/verify.mjs"
echo "   按 Ctrl+C 停止服务"
echo ""

open_browser() {
  sleep 1.2
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "${URL}#gearbox" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then open "${URL}#gearbox" >/dev/null 2>&1 || true
  fi
}
open_browser &

if command -v python3 >/dev/null 2>&1; then
  exec python3 -m http.server "${PORT}" --bind 127.0.0.1
elif command -v node >/dev/null 2>&1; then
  exec node tools/serve.mjs --port "${PORT}"
else
  echo "错误：需要 python3 或 node 来启动静态服务。" >&2
  exit 1
fi
