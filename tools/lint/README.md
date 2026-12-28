# Linting Carbon

Run `pnpm lint` at the repo root with the desktop build prerequisites installed.
Install Clippy with `rustup component add clippy` if needed.

| Command | Checks |
| --- | --- |
| `pnpm lint:js` | Oxlint checks JavaScript and TypeScript, including React hooks, promises and tests. |
| `pnpm lint:carbon` | Vitest checks Tauri imports, command registration, agent launches, icon buttons and demo pages. |
| `pnpm lint:rust` | Clippy checks the protocol crate, CLI, headless server and desktop. Pass one or more of `proto`, `cli`, `serve` or `desktop` to narrow the run. |

CI checks JavaScript and Carbon on pull requests. For Rust changes it also runs
Clippy on Linux for the protocol crate, CLI and server, and on macOS for desktop.

## Fixing existing findings

Each row in [baseline.txt](baseline.txt) matches one Oxlint finding by file,
rule and a hash of the message and highlighted source lines. Moving a block
keeps the match. Changing those lines can bring the finding back for review.

Fix new findings first. Run `pnpm lint:js --prune` to remove resolved entries
and include the deletions with your fix. The command can only remove entries.
Rust and the Carbon checks have no baseline.

Oxlint skips the generated canvas converter, the vendored canvas engine in
`apps/canvas` and a vendored demo. The runner wraps
two JavaScript fragments the way Rust does at runtime so Oxlint can parse them.
Node handles promises from test registration. JSX event handlers can be async.
Floating promises inside both still get checked.
