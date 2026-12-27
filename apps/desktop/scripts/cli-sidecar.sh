#!/bin/sh
# Builds the `carbon` CLI for Tauri's `externalBin` (tauri.cli.conf.json), which
# ships it in the bundle as Contents/MacOS/carbon-cli. The app copies it to
# ~/.local/bin/carbon on launch (cli.rs).
#
#   cli-sidecar.sh <out-dir>
#
# Named for the triple, which is how the bundler finds it. Named carbon-cli, not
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
