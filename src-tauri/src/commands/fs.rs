use crate::models::{FileNode, SearchHit};
use crate::security::resolve_within;
use std::fs;
use std::path::Path;

const SKIP_DIRS: [&str; 8] = [
    ".git",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    "dist",
    ".mypy_cache",
];
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;

fn build_tree(dir: &Path, depth: usize) -> Vec<FileNode> {
    if depth > 12 {
        return Vec::new();
    }
    let mut nodes: Vec<FileNode> = Vec::new();
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return nodes,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = path.is_dir();
        if is_dir && SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        nodes.push(FileNode {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            children: if is_dir {
                Some(build_tree(&path, depth + 1))
            } else {
                None
            },
        });
    }
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    nodes
}

#[tauri::command]
pub fn read_tree(root: String) -> Result<Vec<FileNode>, String> {
    let root_path = resolve_within(&root, &root)?;
    if !root_path.is_dir() {
        return Err(format!("Not a folder: {root}"));
    }
    Ok(build_tree(&root_path, 0))
}

#[tauri::command]
pub fn read_file(root: String, path: String) -> Result<String, String> {
    let resolved = resolve_within(&root, &path)?;
    let meta = fs::metadata(&resolved).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE_BYTES {
        return Err("File is larger than 5 MB; refusing to open in the editor".to_string());
    }
    fs::read_to_string(&resolved).map_err(|e| format!("Cannot read file (binary?): {e}"))
}

#[tauri::command]
pub fn write_file(root: String, path: String, content: String) -> Result<(), String> {
    let resolved = resolve_within(&root, &path)?;
    fs::write(&resolved, content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_file(root: String, path: String) -> Result<(), String> {
    let resolved = resolve_within(&root, &path)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&resolved)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_dir(root: String, path: String) -> Result<(), String> {
    let resolved = resolve_within(&root, &path)?;
    fs::create_dir(&resolved).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_path(root: String, from: String, to: String) -> Result<(), String> {
    let from_resolved = resolve_within(&root, &from)?;
    let to_resolved = resolve_within(&root, &to)?;
    if to_resolved.exists() {
        return Err(format!("Already exists: {to}"));
    }
    fs::rename(&from_resolved, &to_resolved).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_path(root: String, path: String) -> Result<(), String> {
    let resolved = resolve_within(&root, &path)?;
    let root_canon = Path::new(&root).canonicalize().map_err(|e| e.to_string())?;
    if resolved == root_canon {
        return Err("Refusing to delete the workspace root".to_string());
    }
    if resolved.is_dir() {
        fs::remove_dir_all(&resolved).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&resolved).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn search_workspace(
    root: String,
    query: String,
    case_sensitive: bool,
) -> Result<Vec<SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = resolve_within(&root, &root)?;
        let needle = if case_sensitive {
            query.clone()
        } else {
            query.to_lowercase()
        };
        let mut hits: Vec<SearchHit> = Vec::new();
        for entry in walkdir::WalkDir::new(&root_path)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                !(e.file_type().is_dir() && SKIP_DIRS.contains(&name.as_str()))
            })
            .flatten()
        {
            if hits.len() >= 500 {
                break;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            if entry.metadata().map(|m| m.len()).unwrap_or(0) > MAX_FILE_BYTES {
                continue;
            }
            let content = match fs::read_to_string(entry.path()) {
                Ok(c) => c,
                Err(_) => continue, // binary or unreadable: skip
            };
            for (i, line) in content.lines().enumerate() {
                let hay = if case_sensitive {
                    line.to_string()
                } else {
                    line.to_lowercase()
                };
                if let Some(idx) = hay.find(&needle) {
                    hits.push(SearchHit {
                        path: entry.path().to_string_lossy().to_string(),
                        line: i + 1,
                        column: idx + 1,
                        text: line.trim().chars().take(200).collect(),
                    });
                    if hits.len() >= 500 {
                        break;
                    }
                }
            }
        }
        Ok(hits)
    })
    .await
    .map_err(|e| e.to_string())?
}
