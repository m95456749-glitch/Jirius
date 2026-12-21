use super::MemoryManager;
use tauri::State;

#[tauri::command]
pub fn store_user_fact(
    memory: State<'_, MemoryManager>,
    category: String,
    key: String,
    value: String,
) -> Result<(), String> {
    memory.save_fact(&category, &key, &value)
}

#[tauri::command]
pub fn save_session_summary(
    memory: State<'_, MemoryManager>,
    summary: String,
    emotion: String,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static SESSION_SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    let session_id = format!(
        "session-{timestamp}-{}",
        SESSION_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    );
    memory.add_episodic_summary(&session_id, &summary, &emotion)
}
