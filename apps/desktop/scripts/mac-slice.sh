#!/bin/sh
# One architecture of the Mac release: the CLI, then the app and its helper.
# The flags are the bundler's own (release.yml), since the config overlays are
# compiled in and a different set would rebuild the cached tree.
#
#   mac-slice.sh <triple>
set -e
[ -n "$1" ] || { echo "usage: $0 <triple>" >&2; exit 1; }
cd "$(dirname "$0")/.."
scripts/cli-sidecar.sh src-tauri/target/cli "$1"
pnpm tauri build --no-bundle --ci --target "$1" --features cef \
  --config src-tauri/tauri.cef.conf.json --config src-tauri/tauri.cli.conf.json
