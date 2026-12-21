use rusqlite::{params, Connection};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone)]
pub struct MemoryManager {
    connection: Option<Arc<Mutex<Connection>>>,
    unavailable_reason: Option<String>,
}

impl MemoryManager {
    /// Constructs a non-fatal unavailable store (used if all path fallbacks fail).
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            connection: None,
            unavailable_reason: Some(reason.into()),
        }
    }

    /// Opens the app-data database, then `./data/nex_memory.sqlite` if app-data
    /// cannot be resolved or opened. Initialization failures are retained as a
    /// recoverable state so prompt generation can use its immutable baseline.
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        let mut attempts = Vec::new();
        if let Some(dir) = app_data_dir {
            match Self::open_in_dir(&dir) {
                Ok(connection) => return Self::available(connection),
                Err(error) => attempts.push(format!("{}: {error}", dir.display())),
            }
        }

        let fallback = PathBuf::from("./data");
        match Self::open_in_dir(&fallback) {
            Ok(connection) => Self::available(connection),
            Err(error) => {
                attempts.push(format!("{}: {error}", fallback.display()));
                Self {
                    connection: None,
                    unavailable_reason: Some(attempts.join("; ")),
                }
            }
        }
    }

    fn available(connection: Connection) -> Self {
        Self {
            connection: Some(Arc::new(Mutex::new(connection))),
            unavailable_reason: None,
        }
    }

    fn open_in_dir(dir: &Path) -> Result<Connection, String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("create data directory: {e}"))?;
        let path = dir.join("nex_memory.sqlite");
        let connection = Connection::open(&path).map_err(|e| format!("open {}: {e}", path.display()))?;
        connection
            .busy_timeout(Duration::from_millis(2))
            .map_err(|e| format!("configure SQLite timeout: {e}"))?;
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
                 CREATE TABLE IF NOT EXISTS user_facts (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     category TEXT NOT NULL,
                     key TEXT UNIQUE NOT NULL,
                     value TEXT NOT NULL,
                     confidence REAL DEFAULT 1.0,
                     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                 );
                 CREATE TABLE IF NOT EXISTS episodic_memory (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     session_id TEXT NOT NULL,
                     summary TEXT NOT NULL,
                     emotional_state TEXT,
                     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                 );
                 CREATE TABLE IF NOT EXISTS shared_narratives (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     topic TEXT NOT NULL,
                     trigger_context TEXT,
                     last_referenced TIMESTAMP
                 );",
            )
            .map_err(|e| format!("initialize memory schema: {e}"))?;
        Ok(connection)
    }

    fn connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        let connection = self.connection.as_ref().ok_or_else(|| {
            format!(
                "Local memory unavailable{}",
                self.unavailable_reason
                    .as_ref()
                    .map(|reason| format!(": {reason}"))
                    .unwrap_or_default()
            )
        })?;
        connection.try_lock().map_err(|error| match error {
            std::sync::TryLockError::Poisoned(_) => "Local memory lock was poisoned".to_string(),
            std::sync::TryLockError::WouldBlock => "Local memory is busy; retry on a later turn".to_string(),
        })
    }

    pub fn save_fact(&self, category: &str, key: &str, value: &str) -> Result<(), String> {
        let connection = self.connection()?;
        connection
            .execute(
                "INSERT INTO user_facts (category, key, value, confidence, updated_at)
                 VALUES (?1, ?2, ?3, 1.0, CURRENT_TIMESTAMP)
                 ON CONFLICT(key) DO UPDATE SET category=excluded.category,
                     value=excluded.value, confidence=1.0, updated_at=CURRENT_TIMESTAMP",
                params![category, key, value],
            )
            .map(|_| ())
            .map_err(|e| format!("save user fact: {e}"))
    }

    pub fn get_all_facts(&self) -> Result<Vec<(String, String)>, String> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT key, value FROM user_facts ORDER BY updated_at DESC, id DESC")
            .map_err(|e| format!("prepare user facts query: {e}"))?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| format!("query user facts: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("read user facts: {e}"))
    }

    pub fn add_episodic_summary(
        &self,
        session_id: &str,
        summary: &str,
        emotion: &str,
    ) -> Result<(), String> {
        let connection = self.connection()?;
        connection
            .execute(
                "INSERT INTO episodic_memory (session_id, summary, emotional_state)
                 VALUES (?1, ?2, ?3)",
                params![session_id, summary, emotion],
            )
            .map(|_| ())
            .map_err(|e| format!("save episodic summary: {e}"))
    }

    pub fn get_recent_episodes(&self, limit: usize) -> Result<Vec<String>, String> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT summary FROM episodic_memory ORDER BY created_at DESC, id DESC LIMIT ?1")
            .map_err(|e| format!("prepare recent episodes query: {e}"))?;
        let rows = statement
            .query_map([limit.min(100) as i64], |row| row.get(0))
            .map_err(|e| format!("query recent episodes: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("read recent episodes: {e}"))
    }

    pub fn is_available(&self) -> bool {
        self.connection.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn memory() -> (MemoryManager, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "nex-memory-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let manager = MemoryManager::new(Some(dir.clone()));
        (manager, dir)
    }

    #[test]
    fn facts_upsert_and_episode_history_are_persistent() {
        let (memory, dir) = memory();
        assert!(memory.is_available());
        memory.save_fact("profile", "name", "Mina").unwrap();
        memory.save_fact("profile", "name", "Mina S.").unwrap();
        assert_eq!(memory.get_all_facts().unwrap(), vec![("name".into(), "Mina S.".into())]);
        memory.add_episodic_summary("s1", "Went for a walk", "calm").unwrap();
        assert_eq!(memory.get_recent_episodes(3).unwrap(), vec!["Went for a walk"]);
        drop(memory);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_or_unwritable_memory_fails_without_panicking() {
        let unavailable = MemoryManager::unavailable("deliberate test failure");
        assert!(unavailable.save_fact("profile", "x", "y").is_err());
        assert!(unavailable.get_all_facts().is_err());
        assert!(unavailable.get_recent_episodes(3).is_err());
    }

    #[test]
    fn warm_local_queries_stay_within_latency_budget() {
        let (memory, dir) = memory();
        for i in 0..8 {
            memory.save_fact("test", &format!("k{i}"), "v").unwrap();
        }
        let _ = memory.get_all_facts().unwrap();
        let start = Instant::now();
        let _ = memory.get_all_facts().unwrap();
        let _ = memory.get_recent_episodes(3).unwrap();
        assert!(start.elapsed().as_millis() < 5, "warm local memory read exceeded 5ms");
        drop(memory);
        let _ = std::fs::remove_dir_all(dir);
    }
}
