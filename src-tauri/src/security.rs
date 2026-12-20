use std::path::{Path, PathBuf};

/// Resolve `path` and guarantee it stays inside `root`.
///
/// Existing paths are canonicalised (symlinks resolved). For paths that do
/// not exist yet, the parent is canonicalised and the final component is
/// appended — so `../` escapes and symlink escapes are both rejected.
pub fn resolve_within(root: &str, path: &str) -> Result<PathBuf, String> {
    let root_canon = Path::new(root)
        .canonicalize()
        .map_err(|e| format!("Workspace root is not accessible: {e}"))?;
    let candidate = Path::new(path);
    let resolved = if candidate.exists() {
        candidate
            .canonicalize()
            .map_err(|e| format!("Cannot resolve path: {e}"))?
    } else {
        let parent = candidate
            .parent()
            .ok_or_else(|| "Invalid path".to_string())?;
        let name = candidate
            .file_name()
            .ok_or_else(|| "Invalid path".to_string())?;
        let parent_canon = parent
            .canonicalize()
            .map_err(|e| format!("Parent folder is not accessible: {e}"))?;
        parent_canon.join(name)
    };
    if resolved == root_canon || resolved.starts_with(&root_canon) {
        Ok(resolved)
    } else {
        Err(format!("Path escapes the workspace: {path}"))
    }
}

/// An interpreter is either a bare allow-listed launcher name or an existing
/// executable file. It is always passed to Command as argv[0], never a shell.
pub fn validate_interpreter(interpreter: &str) -> Result<String, String> {
    let trimmed = interpreter.trim();
    if trimmed.is_empty() {
        return Err("No Python interpreter selected".to_string());
    }
    if ["python3", "python", "py"].contains(&trimmed) {
        return Ok(trimmed.to_string());
    }
    let path = Path::new(trimmed);
    if path.is_file() {
        Ok(trimmed.to_string())
    } else {
        Err(format!("Interpreter not found: {trimmed}"))
    }
}

/// Guard pip specs against option injection / shell metacharacters.
/// (Commands use argument arrays anyway; this is defence in depth.)
pub fn validate_package_spec(spec: &str) -> Result<String, String> {
    let s = spec.trim();
    let ok = !s.is_empty()
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-[]<>=!~,*+ ".contains(c))
        && !s.contains(' ');
    if ok {
        Ok(s.to_string())
    } else {
        Err(format!("Invalid package spec: {spec}"))
    }
}
