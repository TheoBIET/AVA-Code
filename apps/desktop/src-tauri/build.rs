fn main() {
    tauri_build::build();
    wsl_server();
}

/// Windows: AVA's server for WSL (`apps/wsl-server`, built for Linux) inside the app, when it was built first
/// (`pnpm build:wsl-server`, the release does it): `resources/wsl/ava-wsl-server`, or `AVA_WSL_SERVER_BINARY`.
/// Without it AVA runs each program through `wsl.exe` as before.
fn wsl_server() {
    println!("cargo::rustc-check-cfg=cfg(ava_wsl_server)");
    println!("cargo::rerun-if-env-changed=AVA_WSL_SERVER_BINARY");
    println!("cargo::rerun-if-changed=resources/wsl/ava-wsl-server");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let path = std::env::var_os("AVA_WSL_SERVER_BINARY")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::Path::new("resources/wsl/ava-wsl-server").to_owned());
    if let Ok(path) = std::fs::canonicalize(path)
        && path.is_file()
    {
        println!("cargo::rustc-cfg=ava_wsl_server");
        println!("cargo::rustc-env=AVA_WSL_SERVER_PATH={}", path.display());
    }
}
