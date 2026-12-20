import type { Config } from "tailwindcss";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        forge: { 500: "#f59e0b", 600: "#d97706" },
        ink: { 850: "#161b22", 900: "#0d1117", 950: "#010409" },
      },
      fontFamily: { mono: ["'JetBrains Mono'", "ui-monospace", "monospace"] },
    },
  },
  plugins: [],
} satisfies Config;
