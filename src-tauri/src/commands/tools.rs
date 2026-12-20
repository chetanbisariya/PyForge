use crate::commands::protocol::{find_on_path, resolve_pyright};
use crate::models::ToolStatus;
use crate::security::validate_interpreter;
use std::process::Command;

/// Detect a Pyright installation the same way `lsp_start` resolves it:
/// workspace node_modules/.bin, interpreter/venv bin dir, then PATH.
/// (`pyright-langserver --version` is not supported — it demands a
/// transport flag — so the version comes from the sibling `pyright` CLI.)
#[tauri::command]
pub async fn check_pyright(
    workspace: Option<String>,
    interpreter: Option<String>,
) -> Result<ToolStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(langserver) = resolve_pyright(workspace.as_deref(), interpreter.as_deref()) else {
            return Ok(ToolStatus {
                available: false,
                version: None,
                detail: "Pyright not found. Install with `pip install pyright` in your venv, \
                         or `npm install -D pyright` in the workspace."
                    .to_string(),
            });
        };
        let cli = langserver
            .parent()
            .and_then(|dir| {
                ["pyright", "pyright.exe", "pyright.cmd"]
                    .iter()
                    .map(|name| dir.join(name))
                    .find(|candidate| candidate.is_file())
            })
            .or_else(|| find_on_path("pyright"));
        let version = cli.and_then(|path| {
            let output = Command::new(&path).arg("--version").output().ok()?;
            if !output.status.success() {
                return None;
            }
            let text = String::from_utf8_lossy(&output.stdout);
            let line = text.lines().next()?.trim().to_string();
            if line.is_empty() {
                None
            } else {
                Some(line)
            }
        });
        Ok(ToolStatus {
            available: true,
            version,
            detail: format!("Found {}", langserver.display()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Verify debugpy is importable by the selected interpreter (the DAP
/// session spawns `<interpreter> -m debugpy.adapter`).
#[tauri::command]
pub async fn check_debugpy(interpreter: String) -> Result<ToolStatus, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    tauri::async_runtime::spawn_blocking(move || {
        let output = Command::new(&interpreter)
            .args(["-c", "import debugpy; print(debugpy.__version__)"])
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(ToolStatus {
                available: true,
                version: Some(String::from_utf8_lossy(&output.stdout).trim().to_string()),
                detail: "debugpy is importable by the selected interpreter".to_string(),
            })
        } else {
            Ok(ToolStatus {
                available: false,
                version: None,
                detail: "debugpy not installed. Install with: pip install debugpy".to_string(),
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
