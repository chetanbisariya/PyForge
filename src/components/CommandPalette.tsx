import { useEffect, useMemo, useRef, useState } from "react";
import { useIdeStore } from "../store/useIdeStore";
import { flattenFiles, fuzzyScore } from "../lib/utils";
import { extensionCommands } from "../modules/extensions";

interface PaletteItem {
  id: string;
  title: string;
  hint: string;
  run: () => void | Promise<void>;
}

export default function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const store = useIdeStore;

  useEffect(() => inputRef.current?.focus(), []);

  const items = useMemo<PaletteItem[]>(() => {
    const s = store.getState();
    const commands: PaletteItem[] = [
      { id: "run", title: "Run current Python file", hint: s.settings.keybindings.run, run: () => s.runActive() },
      { id: "save", title: "Save current file", hint: s.settings.keybindings.save, run: () => s.saveActive() },
      { id: "terminal", title: "Toggle terminal panel", hint: s.settings.keybindings.terminal, run: () => s.toggleBottom() },
      { id: "theme", title: "Toggle light/dark theme", hint: "", run: () => s.setSettings({ theme: s.settings.theme === "dark" ? "light" : "dark" }) },
      { id: "search", title: "Search workspace", hint: "", run: () => s.setSidebar("search") },
      { id: "git", title: "Open Source Control", hint: "", run: () => s.setSidebar("git") },
      { id: "python", title: "Open Python environment", hint: "", run: () => s.setSidebar("python") },
      { id: "settings", title: "Open Settings", hint: "", run: () => s.setSidebar("settings") },
      { id: "problems", title: "Show Problems", hint: "", run: () => s.setBottom("problems") },
      ...extensionCommands().map((c) => ({ id: c.id, title: c.title, hint: "extension", run: c.run })),
    ];
    const files: PaletteItem[] = flattenFiles(s.tree).map((f) => ({
      id: `file:${f.path}`,
      title: f.name,
      hint: f.path,
      run: () => s.openFile(f.path),
    }));
    const all = [...commands, ...files];
    if (!query) return all.slice(0, 30);
    return all
      .map((item) => ({ item, score: fuzzyScore(query, `${item.title} ${item.hint}`) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 30)
      .map((x) => x.item);
  }, [query, store]);

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    void item.run();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-24" onClick={onClose}>
      <div
        className="w-full max-w-xl overflow-hidden rounded-lg bg-white shadow-2xl dark:bg-ink-850 dark:text-gray-100"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="w-full border-b border-black/10 bg-transparent px-4 py-3 outline-none dark:border-white/10"
          placeholder="Type a command or file name…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, items.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter") choose(items[index]);
          }}
        />
        <div className="max-h-80 overflow-auto">
          {items.map((item, i) => (
            <button
              key={item.id}
              className={`flex w-full items-center justify-between px-4 py-2 text-left text-sm ${
                i === index ? "bg-amber-500/20" : ""
              }`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => choose(item)}
            >
              <span>{item.title}</span>
              <span className="ml-4 truncate text-xs opacity-50">{item.hint}</span>
            </button>
          ))}
          {items.length === 0 && <p className="px-4 py-3 text-sm opacity-60">No matches.</p>}
        </div>
      </div>
    </div>
  );
}
