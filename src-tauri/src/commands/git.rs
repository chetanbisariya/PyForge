use crate::models::GitFileStatus;
use std::process::Command;

/// All Git operations shell out to the user's own `git` with argument
/// arrays (never a shell string), in the workspace directory.
fn git(workspace: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(workspace)
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn git_branch(workspace: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(git(&workspace, &["rev-parse", "--abbrev-ref", "HEAD"])?
            .trim()
            .to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_status(workspace: String) -> Result<Vec<GitFileStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = git(&workspace, &["status", "--porcelain=v1"])?;
        let mut files = Vec::new();
        for line in out.lines() {
            if line.len() < 4 {
                continue;
            }
            let status = line[..2].to_string();
            let mut path = line[3..].to_string();
            if let Some(idx) = path.find(" -> ") {
                path = path[idx + 4..].to_string();
            }
            files.push(GitFileStatus { status, path });
        }
        Ok(files)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_diff(workspace: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let unstaged = git(&workspace, &["diff", "--", path.as_str()])?;
        if !unstaged.trim().is_empty() {
            return Ok(unstaged);
        }
        git(&workspace, &["diff", "--cached", "--", path.as_str()])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stage(workspace: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git(&workspace, &["add", "--", path.as_str()]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_commit(workspace: String, message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Commit message is empty".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || git(&workspace, &["commit", "-m", message.trim()]))
        .await
        .map_err(|e| e.to_string())?
}
