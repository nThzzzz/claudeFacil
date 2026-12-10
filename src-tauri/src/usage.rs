//! Soma o uso do Claude Code a partir das conversas salvas em `~/.claude/projects`.
//!
//! Cada resposta do Claude fica gravada com um campo `usage` (tokens). A mesma
//! resposta pode aparecer em várias linhas (uma por bloco de conteúdo), então
//! contamos cada par (message.id, requestId) uma vez só.

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageData {
    pub models: Vec<String>,
    pub folders: Vec<String>,
    /// Uma linha por resposta: [quando (ms), modelo, pasta, conversa,
    /// entrada, saída, leitura de cache, escrita de cache 5min, escrita de cache 1h]
    /// (modelo/pasta/conversa são índices nas listas acima).
    pub rows: Vec<[u64; 9]>,
}

#[derive(Default)]
struct Interner {
    list: Vec<String>,
    index: HashMap<String, u64>,
}

impl Interner {
    fn id(&mut self, s: &str) -> u64 {
        if let Some(&i) = self.index.get(s) {
            return i;
        }
        let i = self.list.len() as u64;
        self.list.push(s.to_string());
        self.index.insert(s.to_string(), i);
        i
    }
}

#[tauri::command(async)]
pub fn usage_stats(since_ms: u64) -> UsageData {
    let Some(root) = crate::sessions::claude_dir().map(|d| d.join("projects")) else {
        return UsageData::default();
    };
    let mut files = Vec::new();
    collect_jsonl(&root, 0, since_ms, &mut files);

    let mut seen = HashSet::new();
    let (mut models, mut folders, mut sessions) = (Interner::default(), Interner::default(), Interner::default());
    let mut rows = Vec::new();

    for file in files {
        let Ok(f) = File::open(&file) else { continue };
        for line in BufReader::new(f).lines() {
            let Ok(line) = line else { continue };
            if !line.contains("\"usage\"") || !line.contains("\"assistant\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v["type"] != "assistant" {
                continue;
            }
            let msg = &v["message"];
            let usage = &msg["usage"];
            let model = msg["model"].as_str().unwrap_or("");
            if usage.is_null() || model.is_empty() || model.starts_with('<') {
                continue; // mensagens "sintéticas" do Claude Code não gastam nada
            }
            let Some(ts) = v["timestamp"].as_str().and_then(parse_iso_ms) else { continue };
            if ts < since_ms {
                continue;
            }
            let key = format!(
                "{}|{}",
                msg["id"].as_str().unwrap_or(""),
                v["requestId"].as_str().unwrap_or("")
            );
            if key != "|" && !seen.insert(key) {
                continue;
            }

            let n = |val: &Value| val.as_u64().unwrap_or(0);
            let write_total = n(&usage["cache_creation_input_tokens"]);
            let write_1h = n(&usage["cache_creation"]["ephemeral_1h_input_tokens"]).min(write_total);
            rows.push([
                ts,
                models.id(model),
                folders.id(&crate::sessions::normalize_cwd(v["cwd"].as_str().unwrap_or(""))),
                sessions.id(v["sessionId"].as_str().unwrap_or("")),
                n(&usage["input_tokens"]),
                n(&usage["output_tokens"]),
                n(&usage["cache_read_input_tokens"]),
                write_total - write_1h,
                write_1h,
            ]);
        }
    }
    rows.sort_unstable_by_key(|r| r[0]);
    UsageData { models: models.list, folders: folders.list, rows }
}

/// Arquivos .jsonl (inclusive de subagentes, em subpastas) modificados depois de `since_ms`.
fn collect_jsonl(dir: &Path, depth: u8, since_ms: u64, out: &mut Vec<std::path::PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else { return };
    for item in read.flatten() {
        let path = item.path();
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() {
            collect_jsonl(&path, depth + 1, since_ms, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let modified = meta
                .modified()
                .ok()
                .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(u64::MAX);
            if modified >= since_ms {
                out.push(path);
            }
        }
    }
}

/// "2026-10-27T21:04:10.090Z" -> milissegundos desde 1970 (UTC).
fn parse_iso_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[10] != b'T' {
        return None;
    }
    let num = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut ms = 0;
    if b.get(19) == Some(&b'.') {
        let frac: String = s[20..].chars().take_while(|c| c.is_ascii_digit()).take(3).collect();
        ms = format!("{frac:0<3}").parse::<i64>().ok()?;
    }
    let days = days_from_civil(y, mo, d);
    let total = ((days * 24 + h) * 60 + mi) * 60 + sec;
    u64::try_from(total * 1000 + ms).ok()
}

/// Dias desde 1970-01-01 (algoritmo de Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converte_datas() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
        assert_eq!(parse_iso_ms("2026-10-27T21:04:10.090Z"), Some(1_793_135_050_090));
        assert_eq!(parse_iso_ms("bobagem"), None);
    }

    #[test]
    fn conta_cada_resposta_uma_vez() {
        let root = std::env::temp_dir().join("claude-facil-test-usage");
        let _ = std::fs::remove_dir_all(&root);
        let proj = root.join("projects").join("C--teste");
        std::fs::create_dir_all(&proj).unwrap();
        let line = |id: &str, out: u64| {
            format!(
                "{{\"type\":\"assistant\",\"timestamp\":\"2026-12-01T10:00:00.000Z\",\"cwd\":\"C:\\\\teste\",\
                 \"sessionId\":\"s1\",\"requestId\":\"r-{id}\",\"message\":{{\"id\":\"{id}\",\"model\":\"claude-opus-5-5\",\
                 \"usage\":{{\"input_tokens\":10,\"output_tokens\":{out},\"cache_read_input_tokens\":100,\
                 \"cache_creation_input_tokens\":50,\"cache_creation\":{{\"ephemeral_1h_input_tokens\":30}}}}}}}}\n"
            )
        };
        let synthetic = "{\"type\":\"assistant\",\"timestamp\":\"2026-12-01T10:00:00.000Z\",\"message\":{\"model\":\"<synthetic>\",\"usage\":{\"output_tokens\":0}}}\n";
        let content = line("a", 5) + &line("a", 5) + &line("b", 7) + synthetic;
        std::fs::write(proj.join("s1.jsonl"), content).unwrap();

        std::env::set_var("CLAUDE_CONFIG_DIR", &root);
        let data = usage_stats(0);
        std::env::remove_var("CLAUDE_CONFIG_DIR");
        std::fs::remove_dir_all(&root).ok();

        assert_eq!(data.rows.len(), 2, "a resposta repetida conta uma vez só");
        assert_eq!(data.models, vec!["claude-opus-5-5"]);
        assert_eq!(data.folders, vec!["C:\\teste"]);
        let r = data.rows[0];
        assert_eq!(&r[4..], &[10, 5, 100, 20, 30]);
        assert!(usage_stats(u64::MAX).rows.is_empty());
    }
}
