import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * The pilot's bench: a Vite root of its own, outside the app, that imports the app's components and
 * stylesheet through the same `@/` alias. Nothing here is in the app's build or in its tsconfig.
 *
 * React and the Vite plugins belong to the app package (`app/node_modules`), so they are resolved
 * from there instead of from this folder — that is the price of living outside `app/`.
 *
 *   bun --bun app/node_modules/vite/bin/vite.js --config scripts/design/preview/vite.config.ts
 */
const here = dirname(fileURLToPath(import.meta.url));
const appRequire = createRequire(resolve(here, "../../../app/package.json"));
const react = appRequire("@vitejs/plugin-react").default;
const tailwindcss = appRequire("@tailwindcss/vite").default;

export default {
  root: here,
  // Outside the repo: the cache is not source, and the linter should never see it.
  cacheDir: join(tmpdir(), "figma-preview-vite"),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^react$/, replacement: appRequire.resolve("react") },
      {
        find: /^react\/jsx-runtime$/,
        replacement: appRequire.resolve("react/jsx-runtime"),
      },
      {
        find: /^react\/jsx-dev-runtime$/,
        replacement: appRequire.resolve("react/jsx-dev-runtime"),
      },
      { find: /^react-dom$/, replacement: appRequire.resolve("react-dom") },
      {
        find: /^react-dom\/client$/,
        replacement: appRequire.resolve("react-dom/client"),
      },
      {
        find: /^@tabler\/icons-react$/,
        replacement: appRequire.resolve("@tabler/icons-react"),
      },
      {
        find: /^react-i18next$/,
        replacement: appRequire.resolve("react-i18next"),
      },
      { find: /^i18next$/, replacement: appRequire.resolve("i18next") },
      { find: "@", replacement: resolve(here, "../../../app/src") },
    ],
  },
  server: { host: "127.0.0.1", port: 4981 },
  build: { outDir: resolve(here, "dist"), emptyOutDir: true },
};
