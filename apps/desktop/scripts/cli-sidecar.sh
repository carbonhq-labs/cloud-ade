#!/bin/sh
# Builds the two programs Tauri's `externalBin` (tauri.cli.conf.json) ships beside
# the app in Contents/MacOS: the `carbon` CLI as carbon-cli, which the app copies to
# ~/.local/bin/carbon on launch (cli.rs), and the canvas editor carbon-canvas, which
# the server starts (canvas_host.rs).
#
#   cli-sidecar.sh <out-dir>
#
# Named for the triple, which is how the bundler finds them. Named carbon-cli, not
# carbon: the app's own executable holds that name in Contents/MacOS. Signed by
# the bundler, which signs what it copies itself.
set -e
[ -n "$1" ] || { echo "usage: $0 <out-dir>" >&2; exit 1; }
mkdir -p "$1"
OUT=$(cd "$1" && pwd)
cd "$(dirname "$0")/../../cli"

TARGET=aarch64-apple-darwin
cargo build --release --locked --target "$TARGET"
cp "target/$TARGET/release/carbon" "$OUT/carbon-cli-$TARGET"

cd ../canvas
bash scripts/rune.sh
cargo build --release --locked --target "$TARGET" -p carbon-canvas
cp "target/$TARGET/release/carbon-canvas" "$OUT/carbon-canvas-$TARGET"
