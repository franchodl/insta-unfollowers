#!/usr/bin/env bash
# Build a Chrome Web Store-ready zip of the extension (manual upload).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
OUT="dist/insta-unfollowers-v$VERSION.zip"

# Ensure content.bundle.js is fresh (npm run package already runs build;
# keep this idempotent when package.sh is invoked directly).
node scripts/build-content.mjs

mkdir -p dist
rm -f "$OUT"
# Ship only runtime files. Source content.js stays in the repo for editing;
# the loaded script is content.bundle.js. Privacy policy is hosted separately.
zip -r "$OUT" manifest.json icons src \
  -x '*.DS_Store' \
  -x 'src/content/content.js'
echo "Built $OUT"
