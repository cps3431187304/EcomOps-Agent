#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo
echo "  运策 · 电商运营智能体"
echo "  ----------------------------------------"

if ! command -v node >/dev/null 2>&1; then
  echo "  [错误] 未检测到 Node.js，请先安装 Node 18 或更高版本：https://nodejs.org/"
  exit 1
fi

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo "  已生成 .env（默认离线模式，可直接使用）"
fi

echo "  启动后访问 http://127.0.0.1:8787 ，Ctrl+C 停止"
echo
node src/server.js
