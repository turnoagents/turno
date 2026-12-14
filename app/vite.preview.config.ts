import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig, mergeConfig, type UserConfig } from "vite";
import baseConfig from "./vite.config";

/**
 * The site's static app preview, built beside the product rather than into it.
 *
 * The main app keeps its own entry and bundle: this config changes the input to `preview.html`,
 * writes to `dist-preview`, and makes every asset relative so the folder can sit under a site path
 * (`/app-preview/`) without knowing the host. The preview imports the product's components and
 * styles; the product never imports the preview.
 */
const require = createRequire(import.meta.url);

export default defineConfig(() => {
  const base = baseConfig as UserConfig;
  return mergeConfig(base, {
    base: "./",
    resolve: {
      /*
       * EXACTLY THE v2 ENTRY, AND THE REST OF IT STAYS REAL. The stub only replaces the composer's
       * attachment hook; every other name the product now imports from v2 (useCopilotKit, the
       * chat configuration, the renderers) comes from the package itself through
       * `copilotkit-real-v2`, so the preview builds as the product grows. `/v2/context` and the
       * other sub-entries are not touched.
       */
      alias: [
        {
          find: /^@copilotkit\/react-core\/v2$/,
          replacement: path.resolve(__dirname, "src/preview/copilot-stub.ts"),
        },
        {
          find: /^copilotkit-real-v2$/,
          replacement: path.join(
            path.dirname(require.resolve("@copilotkit/react-core/v2")),
            "index.mjs",
          ),
        },
      ],
    },
    build: {
      outDir: "dist-preview",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: path.resolve(__dirname, "preview.html"),
        },
      },
    },
  });
});
