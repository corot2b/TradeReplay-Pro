use std::path::PathBuf;
use tradereplay_engine::start_server;

#[tokio::main]
async fn main() {
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(5173);

    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let root_dir = if cwd.join("public").is_dir() {
        cwd.clone()
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .unwrap_or(&cwd)
            .to_path_buf()
    };
    let public_dir = root_dir.join("public");
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    let data_dir = std::env::var("TRADEREPLAY_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(home).join(".tradereplay"));

    let handle = start_server(&host, port, Some(&root_dir), Some(&public_dir), Some(&data_dir))
        .await
        .expect("Failed to start TradeReplay Pro Rust Engine");

    let display_host = if host == "0.0.0.0" { "localhost" } else { &host };
    println!(
        "TradeReplay Pro (Rust Engine) running at http://{display_host}:{}",
        handle.port
    );

    tokio::signal::ctrl_c().await.ok();
}
