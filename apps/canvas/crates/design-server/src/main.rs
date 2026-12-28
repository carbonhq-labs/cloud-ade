//! `design-mcp`: the server on its own, for agents when the window is closed.
//! `design-mcp --stdio` speaks MCP on stdin and stdout instead, for clients that start it.
//! `DESIGN_MCP_ADDR` picks the address (loopback port 4100 in release, 4101 in dev).
//! The database is the one the app uses (`DESIGN_DATA_DIR`, `DESIGN_SQLITE_PATH`, or the OS app-data folder).
//! Packaged macOS and Linux builds run the same server as `design mcp` from the app binary.

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    std::process::exit(design_server::cli_main(std::env::args().skip(1)));
}
