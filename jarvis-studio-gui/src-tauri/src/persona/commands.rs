use crate::{memory::MemoryManager, persona};
use tauri::State;

#[tauri::command]
pub fn get_persona_config() -> Result<serde_json::Value, String> {
    serde_json::to_value(persona::persona_config()?)
        .map_err(|error| format!("serialize persona configuration: {error}"))
}

#[tauri::command]
pub fn get_enriched_system_prompt(memory: State<'_, MemoryManager>) -> Result<String, String> {
    // Storage/query failures are intentionally handled by the prompt builder: callers
    // always receive the embedded baseline persona even if local memory is unavailable.
    Ok(persona::prompt_builder::build_enriched_system_prompt(&memory))
}
