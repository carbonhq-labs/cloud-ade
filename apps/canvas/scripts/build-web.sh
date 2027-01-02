#!/usr/bin/env bash
set -euo pipefail
# Builds the browser editor into crates/design-server/web. With --check, only typechecks it.
cd "$(dirname "$0")/.."
bash scripts/rune.sh
esbuild=$(ls -d ../../node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild | head -1)

# Every setting that shapes the program is here, since CI sets faster ones for the desktop app.
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_OPT_LEVEL=s CARGO_PROFILE_RELEASE_STRIP=none CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
target=wasm32-unknown-unknown
cargo fetch --locked --target $target
# The editor compiles SQLite and tree-sitter from C, which have no libc in a page. The parser
# brings the few headers it needs; clang has the rest.
registry=${CARGO_HOME:-$HOME/.cargo}/registry/src
version=$(cargo metadata --locked --format-version 1 | python3 -c 'import json,sys; print(next(p["version"] for p in json.load(sys.stdin)["packages"] if p["name"] == "tree-sitter-language"))')
headers=$(ls -d "$registry"/*/tree-sitter-language-"$version"/wasm/include | head -1)
export CFLAGS_wasm32_unknown_unknown="-ffreestanding -include stddef.h -idirafter $headers"
# Apple's ar drops wasm objects without a word and leaves an empty library, so use Rust's.
export AR_wasm32_unknown_unknown=$(ls "$(rustc --print sysroot)"/lib/rustlib/*/bin/llvm-ar 2>/dev/null | head -1)
[[ -n "$AR_wasm32_unknown_unknown" ]] || { echo "Run \`rustup component add llvm-tools\` first" >&2; exit 1; }

if [[ "${1:-}" == --check ]]; then
  exec cargo check --locked -p design-web-editor --target $target
fi

out=crates/design-server/web
work=$(mktemp -d crates/design-server/.web.XXXXXXXX)
trap 'rm -rf "$work"' EXIT

cargo build --locked --release -p design-web-editor --target $target
wasm-bindgen --target web --no-typescript --remove-name-section --remove-producers-section --out-dir "$work/app" --out-name app \
  "${CARGO_TARGET_DIR:-target}/$target/release/design_web_editor.wasm"
cp apps/web-editor/boot.js apps/web-editor/people.js "$work/app/"
"$esbuild" "$work/app/boot.js" --bundle --format=esm --minify --log-override:duplicate-object-key=silent --outfile="$work/app.js"
# Brotli at its best makes the program about a fifth smaller than gzip does.
node -e '
const { brotliCompressSync, constants: c } = require("zlib"), fs = require("fs"), [from, to] = process.argv.slice(-2)
const raw = fs.readFileSync(from)
fs.writeFileSync(to, brotliCompressSync(raw, { params: { [c.BROTLI_PARAM_QUALITY]: 11, [c.BROTLI_PARAM_LGWIN]: 24, [c.BROTLI_PARAM_SIZE_HINT]: raw.length } }))
' "$work/app/app_bg.wasm" "$work/app.wasm.br"
gzip -9nc "$work/app.js" > "$work/app.js.gz"
python3 - "$work" "$out" <<'PY'
import hashlib, pathlib, shutil, sys
work, out = map(pathlib.Path, sys.argv[1:])
names = ['app.js.gz', 'app.wasm.br', 'index.html']
build = hashlib.sha256()
for name in names[:2]:
    build.update((work / name).read_bytes())
page = pathlib.Path('apps/web-editor/index.html').read_text()
(work / 'index.html').write_text(page.replace('BUILD_ID', build.hexdigest()[:16])
    .replace('PROGRAM_BYTES', str((work / 'app/app_bg.wasm').stat().st_size)))

out.mkdir(exist_ok=True)
published = []
try:
    for name in names:
        dest, backup = out / name, work / (name + '.old')
        if dest.exists():
            shutil.copy2(dest, backup)
        (work / name).replace(dest)
        published.append((dest, backup))
except BaseException:
    for dest, backup in reversed(published):
        if backup.exists():
            backup.replace(dest)
        else:
            dest.unlink()
    raise
PY
wc -c "$out"/*.gz "$out"/*.br
