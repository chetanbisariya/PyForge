import { invoke } from "@tauri-apps/api/core";
import type { FileNode, SearchHit } from "../types";
import { basename, dirname, joinPath, searchInText, sortTree } from "./utils";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * One filesystem contract, two implementations:
 *  - TauriFs: real disk access through Rust commands (paths validated server-side).
 *  - DemoFs: in-memory workspace for the web build; persists in
 *    localStorage, with import/download via src/lib/webfiles.ts.
 */
export interface WorkspaceFs {
  readonly kind: "tauri" | "demo";
  readonly root: string;
  tree(): Promise<FileNode[]>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  createFile(path: string): Promise<void>;
  createDir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  search(query: string, caseSensitive: boolean): Promise<SearchHit[]>;
}

export class TauriFs implements WorkspaceFs {
  readonly kind = "tauri" as const;
  constructor(readonly root: string) {}
  tree(): Promise<FileNode[]> {
    return invoke<FileNode[]>("read_tree", { root: this.root });
  }
  read(path: string): Promise<string> {
    return invoke<string>("read_file", { root: this.root, path });
  }
  async write(path: string, content: string): Promise<void> {
    await invoke("write_file", { root: this.root, path, content });
  }
  async createFile(path: string): Promise<void> {
    await invoke("create_file", { root: this.root, path });
  }
  async createDir(path: string): Promise<void> {
    await invoke("create_dir", { root: this.root, path });
  }
  async rename(from: string, to: string): Promise<void> {
    await invoke("rename_path", { root: this.root, from, to });
  }
  async remove(path: string): Promise<void> {
    await invoke("delete_path", { root: this.root, path });
  }
  search(query: string, caseSensitive: boolean): Promise<SearchHit[]> {
    return invoke<SearchHit[]>("search_workspace", { root: this.root, query, caseSensitive });
  }
}

const DEMO_KEY = "pyforge-demo-fs-v1";
export const DEMO_ROOT = "/demo/hello-pyforge";

const SEED: Record<string, string> = {
  [`${DEMO_ROOT}/main.py`]: [
    '"""Hello from PyForge — edit me, then press Run in the desktop app."""',
    "",
    "from greeter import greet",
    "",
    "",
    "def main() -> None:",
    '    for name in ["world", "Python", "PyForge"]:',
    "        print(greet(name))",
    "",
    "",
    'if __name__ == "__main__":',
    "    main()",
    "",
  ].join("\n"),
  [`${DEMO_ROOT}/greeter.py`]: [
    '"""A tiny module so go-to-definition and search have something to find."""',
    "",
    "",
    "def greet(name: str) -> str:",
    '    return f"Hello, {name}!"',
    "",
  ].join("\n"),
  [`${DEMO_ROOT}/tests/test_greeter.py`]: [
    "from greeter import greet",
    "",
    "",
    "def test_greet() -> None:",
    '    assert greet("PyForge") == "Hello, PyForge!"',
    "",
  ].join("\n"),
  [`${DEMO_ROOT}/README.md`]: [
    "# hello-pyforge",
    "",
    "Sample project bundled with PyForge.",
    "",
    "You are in the **web build**: files live in your browser and persist",
    "locally. Press Run to execute Python in-browser via Pyodide. The desktop",
    "build adds the real terminal, pip, Git, Pyright LSP and the debugger.",
    "",
  ].join("\n"),
  [`${DEMO_ROOT}/pyproject.toml`]: [
    "[project]",
    'name = "hello-pyforge"',
    'version = "0.1.0"',
    'requires-python = ">=3.10"',
    "",
  ].join("\n"),
};

export class DemoFs implements WorkspaceFs {
  readonly kind = "demo" as const;
  readonly root = DEMO_ROOT;
  private files: Map<string, string>;
  private dirs: Set<string>;

  constructor() {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { files: Record<string, string>; dirs: string[] };
      this.files = new Map(Object.entries(parsed.files));
      this.dirs = new Set(parsed.dirs);
    } else {
      this.files = new Map(Object.entries(SEED));
      this.dirs = new Set([DEMO_ROOT, `${DEMO_ROOT}/tests`]);
      this.persist();
    }
  }

  private persist(): void {
    localStorage.setItem(
      DEMO_KEY,
      JSON.stringify({ files: Object.fromEntries(this.files), dirs: [...this.dirs] }),
    );
  }

  async tree(): Promise<FileNode[]> {
    const build = (dir: string): FileNode[] => {
      const nodes: FileNode[] = [];
      for (const d of this.dirs) {
        if (d !== dir && dirname(d) === dir) {
          nodes.push({ name: basename(d), path: d, isDir: true, children: build(d) });
        }
      }
      for (const f of this.files.keys()) {
        if (dirname(f) === dir) nodes.push({ name: basename(f), path: f, isDir: false });
      }
      return sortTree(nodes);
    };
    return build(this.root);
  }

  async read(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`File not found: ${path}`);
    return content;
  }

  async write(path: string, content: string): Promise<void> {
    this.files.set(path, content);
    this.persist();
  }

  async createFile(path: string): Promise<void> {
    if (this.files.has(path)) throw new Error(`Already exists: ${path}`);
    this.files.set(path, "");
    this.persist();
  }

  async createDir(path: string): Promise<void> {
    this.dirs.add(path);
    this.persist();
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.files.has(from)) {
      this.files.set(to, this.files.get(from) ?? "");
      this.files.delete(from);
    } else if (this.dirs.has(from)) {
      const remap = (p: string) => (p === from || p.startsWith(from + "/") ? to + p.slice(from.length) : p);
      this.dirs = new Set([...this.dirs].map(remap));
      this.files = new Map([...this.files].map(([p, c]) => [remap(p), c]));
    } else {
      throw new Error(`Not found: ${from}`);
    }
    this.persist();
  }

  async remove(path: string): Promise<void> {
    this.files.delete(path);
    for (const f of [...this.files.keys()]) if (f.startsWith(path + "/")) this.files.delete(f);
    for (const d of [...this.dirs]) if (d === path || d.startsWith(path + "/")) this.dirs.delete(d);
    this.persist();
  }

  async search(query: string, caseSensitive: boolean): Promise<SearchHit[]> {
    const hits: SearchHit[] = [];
    for (const [path, content] of this.files) {
      hits.push(...searchInText(path, content, query, caseSensitive));
      if (hits.length >= 500) break;
    }
    return hits.slice(0, 500);
  }
}

export function makeFs(root: string): WorkspaceFs {
  return isTauri() ? new TauriFs(root) : new DemoFs();
}

export { joinPath };
