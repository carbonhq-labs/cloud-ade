# Design — Third-Party Licenses

Design is based on [Sheet](https://github.com/DeepanshuMishraa/sheet) 1.7.1, distributed under the [MIT License](LICENSE). Bundled third-party libraries, icons, fonts, shaders, and vendored crates carry their own licenses, summarized below.

## Bundled icon sets and logos

| Asset | Source | License |
| --- | --- | --- |
| **Hugeicons** (6,990 icons) | `crates/design-icons/data/` | [MIT License](crates/design-icons/data/LICENSE-hugeicons.md) |
| **Lucide** (2,100 icons) | `crates/design-icons/data/` | [ISC License](crates/design-icons/data/LICENSE-lucide) |
| **Phosphor** (1,512 icons, six weights) | `crates/design-icons/data/` | [MIT License](crates/design-icons/data/LICENSE-phosphor) |
| **Agent brand logos** (Claude Code, Codex, Grok Build, GitHub Copilot, OpenCode, Antigravity, Pi) | [Lobe Icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg` 1.106.0) — see [icons/agents/README.md](apps/design/icons/agents/README.md) | [LICENSE-LobeHub](apps/design/icons/agents/LICENSE-LobeHub) |
| **Prime Agent icon** | Prime Intellect's [website logo](https://www.primeintellect.ai/backgrounds/refactor/logo.svg) — see [icons/agents/README.md](apps/design/icons/agents/README.md) | Prime Intellect's trademark; used to identify the agent |
| **VS Code icon** | [Devicon v2.17.0](https://github.com/devicons/devicon) — see [icons/agents/README.md](apps/design/icons/agents/README.md) | [LICENSE-Devicon](apps/design/icons/agents/LICENSE-Devicon) |

## UI kits and Three.js

| Asset | Location | License |
| --- | --- | --- |
| **shadcn/ui** components, and the packages in the kit runtime (Tailwind CSS, Sucrase, clsx, tailwind-merge, tailwind-variants, class-variance-authority) | `crates/design-kits/` | [License texts](crates/design-kits/LICENSE-bundled.txt) |
| **Three.js** r180 | `crates/design-kits/src/three.js` | [MIT](crates/design-kits/LICENSE-bundled.txt) |
| **QuickJS** ([quickjs-ng](https://github.com/quickjs-ng/quickjs)), which runs kits and scene builders | Built in through the `rquickjs` crate | MIT |

## Shaders and fonts

| Asset | Location | License |
| --- | --- | --- |
| **Paper Shaders** (30 GLSL shaders) | `crates/design-shaders/data/` | [Apache License 2.0](crates/design-shaders/data/LICENSE-paper-shaders) |
| **Stack Sans** (bundled desktop font) | `apps/design/fonts/` | [SIL Open Font License 1.1](apps/design/fonts/OFL.txt) |
| **Canvas fonts** (listed below) | `crates/design-render/fonts/` | [Copyright notices and SIL Open Font License 1.1](crates/design-render/fonts/OFL.txt) |
| **Allo Interface** (web editor; Allo Variable subset, renamed, roundness axis fixed) | `crates/design-server/web/allo-interface.ttf.gz` | [allo-license.txt](notices/allo-license.txt) |

The renderer bundles Allo Variable, Archivo, DM Sans, Fira Code, Geist, Geist Mono,
[IBM Plex Mono](https://github.com/google/fonts/tree/main/ofl/ibmplexmono),
IBM Plex Sans, [Inter](https://github.com/rsms/inter), JetBrains Mono, Lora,
Manrope, Outfit, Paper Mono, Playfair Display, Roboto Mono, Space Grotesk,
[Space Mono](https://github.com/google/fonts/tree/main/ofl/spacemono) and Spline Sans Mono.
Most `-latin.ttf` files are Latin subsets converted from WOFF2. The five
legacy filenames for IBM Plex Mono Bold, IBM Plex Sans, Lora, Playfair
Display and Space Mono Bold contain the full, unmodified TTFs from
[Google Fonts](https://github.com/google/fonts/tree/main/ofl). This preserves
the original files for the families with reserved font names.

`design-canvas-sans.ttf` is the bundled `inter-latin.ttf` 4.001 with a private
family name for design text, so Rune’s static interface fonts do not shadow
the variable face. Only name records 1, 3, 4 and 6 and the checksum were
changed (fontTools 4.69.1); glyphs, metrics and axes are identical. The Plex
Mono Regular and Medium and Space Mono Regular files are unmodified upstream
TTFs. Family names in saved and exported CSS are unchanged.

## Key open-source dependencies and vendored crates

- **[Rune](https://github.com/anomalyco/rune)** — Native Rust UI framework and GPU renderer powering the desktop app (including patched `vendor/rune-fx`). See the [MIT license](notices/LICENSE-rune) and the [BSD notice for `rune-text` path stroking](notices/LICENSE-rune-text).
- **[Taffy](https://github.com/DioxusLabs/taffy)** — Flexbox, grid, and block layout engine.
- **[grafta-figfile](vendor/grafta-figfile/LICENSE)** — Vendored patched `.fig` file decoder (`vendor/grafta-figfile`).
- **SQLite (`rusqlite`)**, **`wgpu`**, and **`naga`** — Local storage and cross-platform GPU rendering / shader translation.
