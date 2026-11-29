//! Count today's Claude Code tokens from the transcripts it already keeps on disk.
//! Counted: input + output + cache writes. Cache reads are left out, since they'd
//! dwarf everything else and make every otter an absolute unit by 10am.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

type CacheKey = (SystemTime, u64, i64);
static CACHE: Mutex<Option<HashMap<PathBuf, (CacheKey, u64)>>> = Mutex::new(None);

pub fn projects_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
        return Some(PathBuf::from(dir).join("projects"));
    }
    std::env::home_dir().map(|h| h.join(".claude").join("projects"))
}

fn ts_ms(v: &Value) -> Option<i64> {
    let s = v.get("timestamp")?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

/// Tokens in one transcript's text at or after `since_ms`, each message counted once.
pub fn count_text(text: &str, since_ms: i64) -> u64 {
    let mut seen = HashSet::new();
    let mut total = 0;
    for line in text.lines().filter(|l| l.contains("\"usage\"")) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if ts_ms(&v).is_none_or(|t| t < since_ms) {
            continue;
        }
        let Some(msg) = v.get("message") else { continue };
        if let Some(id) = msg.get("id").and_then(Value::as_str) {
            if !seen.insert(id.to_owned()) {
                continue;
            }
        }
        let Some(u) = msg.get("usage") else { continue };
        total += ["input_tokens", "output_tokens", "cache_creation_input_tokens"]
            .iter()
            .filter_map(|k| u.get(*k).and_then(Value::as_u64))
            .sum::<u64>();
    }
    total
}

fn walk(dir: &Path, depth: u8, since: SystemTime, out: &mut Vec<(PathBuf, std::fs::Metadata)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let path = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() && depth > 0 {
            walk(&path, depth - 1, since, out);
        } else if path.extension().is_some_and(|x| x == "jsonl")
            && meta.modified().is_ok_and(|m| m >= since)
        {
            out.push((path, meta));
        }
    }
}

pub fn tokens_since(since_ms: i64) -> u64 {
    let Some(root) = projects_dir() else { return 0 };
    let since = SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(since_ms.max(0) as u64);
    let mut files = Vec::new();
    walk(&root, 4, since, &mut files);

    let mut guard = CACHE.lock().unwrap();
    let cache = guard.get_or_insert_with(HashMap::new);
    let mut total = 0;
    for (path, meta) in files {
        let key = (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len(), since_ms);
        let n = match cache.get(&path) {
            Some((k, n)) if *k == key => *n,
            _ => {
                let n = std::fs::read_to_string(&path).map(|t| count_text(&t, since_ms)).unwrap_or(0);
                cache.insert(path, (key, n));
                n
            }
        };
        total += n;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_today_once_per_message_without_cache_reads() {
        let text = r#"{"timestamp":"2026-11-29T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10,"output_tokens":5,"cache_creation_input_tokens":100,"cache_read_input_tokens":99999}}}
{"timestamp":"2026-11-29T10:00:01Z","message":{"id":"a","usage":{"input_tokens":10,"output_tokens":5,"cache_creation_input_tokens":100}}}
{"timestamp":"2026-11-28T10:00:00Z","message":{"id":"old","usage":{"input_tokens":1000}}}
{"timestamp":"2026-11-29T11:00:00Z","message":{"id":"b","usage":{"input_tokens":1,"output_tokens":2}}}
not json "usage"
{"type":"user","message":{"content":"hi"}}"#;
        let since = chrono::DateTime::parse_from_rfc3339("2026-11-29T00:00:00Z").unwrap().timestamp_millis();
        assert_eq!(count_text(text, since), 115 + 3);
    }
}
