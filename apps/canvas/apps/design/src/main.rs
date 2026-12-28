#![forbid(unsafe_code)]
// Without this, opening Design.exe also opens a terminal, and closing that quits Design. Commands
// that print belong to `design-mcp.exe` on Windows.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

fn main() {
    #[cfg(not(target_arch = "wasm32"))]
    design::main();
}
