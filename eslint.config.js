import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "dist-web", "src-tauri", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // Node smoke scripts run outside the browser.
    files: ["scripts/**/*.{ts,mjs,js}"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" },
    },
  },
);
