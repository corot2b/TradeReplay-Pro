use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;

pub struct WorkspaceStore {
    dir: PathBuf,
    lock: Mutex<()>,
}

fn valid(snapshot: &Value) -> bool {
    snapshot["version"] == 1
        && snapshot["updatedAt"].as_u64().is_some()
        && snapshot["entries"].as_object().is_some_and(|entries| {
            entries.iter().all(|(key, value)| key.starts_with("tradereplay.") && value.is_string())
        })
}

impl WorkspaceStore {
    pub fn new(app_data: PathBuf) -> Self {
        Self { dir: app_data.join("storage"), lock: Mutex::new(()) }
    }

    pub fn read(&self) -> Result<Option<Value>, String> {
        let _guard = self.lock.lock().map_err(|e| e.to_string())?;
        let mut found = false;
        for name in ["workspace.json", "workspace.previous.json"] {
            match std::fs::read(self.dir.join(name)) {
                Ok(bytes) => {
                    found = true;
                    if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                        if valid(&value) { return Ok(Some(value)); }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        if found { Err("Saved workspace and recovery copy are unreadable".into()) } else { Ok(None) }
    }

    pub fn write(&self, snapshot: Value) -> Result<(), String> {
        use std::io::Write;
        if !valid(&snapshot) { return Err("Invalid workspace snapshot".into()); }
        let bytes = serde_json::to_vec(&snapshot).map_err(|e| e.to_string())?;
        if bytes.len() > 32 * 1024 * 1024 { return Err("Workspace exceeds 32 MB".into()); }
        let _guard = self.lock.lock().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let file = self.dir.join("workspace.json");
        let temp = self.dir.join("workspace.tmp");
        let mut output = std::fs::File::create(&temp).map_err(|e| e.to_string())?;
        output.write_all(&bytes).and_then(|_| output.sync_all()).map_err(|e| e.to_string())?;
        if let Ok(previous) = std::fs::read(&file) {
            if serde_json::from_slice::<Value>(&previous).is_ok_and(|v| valid(&v)) {
                let recovery = self.dir.join("workspace.previous.tmp");
                std::fs::write(&recovery, previous).map_err(|e| e.to_string())?;
                std::fs::rename(recovery, self.dir.join("workspace.previous.json")).map_err(|e| e.to_string())?;
            }
        }
        std::fs::rename(temp, file).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn restores_workspace_and_recovers_previous_save() {
        let dir = std::env::temp_dir().join(format!("tr-workspace-{}", rand::random::<u64>()));
        let store = WorkspaceStore::new(dir.clone());
        assert!(store.read().unwrap().is_none());
        let first = json!({"version":1,"updatedAt":1,"entries":{"tradereplay.sessions":"[{\"id\":\"gold\"}]"}});
        let second = json!({"version":1,"updatedAt":2,"entries":{"tradereplay.sessions":"[]"}});
        store.write(first.clone()).unwrap();
        store.write(second.clone()).unwrap();
        assert_eq!(store.read().unwrap(), Some(second));
        std::fs::write(dir.join("storage/workspace.json"), b"interrupted").unwrap();
        assert_eq!(store.read().unwrap(), Some(first));
        assert!(store.write(json!({"version":1,"updatedAt":3,"entries":{"outside":"bad"}})).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
