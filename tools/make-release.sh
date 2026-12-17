#!/usr/bin/env bash
# 与 New-Release.ps1 相同的打包逻辑（Linux/macOS 用；仓库里的 sample-releases 就是用它生成的）
# 用法: tools/make-release.sh 1.0.3 "说明" [输出目录]
set -euo pipefail
VERSION="$1"; NOTES="${2:-}"; ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="${3:-$ROOT/sample-releases}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "版本号格式应为 x.y.z"; exit 1; }
cd "$ROOT/app/client"
[ -f node_modules/vite/package.json ] || npm ci
VITE_APP_VERSION="$VERSION" npm run build
STAGE="$(mktemp -d)"
cp -r "$ROOT/app/server" "$STAGE/server"; cp -r "$ROOT/app/client/dist" "$STAGE/client"
node -e 'const [v,n]=process.argv.slice(1);console.log(JSON.stringify({version:v,builtAt:new Date().toISOString(),builtOn:require("os").hostname(),notes:n},null,2))' "$VERSION" "$NOTES" > "$STAGE/version.json"
mkdir -p "$OUT"
(cd "$STAGE" && zip -qr "$OUT/webapp-$VERSION.zip.partial.zip" .)
mv "$OUT/webapp-$VERSION.zip.partial.zip" "$OUT/webapp-$VERSION.zip"
echo "已生成发布包: $OUT/webapp-$VERSION.zip  (临时目录 $STAGE 可手动删除)"
