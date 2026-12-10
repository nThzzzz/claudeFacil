//! Listar pastas, copiar arquivos (arrastar e soltar) e abrir coisas no Explorador.

use serde::Serialize;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: u64,
}

pub fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownDirs {
    pub home: Option<String>,
    pub documents: Option<String>,
    pub desktop: Option<String>,
    pub downloads: Option<String>,
}

/// Pastas comuns, para sugerir na primeira vez que o app abre.
#[tauri::command]
pub fn known_dirs() -> KnownDirs {
    let h = home();
    let sub = |name: &str| {
        h.as_ref()
            .map(|h| h.join(name))
            .filter(|p| p.is_dir())
            .map(|p| p.to_string_lossy().to_string())
    };
    KnownDirs {
        home: h.as_ref().map(|p| p.to_string_lossy().to_string()),
        documents: sub("Documents"),
        desktop: sub("Desktop"),
        downloads: sub("Downloads"),
    }
}

#[tauri::command(async)]
pub fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let read = fs::read_dir(&path).map_err(|e| format!("Não consegui abrir a pasta: {e}"))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = item.metadata() else { continue };
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const HIDDEN: u32 = 0x2;
            const SYSTEM: u32 = 0x4;
            if meta.file_attributes() & (HIDDEN | SYSTEM) != 0 {
                continue;
            }
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        entries.push(Entry {
            name,
            path: item.path().to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: meta.len(),
            modified,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

/// Copia arquivos/pastas para `dest`. Se já existir um com o mesmo nome,
/// cria "nome (2).ext" em vez de sobrescrever. Devolve os nomes finais.
#[tauri::command(async)]
pub fn copy_into(paths: Vec<String>, dest: String) -> Result<Vec<String>, String> {
    let dest = PathBuf::from(dest);
    if !dest.is_dir() {
        return Err("A pasta de destino não existe mais.".into());
    }
    let dest_real = fs::canonicalize(&dest).unwrap_or_else(|_| dest.clone());
    let mut copied = Vec::new();

    for p in paths {
        let src = PathBuf::from(&p);
        let Some(name) = src.file_name() else { continue };
        let src_real = fs::canonicalize(&src).map_err(|e| format!("Não achei \"{p}\": {e}"))?;

        // Já está nesta pasta: nada a fazer.
        if src_real.parent() == Some(dest_real.as_path()) {
            copied.push(name.to_string_lossy().to_string());
            continue;
        }
        if src_real.is_dir() && dest_real.starts_with(&src_real) {
            return Err("Não dá para copiar uma pasta para dentro dela mesma.".into());
        }

        let target = unique_target(&dest, name);
        let result = if src_real.is_dir() {
            copy_dir(&src_real, &target)
        } else {
            fs::copy(&src_real, &target).map(|_| ())
        };
        result.map_err(|e| format!("Erro ao copiar \"{}\": {e}", name.to_string_lossy()))?;
        copied.push(target.file_name().unwrap_or(name).to_string_lossy().to_string());
    }
    Ok(copied)
}

fn unique_target(dir: &Path, name: &OsStr) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let as_path = Path::new(name);
    let stem = as_path.file_stem().unwrap_or(name).to_string_lossy();
    let ext = as_path.extension().map(|e| e.to_string_lossy());
    (2..)
        .map(|i| match &ext {
            Some(e) => dir.join(format!("{stem} ({i}).{e}")),
            None => dir.join(format!("{stem} ({i})")),
        })
        .find(|p| !p.exists())
        .expect("sempre existe um nome livre")
}

fn copy_dir(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for item in fs::read_dir(src)? {
        let item = item?;
        let kind = item.file_type()?;
        let to = dst.join(item.file_name());
        if kind.is_dir() {
            copy_dir(&item.path(), &to)?;
        } else if kind.is_file() {
            fs::copy(item.path(), to)?;
        }
    }
    Ok(())
}

/// Abre uma pasta no Explorador, ou um arquivo no programa padrão dele.
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");

    cmd.arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Não consegui abrir: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copia_sem_sobrescrever() {
        let base = std::env::temp_dir().join("claude-facil-test-copy");
        let _ = fs::remove_dir_all(&base);
        let (src, dst) = (base.join("origem"), base.join("destino"));
        fs::create_dir_all(src.join("sub")).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("nota fiscal.pdf"), b"1").unwrap();
        fs::write(src.join("sub").join("a.txt"), b"2").unwrap();
        fs::write(dst.join("nota fiscal.pdf"), b"antigo").unwrap();

        let paths = vec![
            src.join("nota fiscal.pdf").to_string_lossy().to_string(),
            src.join("sub").to_string_lossy().to_string(),
        ];
        let names = copy_into(paths, dst.to_string_lossy().to_string()).unwrap();
        assert_eq!(names, vec!["nota fiscal (2).pdf", "sub"]);
        assert_eq!(fs::read(dst.join("nota fiscal.pdf")).unwrap(), b"antigo");
        assert!(dst.join("sub").join("a.txt").is_file());

        // Pasta para dentro dela mesma é recusada.
        let err = copy_into(vec![base.to_string_lossy().to_string()], dst.to_string_lossy().to_string());
        assert!(err.is_err());
        fs::remove_dir_all(&base).ok();
    }
}
