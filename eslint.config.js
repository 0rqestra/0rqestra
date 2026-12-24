import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/", "**/dist/", "**/release/", "**/coverage/", "apps/desktop/vendor/", "benchmarks/*/results/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // The end-to-end harness (tools/e2e) is plain CommonJS run by Node and Playwright.
    files: ["tools/e2e/**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // The benchmark's starter project (a change task starts from it): its page script runs in a browser.
    files: ["benchmarks/*/starter/public/**/*.js"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // The desktop app's smoke scripts are plain CommonJS run by Electron: Node, and pages through executeJavaScript.
    files: ["apps/desktop/scripts/**/*.cjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
