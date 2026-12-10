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
/// Com `duplicate`, copiar para a mesma pasta cria uma cópia (Ctrl+C / Ctrl+V);
/// sem ele, soltar um arquivo na pasta onde ele já está não faz nada.
#[tauri::command(async)]
pub fn copy_into(paths: Vec<String>, dest: String, duplicate: Option<bool>) -> Result<Vec<String>, String> {
    let mode = if duplicate.unwrap_or(false) { Mode::Duplicate } else { Mode::Copy };
    Ok(transfer(paths, &dest, mode)?
        .iter()
        .map(|p| p.file_name().unwrap_or_default().to_string_lossy().to_string())
        .collect())
}

/// Move arquivos/pastas para `dest` (sem sobrescrever). Devolve os caminhos novos.
#[tauri::command(async)]
pub fn move_into(paths: Vec<String>, dest: String) -> Result<Vec<String>, String> {
    Ok(transfer(paths, &dest, Mode::Move)?
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect())
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Copy,
    Duplicate,
    Move,
}

fn transfer(paths: Vec<String>, dest: &str, mode: Mode) -> Result<Vec<PathBuf>, String> {
    let dest = PathBuf::from(dest);
    if !dest.is_dir() {
        return Err("A pasta de destino não existe mais.".into());
    }
    let dest_real = fs::canonicalize(&dest).unwrap_or_else(|_| dest.clone());
    let verb = if mode == Mode::Move { "mover" } else { "copiar" };
    let mut done = Vec::new();

    for p in paths {
        let src = PathBuf::from(&p);
        let Some(name) = src.file_name() else { continue };
        let shown = name.to_string_lossy();
        let src_real = fs::canonicalize(&src).map_err(|_| format!("Não achei \"{shown}\". Ele pode ter sido apagado ou movido."))?;

        // Já está nesta pasta: nada a fazer (a não ser que seja para duplicar).
        if src_real.parent() == Some(dest_real.as_path()) && mode != Mode::Duplicate {
            done.push(src.clone());
            continue;
        }
        if src_real.is_dir() && dest_real.starts_with(&src_real) {
            return Err(format!("Não dá para {verb} uma pasta para dentro dela mesma."));
        }

        let target = unique_target(&dest, name);
        let result = match mode {
            Mode::Move => move_path(&src_real, &target),
            _ if src_real.is_dir() => copy_dir(&src_real, &target),
            _ => fs::copy(&src_real, &target).map(|_| ()),
        };
        result.map_err(|e| format!("Não consegui {verb} \"{shown}\": {}", friendly(&e)))?;
        done.push(target);
    }
    Ok(done)
}

/// Renomear é instantâneo; entre discos diferentes (ex.: pendrive) copia e apaga a original.
fn move_path(src: &Path, target: &Path) -> io::Result<()> {
    match fs::rename(src, target) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices || e.raw_os_error() == Some(17) => {
            if src.is_dir() {
                copy_dir(src, target)?;
                fs::remove_dir_all(src)
            } else {
                fs::copy(src, target)?;
                fs::remove_file(src)
            }
        }
        Err(e) => Err(e),
    }
}

/// Erros comuns do Windows explicados de um jeito simples.
fn friendly(e: &io::Error) -> String {
    match e.raw_os_error() {
        Some(5) => "o Windows não deu permissão.".into(),
        Some(32) | Some(33) => "ele está aberto em outro programa. Feche o programa e tente de novo.".into(),
        Some(112) => "o disco está cheio.".into(),
        _ => e.to_string(),
    }
}

/// Renomeia um arquivo ou pasta. Devolve o caminho novo.
#[tauri::command(async)]
pub fn rename_path(path: String, new_name: String) -> Result<String, String> {
    let new_name = new_name.trim();
    validate_name(new_name)?;
    let src = PathBuf::from(&path);
    let parent = src.parent().ok_or("Não dá para renomear isso.")?;
    let target = parent.join(new_name);
    let old_name = src.file_name().unwrap_or_default().to_string_lossy();
    if old_name == new_name {
        return Ok(path);
    }
    // Mudar só maiúsculas/minúsculas é permitido; outro nome igual, não.
    let only_case = old_name.to_lowercase() == new_name.to_lowercase();
    if target.exists() && !only_case {
        return Err(format!("Já existe um arquivo ou pasta chamado \"{new_name}\" aqui."));
    }
    fs::rename(&src, &target).map_err(|e| format!("Não consegui renomear: {}", friendly(&e)))?;
    Ok(target.to_string_lossy().to_string())
}

/// Manda para a Lixeira (dá para recuperar depois).
#[tauri::command(async)]
pub fn trash_paths(paths: Vec<String>) -> Result<(), String> {
    trash::delete_all(&paths).map_err(|e| format!("Não consegui mandar para a Lixeira: {e}"))
}

/// Abre o Explorador com o arquivo/pasta já selecionado.
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Não consegui abrir o Explorador: {e}"))
    }
    #[cfg(not(windows))]
    {
        let parent = Path::new(&path).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or(path);
        open_path(parent)
    }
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

/// Cria a pasta `name` dentro de `parent` e devolve o caminho completo dela.
#[tauri::command(async)]
pub fn create_dir(parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    validate_name(name)?;
    let parent = PathBuf::from(parent);
    if !parent.is_dir() {
        return Err("A pasta onde você quer criar não existe mais.".into());
    }
    let target = parent.join(name);
    if target.exists() {
        return Err(format!("Já existe uma pasta ou arquivo chamado \"{name}\" aqui."));
    }
    fs::create_dir(&target).map_err(|e| format!("Não consegui criar a pasta: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// Regras de nome do Windows, com mensagens fáceis de entender.
fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("Escreva um nome.".into());
    }
    if let Some(c) = name.chars().find(|c| r#"<>:"/\|?*"#.contains(*c) || c.is_control()) {
        return Err(format!("O nome não pode ter o caractere  {c}  — tente outro."));
    }
    if name.ends_with('.') {
        return Err("O nome não pode terminar com ponto.".into());
    }
    if name.chars().count() > 200 {
        return Err("Esse nome é comprido demais.".into());
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err("Esse nome é reservado pelo Windows. Escolha outro.".into());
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
        let names = copy_into(paths, dst.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(names, vec!["nota fiscal (2).pdf", "sub"]);
        assert_eq!(fs::read(dst.join("nota fiscal.pdf")).unwrap(), b"antigo");
        assert!(dst.join("sub").join("a.txt").is_file());

        // Pasta para dentro dela mesma é recusada.
        let err = copy_into(vec![base.to_string_lossy().to_string()], dst.to_string_lossy().to_string(), None);
        assert!(err.is_err());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn cria_pasta_e_recusa_nomes_ruins() {
        let base = std::env::temp_dir().join("claude-facil-test-mkdir");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let parent = base.to_string_lossy().to_string();

        let made = create_dir(parent.clone(), "  Receitas da Vó  ".into()).unwrap();
        assert!(Path::new(&made).is_dir());
        assert!(made.ends_with("Receitas da Vó"));

        assert!(create_dir(parent.clone(), "Receitas da Vó".into()).is_err()); // já existe
        for bad in ["", "   ", "a/b", "nota?", "fim.", "con", "COM1.txt", "lpt9"] {
            assert!(create_dir(parent.clone(), bad.into()).is_err(), "deveria recusar {bad:?}");
        }
        assert!(create_dir(parent.clone(), "Contas 2026".into()).is_ok());
        assert!(create_dir(parent, "COMPRAS".into()).is_ok()); // parece COMx, mas não é
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn move_duplica_e_renomeia() {
        let base = std::env::temp_dir().join("claude-facil-test-move");
        let _ = fs::remove_dir_all(&base);
        let (a, b) = (base.join("a"), base.join("b"));
        fs::create_dir_all(a.join("fotos")).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a.join("carta.txt"), b"oi").unwrap();
        fs::write(b.join("carta.txt"), b"outra").unwrap();
        let s = |p: &Path| p.to_string_lossy().to_string();

        // Mover: sem sobrescrever, a original some.
        let moved = move_into(vec![s(&a.join("carta.txt")), s(&a.join("fotos"))], s(&b)).unwrap();
        assert!(moved[0].ends_with("carta (2).txt"));
        assert!(!a.join("carta.txt").exists() && !a.join("fotos").exists());
        assert!(b.join("fotos").is_dir());
        assert_eq!(fs::read(b.join("carta.txt")).unwrap(), b"outra");

        // Pasta para dentro dela mesma: recusado.
        assert!(move_into(vec![s(&b)], s(&b.join("fotos"))).is_err());

        // Copiar para a mesma pasta: só duplica se pedir.
        assert_eq!(copy_into(vec![s(&b.join("carta.txt"))], s(&b), None).unwrap(), vec!["carta.txt"]);
        assert_eq!(copy_into(vec![s(&b.join("carta.txt"))], s(&b), Some(true)).unwrap(), vec!["carta (3).txt"]);

        // Renomear.
        let novo = rename_path(s(&b.join("carta.txt")), "Carta da Vó.txt".into()).unwrap();
        assert!(Path::new(&novo).is_file());
        assert!(rename_path(novo.clone(), "carta (2).txt".into()).is_err()); // já existe
        assert!(rename_path(novo.clone(), "a?b".into()).is_err());
        let so_caixa = rename_path(novo, "CARTA DA VÓ.txt".into()).unwrap(); // só maiúsculas
        assert!(so_caixa.ends_with("CARTA DA VÓ.txt"));
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn manda_para_a_lixeira() {
        let f = std::env::temp_dir().join("claude-facil-teste-lixeira.txt");
        fs::write(&f, b"x").unwrap();
        trash_paths(vec![f.to_string_lossy().to_string()]).unwrap();
        assert!(!f.exists());
    }
}
