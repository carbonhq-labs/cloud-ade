fn main() {
    // `analytics.rs` reads this through `option_env!`, which is resolved at
    // compile time — without the declaration, a key exported after the first
    // build stays baked in as absent until something else forces a rebuild.
    println!("cargo:rerun-if-env-changed=POSTHOG_KEY");
    println!("cargo:rerun-if-env-changed=POSTHOG_HOST");

    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("-windows-msvc")) {
        // The server's top-level future also runs on the main thread.
        println!("cargo:rustc-link-arg-bins=/STACK:8388608");
        // Both binaries must start before the verified browser runtime is on disk.
        #[cfg(feature = "cef")]
        println!("cargo:rustc-link-arg-bins=/DELAYLOAD:libcef.dll");
    }
    #[cfg(all(feature = "cef", target_os = "linux"))]
    {
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN/../lib/carbon/cef");
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN");
    }

    #[cfg(target_os = "macos")]
    simulator_engine();

    #[cfg(feature = "desktop")]
    tauri_build::build()
}

/// The iOS simulator's engine: Objective-C, since all of it is Apple's own
/// classes called by name. See src/simulator/native/.
#[cfg(target_os = "macos")]
fn simulator_engine() {
    const DIR: &str = "src/simulator/native";
    println!("cargo:rerun-if-changed={DIR}");
    cc::Build::new()
        .files(["engine.m", "input.m", "screen.m", "tree.m"].map(|file| format!("{DIR}/{file}")))
        .flag("-fobjc-arc")
        .compile("carbon_simulator_engine");
    for framework in ["CoreGraphics", "CoreMedia", "CoreVideo", "Foundation", "IOSurface", "ImageIO", "VideoToolbox"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
