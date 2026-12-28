#!/usr/bin/env bash
# Checks out the Rune commit this workspace builds on into .rune, without its history.
set -euo pipefail
cd "$(dirname "$0")/.."
rev=$(sed -n 's/^rune = .*rev = "\([0-9a-f]*\)".*/\1/p' Cargo.toml)
[[ "$(git -C .rune rev-parse HEAD 2>/dev/null || true)" == "$rev" && "$(git -C .rune rev-parse --show-toplevel)" == "$PWD/.rune" ]] && exit 0
rm -rf .rune
git init -q .rune
git -C .rune fetch -q --depth 1 https://github.com/anomalyco/rune "$rev"
git -C .rune checkout -q FETCH_HEAD
