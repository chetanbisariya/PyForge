//! Framed child-process bridges for the Pyright LSP server and the debugpy
//! DAP adapter.
//!
//! Both protocols use Content-Length framed JSON over stdio. Rust owns the
//! pipes and the framing; whole JSON messages cross to the frontend as
//! `<kind>-message` events, and the frontend replies via `<kind>_send`.
//! All protocol *logic* (initialize, diagnostics, stepping, …) lives in the
//! tested TypeScript clients (src/modules/lsp.ts, src/modules/debugger.ts).
//!
//! Processes are spawned with argument arrays only — never a shell — and
//! only on explicit frontend request (opening a workspace starts Pyright,
//! which analyses code but never executes it; debugpy starts only when the
//! user presses Debug).

use crate::security::validate_interpreter;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use tauri::{Emitter, State};

struct ProtocolSession {
    stdin: ChildStdin,
    child: Child,
}

#[derive(Default)]
pub struct LspState(Mutex<Option<ProtocolSession>>);

#[derive(Default)]
pub struct DapState(Mutex<Option<ProtocolSession>>);

/// Read one Content-Length framed message. Returns None on EOF/close.
fn read_frame(reader: &mut impl BufRead) -> Option<String> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return None,
            Ok(_) => {}
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let length = content_length?;
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some(String::from_utf8_lossy(&body).into_owned())
}

fn write_frame(stdin: &mut ChildStdin, message: &str) -> Result<(), String> {
    write!(stdin, "Content-Length: {}\r\n\r\n", message.len())
        .and_then(|()| stdin.write_all(message.as_bytes()))
        .and_then(|()| stdin.flush())
        .map_err(|e| format!("Failed to write to process: {e}"))
}

/// Spawn `command args…` in `cwd`, bridge its framed stdio to Tauri events
/// named `<kind>-message` / `<kind>-closed` / `<kind>-stderr`, and store the
/// session, replacing (killing) any previous one.
fn spawn_session(
    app: tauri::AppHandle,
    slot: &Mutex<Option<ProtocolSession>>,
    kind: &'static str,
    command: &Path,
    args: &[&str],
    cwd: &Path,
) -> Result<(), String> {
    let mut guard = slot.lock().map_err(|e| e.to_string())?;
    if let Some(mut old) = guard.take() {
        let _ = old.child.kill();
        let _ = old.child.wait();
    }

    let mut child = Command::new(command)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start {}: {e}", command.display()))?;

    let stdin = child.stdin.take().ok_or("Process stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("Process stdout unavailable")?;
    let stderr = child.stderr.take();

    {
        let app = app.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Some(message) = read_frame(&mut reader) {
                if app.emit(&format!("{kind}-message"), message).is_err() {
                    break;
                }
            }
            let _ = app.emit(&format!("{kind}-closed"), ());
        });
    }
    if let Some(stderr) = stderr {
        let app = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if app.emit(&format!("{kind}-stderr"), line).is_err() {
                    break;
                }
            }
        });
    }

    *guard = Some(ProtocolSession { stdin, child });
    Ok(())
}

fn send(slot: &Mutex<Option<ProtocolSession>>, message: &str) -> Result<(), String> {
    let mut guard = slot.lock().map_err(|e| e.to_string())?;
    match guard.as_mut() {
        Some(session) => write_frame(&mut session.stdin, message),
        None => Err("Process is not running".to_string()),
    }
}

fn stop(slot: &Mutex<Option<ProtocolSession>>) -> Result<(), String> {
    let mut guard = slot.lock().map_err(|e| e.to_string())?;
    if let Some(mut session) = guard.take() {
        // Closing stdin lets well-behaved servers exit; kill is the backstop.
        drop(session.stdin);
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
    Ok(())
}

fn running(slot: &Mutex<Option<ProtocolSession>>) -> bool {
    slot.lock()
        .map(|mut guard| match guard.as_mut() {
            Some(session) => matches!(session.child.try_wait(), Ok(None)),
            None => false,
        })
        .unwrap_or(false)
}

fn executable_names(base: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![
            format!("{base}.exe"),
            format!("{base}.cmd"),
            format!("{base}.bat"),
            base.to_string(),
        ]
    }
    #[cfg(not(windows))]
    {
        vec![base.to_string()]
    }
}

fn find_in_dir(dir: &Path, base: &str) -> Option<PathBuf> {
    executable_names(base)
        .into_iter()
        .map(|name| dir.join(name))
        .find(|candidate| candidate.is_file())
}

pub fn find_on_path(base: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var).find_map(|dir| find_in_dir(&dir, base))
}

/// Resolve `pyright-langserver`, in order: the workspace's
/// `node_modules/.bin`, the selected interpreter's bin directory (covers
/// venvs with `pip install pyright`), the workspace `.venv`/`venv`, then PATH.
pub fn resolve_pyright(workspace: Option<&str>, interpreter: Option<&str>) -> Option<PathBuf> {
    if let Some(root) = workspace.filter(|w| !w.is_empty()) {
        let root = Path::new(root);
        if let Some(found) = find_in_dir(
            &root.join("node_modules").join(".bin"),
            "pyright-langserver",
        ) {
            return Some(found);
        }
        for venv in [".venv", "venv"] {
            for bin in ["bin", "Scripts"] {
                if let Some(found) = find_in_dir(&root.join(venv).join(bin), "pyright-langserver") {
                    return Some(found);
                }
            }
        }
    }
    if let Some(interp) = interpreter.filter(|i| !i.is_empty()) {
        if let Some(dir) = Path::new(interp).parent() {
            if let Some(found) = find_in_dir(dir, "pyright-langserver") {
                return Some(found);
            }
        }
    }
    find_on_path("pyright-langserver")
}

/* ---------------- LSP (Pyright) ---------------- */

/// Start pyright-langserver for a workspace. Returns the resolved binary
/// path so the UI can show exactly what is running.
#[tauri::command]
pub fn lsp_start(
    app: tauri::AppHandle,
    state: State<'_, LspState>,
    workspace: String,
    interpreter: Option<String>,
) -> Result<String, String> {
    let command = resolve_pyright(Some(&workspace), interpreter.as_deref()).ok_or_else(|| {
        "Pyright not found. Install it with `pip install pyright` in your venv, \
         or `npm install -D pyright` in the workspace."
            .to_string()
    })?;
    let cwd = Path::new(&workspace);
    if !cwd.is_dir() {
        return Err(format!("Workspace folder not found: {workspace}"));
    }
    spawn_session(app, &state.0, "lsp", &command, &["--stdio"], cwd)?;
    Ok(command.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn lsp_send(state: State<'_, LspState>, message: String) -> Result<(), String> {
    send(&state.0, &message)
}

#[tauri::command]
pub fn lsp_stop(state: State<'_, LspState>) -> Result<(), String> {
    stop(&state.0)
}

#[tauri::command]
pub fn lsp_status(state: State<'_, LspState>) -> bool {
    running(&state.0)
}

/* ---------------- DAP (debugpy) ---------------- */

/// Start the debugpy adapter (`<interpreter> -m debugpy.adapter`, stdio
/// mode). The debuggee itself is launched by the adapter only after the
/// frontend sends the DAP launch request.
#[tauri::command]
pub fn dap_start(
    app: tauri::AppHandle,
    state: State<'_, DapState>,
    interpreter: String,
    cwd: String,
) -> Result<String, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    let cwd_path = Path::new(&cwd);
    if !cwd_path.is_dir() {
        return Err(format!("Workspace folder not found: {cwd}"));
    }
    spawn_session(
        app,
        &state.0,
        "dap",
        Path::new(&interpreter),
        &["-m", "debugpy.adapter"],
        cwd_path,
    )?;
    Ok(interpreter)
}

#[tauri::command]
pub fn dap_send(state: State<'_, DapState>, message: String) -> Result<(), String> {
    send(&state.0, &message)
}

#[tauri::command]
pub fn dap_stop(state: State<'_, DapState>) -> Result<(), String> {
    stop(&state.0)
}

#[tauri::command]
pub fn dap_status(state: State<'_, DapState>) -> bool {
    running(&state.0)
}
