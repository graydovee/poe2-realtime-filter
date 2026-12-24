use std::{env, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-env-changed=POE2RF_ENGINE_JS");

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let engine_path = match env::var_os("POE2RF_ENGINE_JS") {
        Some(path) if !path.is_empty() => PathBuf::from(path),
        _ => manifest_dir.join("../../src-tauri/generated/engine.js"),
    };
    let engine_path = engine_path.canonicalize().unwrap_or_else(|error| {
        panic!(
            "engine.js not found at {} ({error}). Run `npm run build:engine` or set POE2RF_ENGINE_JS.",
            engine_path.display()
        )
    });

    println!("cargo:rerun-if-changed={}", engine_path.display());
    println!("cargo:rustc-env=POE2RF_ENGINE_JS={}", engine_path.display());
}
