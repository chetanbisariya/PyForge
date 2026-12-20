mod commands;
mod models;
mod security;

use commands::{fs, git, protocol, python, terminal, tools};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(terminal::TerminalState::default())
        .manage(protocol::LspState::default())
        .manage(protocol::DapState::default())
        .invoke_handler(tauri::generate_handler![
            fs::read_tree,
            fs::read_file,
            fs::write_file,
            fs::create_file,
            fs::create_dir,
            fs::rename_path,
            fs::delete_path,
            fs::search_workspace,
            python::detect_interpreters,
            python::run_python,
            python::create_venv,
            python::pip_list,
            python::pip_install,
            python::pip_uninstall,
            python::check_python_syntax,
            git::git_branch,
            git::git_status,
            git::git_diff,
            git::git_stage,
            git::git_commit,
            tools::check_pyright,
            tools::check_debugpy,
            protocol::lsp_start,
            protocol::lsp_send,
            protocol::lsp_stop,
            protocol::lsp_status,
            protocol::dap_start,
            protocol::dap_send,
            protocol::dap_stop,
            protocol::dap_status,
            terminal::start_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::kill_terminal,
        ])
        .run(tauri::generate_context!())
        .expect("error while running PyForge");
}
