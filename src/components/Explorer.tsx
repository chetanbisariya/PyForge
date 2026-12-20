import { useState } from "react";
import type { FileNode } from "../types";
import { useIdeStore } from "../store/useIdeStore";
import { basename } from "../lib/utils";

function NodeRow({ node, depth }: { node: FileNode; depth: number }) {
  const [expanded, setExpanded] = useState(depth === 0);
  const activePath = useIdeStore((s) => s.activePath);
  const openFile = useIdeStore((s) => s.openFile);
  const createEntry = useIdeStore((s) => s.createEntry);
  const renameEntry = useIdeStore((s) => s.renameEntry);
  const deleteEntry = useIdeStore((s) => s.deleteEntry);
  const setNotice = useIdeStore((s) => s.setNotice);

  const guard = (fn: () => Promise<void>) => () =>
    fn().catch((err) => setNotice(String(err)));

  const newEntry = (isDir: boolean) =>
    guard(async () => {
      const name = window.prompt(isDir ? "New folder name" : "New file name");
      if (name) await createEntry(node.isDir ? node.path : node.path.slice(0, node.path.length - node.name.length - 1), name, isDir);
    });

  return (
    <div>
      <div
        className={`group flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-sm hover:bg-black/10 dark:hover:bg-white/10 ${
          activePath === node.path ? "bg-amber-500/20" : ""
        }`}
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
        onClick={() => (node.isDir ? setExpanded(!expanded) : void openFile(node.path))}
        title={node.path}
      >
        <span className="w-4 shrink-0 text-center text-xs opacity-70">
          {node.isDir ? (expanded ? "▾" : "▸") : node.name.endsWith(".py") ? "🐍" : "·"}
        </span>
        <span className="flex-1 truncate">{node.name}</span>
        <span className="hidden shrink-0 gap-1 text-xs group-hover:flex">
          <button title="New file" onClick={(e) => { e.stopPropagation(); newEntry(false)(); }}>＋</button>
          <button title="Rename" onClick={(e) => {
            e.stopPropagation();
            const name = window.prompt("Rename to", node.name);
            if (name && name !== node.name) guard(() => renameEntry(node.path, name))();
          }}>✎</button>
          <button title="Delete" onClick={(e) => {
            e.stopPropagation();
            if (window.confirm(`Delete ${node.name}?`)) guard(() => deleteEntry(node.path))();
          }}>🗑</button>
        </span>
      </div>
      {node.isDir && expanded &&
        (node.children ?? []).map((child) => (
          <NodeRow key={child.path} node={child} depth={depth + 1} />
        ))}
    </div>
  );
}

export default function Explorer() {
  const tree = useIdeStore((s) => s.tree);
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const createEntry = useIdeStore((s) => s.createEntry);
  const refreshTree = useIdeStore((s) => s.refreshTree);
  const setNotice = useIdeStore((s) => s.setNotice);

  const newAtRoot = (isDir: boolean) => async () => {
    const name = window.prompt(isDir ? "New folder name" : "New file name (e.g. app.py)");
    if (!name) return;
    try {
      await createEntry(workspaceRoot, name, isDir);
    } catch (err) {
      setNotice(String(err));
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="truncate text-xs font-semibold uppercase tracking-wider opacity-70" title={workspaceRoot}>
          {basename(workspaceRoot) || "No workspace"}
        </span>
        <span className="flex gap-2 text-sm">
          <button title="New file" onClick={() => void newAtRoot(false)()}>＋</button>
          <button title="New folder" onClick={() => void newAtRoot(true)()}>🗀</button>
          <button title="Refresh" onClick={() => void refreshTree()}>↻</button>
        </span>
      </div>
      <div className="flex-1 overflow-auto px-1 pb-2">
        {tree.length === 0 ? (
          <p className="px-2 text-sm opacity-60">Empty workspace.</p>
        ) : (
          tree.map((node) => <NodeRow key={node.path} node={node} depth={0} />)
        )}
      </div>
    </div>
  );
}
