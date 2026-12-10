//! Lê as conversas que o Claude Code salva em `~/.claude/projects/<pasta>/<id>.jsonl`.
//!
//! Cada linha do arquivo é um JSON. Daqui tiramos:
//! - `cwd`: a pasta onde a conversa aconteceu;
//! - o título: `custom-title` (definido com /rename) > `summary` > primeira mensagem da pessoa.

use serde::Serialize;
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub cwd: String,
    pub title: String,
    /// Última modificação, em milissegundos desde 1970.
    pub modified: u64,
    pub cwd_exists: bool,
}

/// Pasta de configuração do Claude Code (respeita `CLAUDE_CONFIG_DIR`).
pub fn claude_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        return Some(PathBuf::from(dir));
    }
    crate::files::home().map(|h| h.join(".claude"))
}

#[tauri::command(async)]
pub fn list_sessions() -> Vec<Session> {
    let mut out = Vec::new();
    let Some(root) = claude_dir().map(|d| d.join("projects")) else {
        return out;
    };
    let Ok(projects) = std::fs::read_dir(&root) else {
        return out;
    };
    for project in projects.flatten() {
        let Ok(files) = std::fs::read_dir(project.path()) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(session) = read_session(&path) {
                out.push(session);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

fn read_session(path: &Path) -> Option<Session> {
    let id = path.file_stem()?.to_str()?.to_string();
    let modified = path
        .metadata()
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;

    let reader = BufReader::new(File::open(path).ok()?);
    let mut cwd: Option<String> = None;
    let mut custom_title: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut first_prompt: Option<String> = None;

    for line in reader.lines() {
        let Ok(line) = line else { continue };

        // Filtra por texto antes de interpretar o JSON: os arquivos podem ser grandes.
        if line.contains("\"custom-title\"") {
            if let Some(t) = parse(&line).and_then(|v| v["customTitle"].as_str().map(clean)) {
                custom_title = Some(t);
            }
            continue;
        }
        if summary.is_none() && line.contains("\"type\":\"summary\"") {
            summary = parse(&line).and_then(|v| v["summary"].as_str().map(clean));
            continue;
        }
        if cwd.is_some() && first_prompt.is_some() {
            continue;
        }
        if !line.contains("\"cwd\"") {
            continue;
        }
        let Some(v) = parse(&line) else { continue };
        if cwd.is_none() {
            cwd = v["cwd"].as_str().map(normalize_cwd);
        }
        let is_human_prompt = v["type"] == "user"
            && !v["isMeta"].as_bool().unwrap_or(false)
            && !v["isSidechain"].as_bool().unwrap_or(false);
        if first_prompt.is_none() && is_human_prompt {
            first_prompt = prompt_text(&v["message"]["content"]);
        }
    }

    let cwd = cwd?;
    // Conversas sem nenhuma mensagem da pessoa não aparecem na lista.
    let title = custom_title.or(summary).or(first_prompt)?;
    let cwd_exists = Path::new(&cwd).is_dir();
    Some(Session { id, cwd, title, modified, cwd_exists })
}

/// Alguns registros guardam a pasta no estilo Unix ("/c/Users/Ana"); no Windows,
/// converte para "C:\\Users\\Ana" para a mesma pasta não aparecer duas vezes.
pub fn normalize_cwd(cwd: &str) -> String {
    let b = cwd.as_bytes();
    if cfg!(windows) && b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/') {
        let rest = cwd[2..].replace('/', "\\");
        let rest = if rest.is_empty() { "\\".to_string() } else { rest };
        return format!("{}:{}", (b[1] as char).to_ascii_uppercase(), rest);
    }
    cwd.to_string()
}

fn parse(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok()
}

/// Primeiro texto "de verdade" digitado pela pessoa (ignora avisos internos do Claude Code).
fn prompt_text(content: &Value) -> Option<String> {
    let texts: Vec<&str> = match content {
        Value::String(s) => vec![s.as_str()],
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect(),
        _ => vec![],
    };
    texts
        .into_iter()
        .map(str::trim)
        .find(|t| {
            !t.is_empty()
                && !t.starts_with('<')
                && !t.starts_with("[Request interrupted")
                && !t.starts_with("Caveat:")
        })
        .map(clean)
}

/// Junta espaços/quebras de linha e corta textos longos.
fn clean(text: &str) -> String {
    const MAX: usize = 120;
    let joined = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() <= MAX {
        joined
    } else {
        let cut: String = joined.chars().take(MAX).collect();
        format!("{}…", cut.trim_end())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ignora_avisos_internos_e_pega_o_texto_da_pessoa() {
        let content = json!([
            {"type": "text", "text": "<system-reminder>interno</system-reminder>"},
            {"type": "text", "text": "  Organize   minhas\nfotos  "}
        ]);
        assert_eq!(prompt_text(&content).as_deref(), Some("Organize minhas fotos"));
        assert_eq!(prompt_text(&json!("[Request interrupted by user]")), None);
        assert_eq!(prompt_text(&json!([{"type": "tool_result", "content": "x"}])), None);
    }

    #[test]
    fn normaliza_pastas_estilo_unix() {
        if cfg!(windows) {
            assert_eq!(normalize_cwd("/c/Users/Ana/Receitas"), "C:\\Users\\Ana\\Receitas");
            assert_eq!(normalize_cwd("/d"), "D:\\");
        }
        assert_eq!(normalize_cwd("C:\\Users\\Ana"), "C:\\Users\\Ana");
    }

    #[test]
    fn corta_titulos_longos() {
        let t = clean(&"á".repeat(300));
        assert_eq!(t.chars().count(), 121);
        assert!(t.ends_with('…'));
    }

    #[test]
    fn le_arquivo_de_sessao() {
        let dir = std::env::temp_dir().join("claude-facil-test-sessions");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("abc-123.jsonl");
        let cwd = dir.to_string_lossy().replace('\\', "\\\\");
        std::fs::write(
            &file,
            format!(
                "{{\"type\":\"queue-operation\"}}\n\
                 {{\"type\":\"user\",\"cwd\":\"{cwd}\",\"message\":{{\"content\":\"Faça um bolo\"}}}}\n\
                 {{\"type\":\"custom-title\",\"customTitle\":\"Receita de bolo\"}}\n"
            ),
        )
        .unwrap();
        let s = read_session(&file).unwrap();
        assert_eq!(s.id, "abc-123");
        assert_eq!(s.title, "Receita de bolo");
        assert!(s.cwd_exists);
        std::fs::remove_dir_all(&dir).ok();
    }
}
