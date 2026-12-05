import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig(
  globalIgnores(["node_modules", "main.js", "package.json", "package-lock.json", "tsconfig.json", "versions.json", "fixtures", "docs"]),
  {
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: {
        projectService: { allowDefaultProject: ["eslint.config.mts", "manifest.json"] },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".json"],
      },
    },
  },
  ...obsidianmd.configs.recommended,
  {
    files: ["src/cli.ts", "src/**/*.test.ts"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // A command-line tool, never loaded by Obsidian.
    files: ["src/cli.ts"],
    rules: { "obsidianmd/no-nodejs-modules": "off", "obsidianmd/rule-custom-message": "off" },
  },
  {
    // node:test runs the promises test() returns.
    files: ["src/**/*.test.ts"],
    rules: { "@typescript-eslint/no-floating-promises": "off" },
  },
  {
    // The declarative settings API needs Obsidian 1.13; the plugin supports 1.5.
    files: ["src/main.ts"],
    rules: { "obsidianmd/settings-tab/prefer-setting-definitions": "off" },
  },
);
