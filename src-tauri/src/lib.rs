use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tradereplay_engine::{start_server, ServerHandle};
use tradereplay_engine::workspace::WorkspaceStore;
use serde_json::Value;

struct EngineState {
    url: String,
    handle: Mutex<Option<ServerHandle>>,
    runtime: Mutex<Option<tokio::runtime::Runtime>>,
    workspace: WorkspaceStore,
}

#[tauri::command]
fn get_server_url(state: tauri::State<'_, EngineState>) -> String {
    state.url.clone()
}

#[tauri::command]
fn load_workspace(state: tauri::State<'_, EngineState>) -> Result<Option<Value>, String> {
    state.workspace.read()
}

#[tauri::command]
fn save_workspace(state: tauri::State<'_, EngineState>, snapshot: Value) -> Result<(), String> {
    state.workspace.write(snapshot)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("Failed to create Tokio runtime for TradeReplay Rust Engine");

    let mut builder = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_server_url, load_workspace, save_workspace]);

    let rt_slot = Mutex::new(Some(rt));
    builder = builder.setup(move |app| {
        let rt = rt_slot
            .lock()
            .unwrap()
            .take()
            .expect("Tokio runtime already initialized");

        let app_data_dir: PathBuf = app.path().app_data_dir().unwrap_or_else(|_| {
            let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
            PathBuf::from(home).join(".tradereplay")
        });
        let _ = std::fs::create_dir_all(&app_data_dir);

        let resource_dir = app.path().resource_dir().ok();
        let handle = rt
            .block_on(start_server(
                "127.0.0.1",
                5173,
                resource_dir.as_deref(),
                None,
                Some(&app_data_dir),
            ))
            .expect("Failed to start embedded TradeReplay Rust Engine");

        let server_url = format!("http://127.0.0.1:{}", handle.port);
        let init_script = format!(
            "window.__TRADEREPLAY_API__ = '{server_url}'; window.__TRADEREPLAY_DESKTOP_VIEW__ = {};",
            cfg!(target_os = "android")
        );

        app.manage(EngineState {
            workspace: WorkspaceStore::new(app_data_dir),
            url: server_url,
            handle: Mutex::new(Some(handle)),
            runtime: Mutex::new(Some(rt)),
        });

        let mut win_builder =
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .initialization_script(&init_script);
        #[cfg(not(mobile))]
        {
            win_builder = win_builder
                .title("TradeReplay Pro")
                .inner_size(1440.0, 900.0);
        }
        let _ = win_builder.build()?;
        Ok(())
    });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building TradeReplay Pro Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<EngineState>() {
                if let Ok(mut guard) = state.handle.lock() {
                    if let Some(mut h) = guard.take() {
                        h.shutdown();
                    }
                }
                if let Ok(mut r) = state.runtime.lock() {
                    if let Some(rt) = r.take() {
                        rt.shutdown_background();
                    }
                }
            }
        }
    });
}
