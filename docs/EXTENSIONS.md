# PyForge Extensions

PyForge extensions are TypeScript modules that register commands (shown in
the command palette) through a small, typed API.

## Anatomy

```ts
import type { Extension } from "../src/modules/extensions";

export const myExtension: Extension = {
  manifest: {
    id: "you.my-extension",
    name: "My Extension",
    version: "0.1.0",
    description: "Does something useful",
  },
  activate(api) {
    api.registerCommand({
      id: "you.my-extension.do-thing",
      title: "My Extension: Do Thing",
      run: () => {
        // your code
      },
    });
  },
};
```

Activate it with `activateExtension(myExtension)` (see the built-in
`pyforge.hello` sample in `src/App.tsx`).

## Status & roadmap

v0.1 ships the in-process registry and API. Planned:

- Loading extensions from `~/.pyforge/extensions`
- A permission model (filesystem, terminal, network) with user consent
- Sandboxed execution (worker/iframe isolation)
- More API surface: editor decorations, status-bar items, sidebar views,
  language providers
