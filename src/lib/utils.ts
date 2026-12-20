import type { FileNode, SearchHit } from "../types";

export function basename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function dirname(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "/" : norm.slice(0, idx);
}

export function joinPath(base: string, name: string): string {
  return base.endsWith("/") ? base + name : `${base}/${name}`;
}

const LANGUAGES: Record<string, string> = {
  py: "python", pyi: "python", js: "javascript", ts: "typescript",
  tsx: "typescript", jsx: "javascript", json: "json", md: "markdown",
  toml: "toml", yaml: "yaml", yml: "yaml", html: "html", css: "css",
  rs: "rust", sh: "shell", txt: "plaintext", cfg: "ini", ini: "ini",
};

export function languageFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (basename(path) === "Dockerfile") return "dockerfile";
  return LANGUAGES[ext] ?? "plaintext";
}

/** Directories first, then alphabetical — the order every explorer uses. */
export function sortTree(nodes: FileNode[]): FileNode[] {
  return [...nodes]
    .sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    )
    .map((n) => (n.children ? { ...n, children: sortTree(n.children) } : n));
}

export function flattenFiles(nodes: FileNode[]): FileNode[] {
  const out: FileNode[] = [];
  for (const n of nodes) {
    if (n.isDir) out.push(...flattenFiles(n.children ?? []));
    else out.push(n);
  }
  return out;
}

/** Subsequence fuzzy match; higher is better, -1 means no match. */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  let score = 0;
  let ti = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found === -1) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 1 + streak * 2 + (found === 0 || "/._- ".includes(t[found - 1]) ? 3 : 0);
    ti = found + 1;
  }
  return score;
}

export interface ParsedShortcut {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

export function parseShortcut(spec: string): ParsedShortcut {
  const parts = spec.split("+").map((p) => p.trim().toLowerCase()).filter(Boolean);
  return {
    ctrl: parts.includes("ctrl") || parts.includes("cmd") || parts.includes("meta"),
    shift: parts.includes("shift"),
    alt: parts.includes("alt"),
    key: parts[parts.length - 1] ?? "",
  };
}

export function matchesShortcut(
  spec: string,
  e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; key: string },
): boolean {
  const p = parseShortcut(spec);
  const key = e.key === "`" ? "`" : e.key.toLowerCase();
  return (
    p.ctrl === (e.ctrlKey || e.metaKey) &&
    p.shift === e.shiftKey &&
    p.alt === e.altKey &&
    p.key === key
  );
}

/** PEP 508-ish package spec guard: name with optional extras/version pin, no shell metachars. */
export function validatePackageSpec(spec: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?([<>=!~]=?[A-Za-z0-9.*+!-]+)?$/.test(
    spec.trim(),
  );
}

export function searchInText(path: string, content: string, query: string, caseSensitive: boolean): SearchHit[] {
  if (!query) return [];
  const hits: SearchHit[] = [];
  const needle = caseSensitive ? query : query.toLowerCase();
  content.split("\n").forEach((lineText, i) => {
    const hay = caseSensitive ? lineText : lineText.toLowerCase();
    let idx = hay.indexOf(needle);
    while (idx !== -1) {
      hits.push({ path, line: i + 1, column: idx + 1, text: lineText.trim().slice(0, 200) });
      idx = hay.indexOf(needle, idx + Math.max(needle.length, 1));
    }
  });
  return hits;
}

export function replaceInText(content: string, query: string, replacement: string, caseSensitive: boolean): { content: string; count: number } {
  if (!query) return { content, count: 0 };
  if (caseSensitive) {
    const parts = content.split(query);
    return { content: parts.join(replacement), count: parts.length - 1 };
  }
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let count = 0;
  const next = content.replace(new RegExp(escaped, "gi"), () => {
    count += 1;
    return replacement;
  });
  return { content: next, count };
}
