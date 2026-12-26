#!/usr/bin/env bash
# Waits for the Intel slice another runner is building, then lays both out
# where `tauri bundle --target universal-apple-darwin` looks for them. The
# helper stays per-arch: cef-helpers.sh joins and signs that one.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri/target"
run="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

slice=$(mktemp -d)
for _ in $(seq 180); do
  gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" --name mac-x86_64 --dir "$slice" 2>/dev/null && break
  state=$(gh api "$run/jobs?per_page=100" --jq '.jobs[] | select(.name == "intel") | .conclusion' || true)
  case "$state" in failure | cancelled | timed_out) echo "the Intel build ended in $state" >&2; exit 1 ;; esac
  sleep 20
done
test -f "$slice/x86_64-apple-darwin/release/carbon"
cp -R "$slice"/ .
# Artifacts drop the executable bit.
chmod +x x86_64-apple-darwin/release/carbon x86_64-apple-darwin/release/carbon-helper cli/carbon-cli-x86_64-apple-darwin

mkdir -p universal-apple-darwin/release
lipo -create -output universal-apple-darwin/release/carbon \
  aarch64-apple-darwin/release/carbon x86_64-apple-darwin/release/carbon
lipo -create -output cli/carbon-cli-universal-apple-darwin \
  cli/carbon-cli-aarch64-apple-darwin cli/carbon-cli-x86_64-apple-darwin
lipo universal-apple-darwin/release/carbon -verify_arch arm64 x86_64
