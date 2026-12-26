#!/usr/bin/env bash
set -euo pipefail

# Tauri compresses the whole AppImage, then repack-appimage.sh changes the
# folder and compresses it again. This stands in for the plugin Tauri calls,
# so only the repack compresses. The real plugin goes to "$1" for the repack.
real=$1
curl -fsSL --retry 5 --retry-all-errors -o "$real" \
  "https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-$(uname -m).AppImage"
chmod 755 "$real"

# Tauri keeps a plugin already in its cache rather than downloading one.
tools="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
mkdir -p "$tools"
cat > "$tools/linuxdeploy-plugin-appimage.AppImage" <<'PLUGIN'
#!/bin/sh
case "$1" in
  --plugin-api-version) echo 0 ;;
  --plugin-type) echo output ;;
  *) : > "$OUTPUT" ;;
esac
PLUGIN
chmod 755 "$tools/linuxdeploy-plugin-appimage.AppImage"
