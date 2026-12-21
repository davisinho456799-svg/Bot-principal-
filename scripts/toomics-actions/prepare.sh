#!/usr/bin/env bash
set -euo pipefail
dest="${RUNNER_TEMP:?}/toomics-probe"
mkdir -p "$dest/scripts/toomics-actions" "$dest/artifacts/api-server/src"
cp scripts/toomics-actions/package*.json "$dest/"
cp scripts/toomics-actions/*.mjs "$dest/scripts/toomics-actions/"
cp -r artifacts/api-server/src/{lib,services} "$dest/artifacts/api-server/src/"
cd "$dest"
npm ci --ignore-scripts --no-audit --no-fund
