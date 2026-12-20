use crate::models::{ExitEvent, Interpreter, OutputEvent, PipPackage, Problem};
use crate::security::{validate_interpreter, validate_package_spec};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Emitter;

fn python_version(interpreter: &str) -> Option<String> {
    let output = Command::new(interpreter).arg("--version").output().ok()?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let line = text.lines().next()?.trim().to_string();
    if line.to_lowercase().contains("python") {
        Some(line)
    } else {
        None
    }
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn detect_interpreters(workspace: String) -> Result<Vec<Interpreter>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut found: Vec<Interpreter> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        let mut push = |path: PathBuf, source: &str, found: &mut Vec<Interpreter>| {
            let key = path.to_string_lossy().to_string();
            if seen.contains(&key) {
                return;
            }
            if let Some(version) = python_version(&key) {
                seen.push(key.clone());
                found.push(Interpreter {
                    path: key,
                    version,
                    source: source.to_string(),
                });
            }
        };

        // Workspace virtual environments first — they are what the user wants.
        for venv in [".venv", "venv"] {
            for rel in ["bin/python", "bin/python3", "Scripts/python.exe"] {
                let candidate = Path::new(&workspace).join(venv).join(rel);
                if candidate.is_file() {
                    push(candidate, "venv", &mut found);
                }
            }
        }
        for name in ["python3", "python", "py"] {
            if let Some(path) = find_on_path(name) {
                let source = if name == "py" {
                    "py-launcher"
                } else {
                    "system"
                };
                push(path, source, &mut found);
            }
        }
        Ok(found)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Run a Python file, streaming stdout/stderr lines to the frontend as
/// `python-output` events and a final `python-exit` event. Argument array
/// only — no shell is involved, and this runs solely on explicit user action.
#[tauri::command]
pub async fn run_python(
    app: tauri::AppHandle,
    interpreter: String,
    file: String,
    cwd: String,
) -> Result<(), String> {
    let interpreter = validate_interpreter(&interpreter)?;
    if !Path::new(&file).is_file() {
        return Err(format!("File not found: {file}"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(&interpreter)
            .arg(&file)
            .current_dir(&cwd)
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to start Python: {e}"))?;

        let mut threads = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            let app = app.clone();
            threads.push(std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    let _ = app.emit(
                        "python-output",
                        OutputEvent {
                            stream: "stdout".to_string(),
                            line,
                        },
                    );
                }
            }));
        }
        if let Some(stderr) = child.stderr.take() {
            let app = app.clone();
            threads.push(std::thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    let _ = app.emit(
                        "python-output",
                        OutputEvent {
                            stream: "stderr".to_string(),
                            line,
                        },
                    );
                }
            }));
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        for t in threads {
            let _ = t.join();
        }
        let _ = app.emit(
            "python-exit",
            ExitEvent {
                code: status.code(),
            },
        );
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_venv(interpreter: String, workspace: String) -> Result<String, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    tauri::async_runtime::spawn_blocking(move || {
        let venv_dir = Path::new(&workspace).join(".venv");
        let output = Command::new(&interpreter)
            .args(["-m", "venv"])
            .arg(&venv_dir)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        for rel in ["bin/python", "Scripts/python.exe"] {
            let candidate = venv_dir.join(rel);
            if candidate.is_file() {
                return Ok(candidate.to_string_lossy().to_string());
            }
        }
        Err("venv created but interpreter not found inside it".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pip_list(interpreter: String) -> Result<Vec<PipPackage>, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    tauri::async_runtime::spawn_blocking(move || {
        let output = Command::new(&interpreter)
            .args(["-m", "pip", "list", "--format=json"])
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        let value: serde_json::Value =
            serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
        let mut packages = Vec::new();
        if let Some(items) = value.as_array() {
            for item in items {
                packages.push(PipPackage {
                    name: item["name"].as_str().unwrap_or_default().to_string(),
                    version: item["version"].as_str().unwrap_or_default().to_string(),
                });
            }
        }
        Ok(packages)
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn pip_action(interpreter: String, args: Vec<String>) -> Result<String, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    tauri::async_runtime::spawn_blocking(move || {
        let output = Command::new(&interpreter)
            .args(&args)
            .output()
            .map_err(|e| e.to_string())?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if output.status.success() {
            Ok(text)
        } else {
            Err(text)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pip_install(interpreter: String, spec: String) -> Result<String, String> {
    let spec = validate_package_spec(&spec)?;
    pip_action(
        interpreter,
        vec!["-m".into(), "pip".into(), "install".into(), spec],
    )
    .await
}

#[tauri::command]
pub async fn pip_uninstall(interpreter: String, name: String) -> Result<String, String> {
    let name = validate_package_spec(&name)?;
    pip_action(
        interpreter,
        vec![
            "-m".into(),
            "pip".into(),
            "uninstall".into(),
            "-y".into(),
            name,
        ],
    )
    .await
}

/// Syntax-check a saved file with the real interpreter (compile only — the
/// code is never executed). Fixed -c program; the file path travels as argv.
#[tauri::command]
pub async fn check_python_syntax(
    interpreter: String,
    file: String,
) -> Result<Vec<Problem>, String> {
    let interpreter = validate_interpreter(&interpreter)?;
    tauri::async_runtime::spawn_blocking(move || {
        let program =
            "import sys; compile(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1], 'exec')";
        let output = Command::new(&interpreter)
            .args(["-c", program, file.as_str()])
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            return Ok(Vec::new());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        let mut line = 1usize;
        for l in stderr.lines() {
            if let Some(idx) = l.rfind(", line ") {
                if let Ok(n) = l[idx + 7..].trim().parse::<usize>() {
                    line = n;
                }
            }
        }
        let message = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Syntax error")
            .trim()
            .to_string();
        Ok(vec![Problem {
            path: file.clone(),
            line,
            column: 1,
            message,
            severity: "error".to_string(),
            source: "py_compile".to_string(),
        }])
    })
    .await
    .map_err(|e| e.to_string())?
}
