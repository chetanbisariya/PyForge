import { describe, expect, it } from "vitest";
import {
  basename,
  flattenFiles,
  fuzzyScore,
  languageFor,
  matchesShortcut,
  parseShortcut,
  replaceInText,
  searchInText,
  sortTree,
  validatePackageSpec,
} from "../lib/utils";
import type { FileNode } from "../types";

describe("paths & language", () => {
  it("basename handles posix and windows separators", () => {
    expect(basename("/a/b/main.py")).toBe("main.py");
    expect(basename("C:\\proj\\main.py")).toBe("main.py");
  });
  it("languageFor maps python and friends", () => {
    expect(languageFor("x.py")).toBe("python");
    expect(languageFor("pyproject.toml")).toBe("toml");
    expect(languageFor("unknown.xyz")).toBe("plaintext");
  });
});

describe("file tree", () => {
  const tree: FileNode[] = [
    { name: "b.py", path: "/b.py", isDir: false },
    { name: "src", path: "/src", isDir: true, children: [{ name: "a.py", path: "/src/a.py", isDir: false }] },
    { name: "a.py", path: "/a.py", isDir: false },
  ];
  it("sorts directories first", () => {
    expect(sortTree(tree).map((n) => n.name)).toEqual(["src", "a.py", "b.py"]);
  });
  it("flattens files recursively", () => {
    expect(flattenFiles(tree).map((n) => n.path).sort()).toEqual(["/a.py", "/b.py", "/src/a.py"]);
  });
});

describe("fuzzy search", () => {
  it("matches subsequences and rejects non-matches", () => {
    expect(fuzzyScore("mnpy", "main.py")).toBeGreaterThan(0);
    expect(fuzzyScore("xyz", "main.py")).toBe(-1);
    expect(fuzzyScore("", "anything")).toBe(0);
  });
  it("prefers word-boundary matches", () => {
    expect(fuzzyScore("mp", "main.py")).toBeGreaterThan(fuzzyScore("mp", "example.py"));
  });
});

describe("shortcuts", () => {
  it("parses modifiers", () => {
    expect(parseShortcut("Ctrl+Shift+P")).toEqual({ ctrl: true, shift: true, alt: false, key: "p" });
  });
  it("matches keyboard events exactly", () => {
    const ev = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, key: "s" };
    expect(matchesShortcut("Ctrl+S", ev)).toBe(true);
    expect(matchesShortcut("Ctrl+Shift+S", ev)).toBe(false);
    expect(matchesShortcut("Ctrl+`", { ...ev, key: "`" })).toBe(true);
  });
});

describe("package spec validation (pip safety)", () => {
  it("accepts normal specs", () => {
    expect(validatePackageSpec("requests")).toBe(true);
    expect(validatePackageSpec("django>=4.2")).toBe(true);
    expect(validatePackageSpec("uvicorn[standard]==0.30.0")).toBe(true);
  });
  it("rejects shell injection attempts", () => {
    expect(validatePackageSpec("requests; rm -rf /")).toBe(false);
    expect(validatePackageSpec("$(curl evil)")).toBe(false);
    expect(validatePackageSpec("--index-url http://evil")).toBe(false);
  });
});

describe("search & replace", () => {
  const text = "Hello world\nhello PyForge\nHELLO again";
  it("finds case-insensitive hits with positions", () => {
    const hits = searchInText("/a.py", text, "hello", false);
    expect(hits).toHaveLength(3);
    expect(hits[1]).toMatchObject({ line: 2, column: 1 });
  });
  it("respects case sensitivity", () => {
    expect(searchInText("/a.py", text, "hello", true)).toHaveLength(1);
  });
  it("replaces and counts", () => {
    const { content, count } = replaceInText(text, "hello", "hi", false);
    expect(count).toBe(3);
    expect(content).toContain("hi PyForge");
  });
});
