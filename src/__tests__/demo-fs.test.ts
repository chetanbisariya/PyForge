import { beforeEach, describe, expect, it } from "vitest";
import { DEMO_ROOT, DemoFs } from "../lib/filesystem";

// Minimal localStorage stub for the node test environment.
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
});

describe("DemoFs (browser sample workspace)", () => {
  it("seeds a sample project and builds a tree", async () => {
    const fs = new DemoFs();
    const tree = await fs.tree();
    const names = tree.map((n) => n.name);
    expect(names).toContain("main.py");
    expect(names).toContain("tests");
    expect(await fs.read(`${DEMO_ROOT}/main.py`)).toContain("def main");
  });

  it("supports create/write/rename/delete and persists", async () => {
    const fs = new DemoFs();
    await fs.createFile(`${DEMO_ROOT}/scratch.py`);
    await fs.write(`${DEMO_ROOT}/scratch.py`, "x = 1\n");
    await fs.rename(`${DEMO_ROOT}/scratch.py`, `${DEMO_ROOT}/renamed.py`);
    expect(await fs.read(`${DEMO_ROOT}/renamed.py`)).toBe("x = 1\n");
    // A fresh instance reads the persisted state.
    const fs2 = new DemoFs();
    expect(await fs2.read(`${DEMO_ROOT}/renamed.py`)).toBe("x = 1\n");
    await fs2.remove(`${DEMO_ROOT}/renamed.py`);
    await expect(fs2.read(`${DEMO_ROOT}/renamed.py`)).rejects.toThrow();
  });

  it("searches across files", async () => {
    const fs = new DemoFs();
    const hits = await fs.search("def greet", true);
    expect(hits.some((h) => h.path.endsWith("greeter.py"))).toBe(true);
  });
});
