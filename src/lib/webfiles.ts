import { currentFs, useIdeStore } from "../store/useIdeStore";
import { flattenFiles, joinPath } from "./utils";
import { createZip } from "./zip";

/**
 * Web-build file exchange: import uploaded files / a local folder (File
 * System Access API where available) into the in-memory workspace, and
 * download the current file or the whole workspace as a .zip.
 */

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export function downloadCurrentFile(): void {
  const store = useIdeStore.getState();
  const file = store.openFiles.find((f) => f.path === store.activePath);
  if (!file) return;
  download(new Blob([file.content], { type: "text/plain;charset=utf-8" }), file.name);
}

export async function downloadWorkspaceZip(): Promise<void> {
  const store = useIdeStore.getState();
  const fs = currentFs();
  const encoder = new TextEncoder();
  const entries = [];
  for (const node of flattenFiles(store.tree)) {
    const open = store.openFiles.find((f) => f.path === node.path);
    const content = open ? open.content : await fs.read(node.path).catch(() => "");
    const relative = node.path.startsWith(store.workspaceRoot + "/")
      ? node.path.slice(store.workspaceRoot.length + 1)
      : node.name;
    entries.push({ name: relative, data: encoder.encode(content) });
  }
  const zip = createZip(entries);
  download(
    new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }),
    "pyforge-workspace.zip",
  );
}

async function importTextFile(relativePath: string, text: string): Promise<string> {
  const store = useIdeStore.getState();
  const fs = currentFs();
  const parts = relativePath.split("/").filter(Boolean);
  let dir = store.workspaceRoot;
  for (const part of parts.slice(0, -1)) {
    dir = joinPath(dir, part);
    await fs.createDir(dir).catch(() => undefined);
  }
  const path = joinPath(dir, parts[parts.length - 1]);
  await fs.write(path, text);
  return path;
}

/** Import files chosen through an <input type="file" multiple>. */
export async function importUploadedFiles(files: FileList | File[]): Promise<void> {
  const store = useIdeStore.getState();
  let lastPath: string | null = null;
  for (const file of [...files]) {
    const relative =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    lastPath = await importTextFile(relative, await file.text());
  }
  await store.refreshTree();
  if (lastPath) await store.openFile(lastPath).catch(() => undefined);
  store.setNotice(`Imported ${files.length} file(s) into the web workspace.`);
}

interface FsAccessHandle {
  kind: "file" | "directory";
  name: string;
  values?: () => AsyncIterable<FsAccessHandle>;
  getFile?: () => Promise<File>;
}

/**
 * Open a local folder via the File System Access API (Chromium). Files are
 * copied into the in-memory workspace; edits persist in localStorage, not
 * back to disk — use Download workspace to get them out. Returns false
 * where the API is unavailable so the caller can fall back to upload.
 */
export async function importLocalFolder(): Promise<boolean> {
  const picker = (
    window as unknown as {
      showDirectoryPicker?: () => Promise<FsAccessHandle>;
    }
  ).showDirectoryPicker;
  if (!picker) return false;
  const root = await picker();
  const store = useIdeStore.getState();
  let count = 0;
  const walk = async (handle: FsAccessHandle, prefix: string): Promise<void> => {
    if (handle.kind === "file" && handle.getFile) {
      const file = await handle.getFile();
      if (file.size > 2_000_000) return;
      await importTextFile(prefix + handle.name, await file.text());
      count += 1;
      return;
    }
    if (handle.values) {
      for await (const child of handle.values()) {
        if (child.name.startsWith(".") || child.name === "node_modules") continue;
        await walk(child, `${prefix}${handle.name}/`);
      }
    }
  };
  await walk(root, "");
  await store.refreshTree();
  store.setNotice(`Imported ${count} file(s) from ${root.name}.`);
  return true;
}
