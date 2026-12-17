#!/usr/bin/env bash
# Same packaging as New-SignalCentralRelease.ps1, for Linux/macOS testing.
# Usage: tools/make-signalcentral-release.sh 1.0.3 "notes" [outdir]
set -euo pipefail
VERSION="$1"; NOTES="${2:-}"; ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="${3:-$ROOT/sample-releases}"
APP="$ROOT/SuTing/SignalCentralPortal"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Version must be x.y.z"; exit 1; }
cd "$APP"
[ -f node_modules/vite/package.json ] || npm ci --no-audit --no-fund
VITE_APP_VERSION="$VERSION" npm run build
STAGE="$(mktemp -d)"
for f in *.mjs *.ps1 package.json package-lock.json; do case "$f" in *.test.mjs) ;; *) cp "$f" "$STAGE/";; esac; done
cp -r dist "$STAGE/dist"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
node -e 'const [v,n]=process.argv.slice(1);console.log(JSON.stringify({version:v,entry:"server.mjs",builtAt:new Date().toISOString(),builtOn:require("os").hostname(),notes:n},null,2))' "$VERSION" "$NOTES" > "$STAGE/version.json"
mkdir -p "$OUT"
(cd "$STAGE" && zip -qr "$OUT/signalcentral-$VERSION.zip.partial.zip" .)
mv "$OUT/signalcentral-$VERSION.zip.partial.zip" "$OUT/signalcentral-$VERSION.zip"
echo "Created $OUT/signalcentral-$VERSION.zip (staging folder $STAGE can be deleted)"
