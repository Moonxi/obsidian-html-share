import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores([
    "node_modules",
    "tests/**",
    "fixtures/**",
    "docs/**",
    "main.js",
    "plugin/main.js",
    "plugin/esbuild.config.mjs",
    "eslint.config.mjs",
  ]),
  ...obsidianmd.configs.recommended,
  {
    files: ["plugin/src/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: "./plugin/tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "obsidianmd/sample-names": "off",
      "obsidianmd/ui/sentence-case": [
        "error",
        {
          acronyms: ["HTML", "API", "URL", "ID", "PDF", "CSS", "OK", "D1", "HTTP", "HTTPS", "OG", "UI"],
          brands: ["Obsidian", "Cloudflare", "MoonXi", "GitHub"],
        },
      ],
    },
  },
  {
    files: ["worker/src/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: "./worker/tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
]);
