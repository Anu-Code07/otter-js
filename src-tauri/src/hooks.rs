//! Claude Code → PixelPaw bridge.
//!
//! Claude Code runs a `curl` hook on each event that pipes the hook JSON to a tiny
//! localhost server here. We boil each payload down to a small `ClaudeEvent`
//! and hand it to the UI. No screen scraping, no Accessibility permission.

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const PORT: u16 = 47832;
const MARKER: &str = "# pixelpaw";
const EVENTS: [&str; 6] = [
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "Notification",
    "Stop",
    "SessionEnd",
];
const MAX_BODY: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ClaudeEvent {
    pub event: String,
    pub session: String,
    pub mode: Option<String>,
    pub tool: Option<String>,
    pub message: Option<String>,
    pub failed: bool,
}

fn failure_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // "0 failed" is a pass, so only count a non-zero number.
        Regex::new(
            r"(?i:\b[1-9]\d* (failed|failing|errors?)\b)|\bFAILED\b|panicked at|Traceback \(most recent|npm ERR!|error\[E\d+\]|error TS\d+",
        )
        .unwrap()
    })
}

fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// Reduce a raw hook payload to the few fields the pet reacts to.
pub fn parse_event(v: &Value) -> Option<ClaudeEvent> {
    let event = str_field(v, "hook_event_name")?;
    let tool = str_field(v, "tool_name");
    let failed = event == "PostToolUse"
        && tool.as_deref() == Some("Bash")
        && v.get("tool_response").is_some_and(|r| {
            let out = ["stdout", "stderr"]
                .iter()
                .filter_map(|k| r.get(*k).and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            failure_re().is_match(&out)
        });
    Some(ClaudeEvent {
        event,
        session: str_field(v, "session_id").unwrap_or_default(),
        mode: str_field(v, "permission_mode"),
        tool,
        message: str_field(v, "message").map(|m| m.chars().take(140).collect()),
        failed,
    })
}

/// Blocking server loop; run it on its own thread.
pub fn serve(on_event: impl Fn(ClaudeEvent)) {
    let server = match tiny_http::Server::http(("127.0.0.1", PORT)) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[pixelpaw] hook server could not bind 127.0.0.1:{PORT}: {e}");
            return;
        }
    };
    for mut req in server.incoming_requests() {
        let status = match (req.method(), req.url()) {
            (tiny_http::Method::Get, "/health") => 200,
            (tiny_http::Method::Post, "/claude") => {
                let mut body = String::new();
                let _ = req.as_reader().take(MAX_BODY).read_to_string(&mut body);
                match serde_json::from_str::<Value>(&body).ok().as_ref().and_then(parse_event) {
                    Some(ev) => {
                        on_event(ev);
                        200
                    }
                    None => 400,
                }
            }
            _ => 404,
        };
        let _ = req.respond(tiny_http::Response::empty(status));
    }
}

pub fn claude_settings_path() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
        return Some(PathBuf::from(dir).join("settings.json"));
    }
    std::env::home_dir().map(|h| h.join(".claude").join("settings.json"))
}

fn hook_command() -> String {
    format!(
        "curl -s -m 1 --data-binary @- http://127.0.0.1:{PORT}/claude >/dev/null 2>&1 || true {MARKER}"
    )
}

fn is_ours(hook: &Value) -> bool {
    hook.get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains(MARKER))
}

/// Strip our hooks, leaving everything the user configured untouched.
fn remove_ours(settings: &mut Value) {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else {
        return;
    };
    for groups in hooks.values_mut() {
        if let Some(arr) = groups.as_array_mut() {
            for g in arr.iter_mut() {
                if let Some(h) = g.get_mut("hooks").and_then(Value::as_array_mut) {
                    h.retain(|x| !is_ours(x));
                }
            }
            arr.retain(|g| g.get("hooks").and_then(Value::as_array).is_none_or(|h| !h.is_empty()));
        }
    }
    hooks.retain(|_, g| g.as_array().is_none_or(|a| !a.is_empty()));
    if hooks.is_empty() {
        settings.as_object_mut().map(|o| o.remove("hooks"));
    }
}

pub fn has_hooks(settings: &Value) -> bool {
    settings
        .get("hooks")
        .and_then(Value::as_object)
        .is_some_and(|h| {
            h.values().flat_map(|g| g.as_array().into_iter().flatten()).any(|g| {
                g.get("hooks")
                    .and_then(Value::as_array)
                    .is_some_and(|h| h.iter().any(is_ours))
            })
        })
}

pub fn apply_hooks(settings: &mut Value, enabled: bool) {
    remove_ours(settings);
    if !enabled {
        return;
    }
    if !settings.is_object() {
        *settings = json!({});
    }
    let root = settings.as_object_mut().unwrap();
    let hooks = root.entry("hooks").or_insert_with(|| json!({}));
    if !hooks.is_object() {
        *hooks = json!({});
    }
    let hooks = hooks.as_object_mut().unwrap();
    for ev in EVENTS {
        let mut group = json!({ "hooks": [{ "type": "command", "command": hook_command(), "timeout": 2 }] });
        if ev.ends_with("ToolUse") {
            group["matcher"] = json!("*");
        }
        let arr = hooks.entry(ev).or_insert_with(|| json!([]));
        if let Some(a) = arr.as_array_mut() {
            a.push(group);
        }
    }
}

fn read_settings(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(s) if s.trim().is_empty() => Ok(json!({})),
        Ok(s) => serde_json::from_str(&s)
            .map_err(|e| format!("{} is not valid JSON ({e}); not touching it", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e.to_string()),
    }
}

pub fn status() -> bool {
    claude_settings_path()
        .and_then(|p| read_settings(&p).ok())
        .is_some_and(|v| has_hooks(&v))
}

pub fn set_enabled(enabled: bool) -> Result<bool, String> {
    let path = claude_settings_path().ok_or("no home directory")?;
    let mut settings = read_settings(&path)?;
    if has_hooks(&settings) == enabled {
        return Ok(enabled);
    }
    if path.exists() {
        std::fs::copy(&path, path.with_extension("json.pixelpaw.bak")).map_err(|e| e.to_string())?;
    } else if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    apply_hooks(&mut settings, enabled);
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())? + "\n";
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_notification() {
        let ev = parse_event(&json!({
            "hook_event_name": "Notification",
            "session_id": "s1",
            "permission_mode": "default",
            "message": "Claude needs your permission to use Bash"
        }))
        .unwrap();
        assert_eq!(ev.event, "Notification");
        assert_eq!(ev.session, "s1");
        assert!(!ev.failed);
    }

    #[test]
    fn detects_failed_tests_but_not_zero_failed() {
        let fail = json!({"hook_event_name":"PostToolUse","tool_name":"Bash",
            "tool_response":{"stdout":"Tests: 2 failed, 9 passed","stderr":""}});
        let pass = json!({"hook_event_name":"PostToolUse","tool_name":"Bash",
            "tool_response":{"stdout":"test result: ok. 12 passed; 0 failed","stderr":""}});
        let edit = json!({"hook_event_name":"PostToolUse","tool_name":"Edit",
            "tool_response":{"stdout":"3 failed"}});
        assert!(parse_event(&fail).unwrap().failed);
        assert!(!parse_event(&pass).unwrap().failed);
        assert!(!parse_event(&edit).unwrap().failed);
    }

    #[test]
    fn rejects_non_hook_payload() {
        assert!(parse_event(&json!({"foo": 1})).is_none());
    }

    #[test]
    fn install_is_idempotent_and_uninstall_keeps_user_hooks() {
        let user_hook = json!({"type":"command","command":"say done"});
        let mut s = json!({"model":"opus","hooks":{"Stop":[{"hooks":[user_hook.clone()]}]}});
        apply_hooks(&mut s, true);
        apply_hooks(&mut s, true);
        assert!(has_hooks(&s));
        assert_eq!(s["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(s["hooks"]["PreToolUse"][0]["matcher"], "*");

        apply_hooks(&mut s, false);
        assert!(!has_hooks(&s));
        assert_eq!(s["model"], "opus");
        assert_eq!(s["hooks"]["Stop"], json!([{"hooks":[user_hook]}]));
        assert!(s["hooks"].get("PreToolUse").is_none());
    }

    #[test]
    fn uninstall_removes_empty_hooks_object() {
        let mut s = json!({});
        apply_hooks(&mut s, true);
        apply_hooks(&mut s, false);
        assert_eq!(s, json!({}));
    }
}
