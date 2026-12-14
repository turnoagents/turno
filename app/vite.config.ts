import { lstatSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { listenPort } from "@openbot/shared/listen-port";
import { appListenHosts, isLoopbackHost } from "@openbot/shared/this-machine";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { appConfig } from "./src/lib/generated/application-config";

function announceDefaultLocale(): Plugin {
  const locale =
    appConfig.brand.defaultLocale === "en" ||
    appConfig.brand.defaultLocale === "pt-BR"
      ? appConfig.brand.defaultLocale
      : "pt-BR";
  const tag = `<script>window.__OPENBOT_DEFAULT_LOCALE__=${JSON.stringify(locale)};</script>`;
  return {
    name: "openbot-announce-default-locale",
    transformIndexHtml(html) {
      return html.includes("__OPENBOT_DEFAULT_LOCALE__")
        ? html
        : html.replace("</head>", `    ${tag}\n  </head>`);
    },
  };
}

/*
 * Announce the server's port to the two runtimes that serve the app through Vite, and to no other.
 *
 * The dev server and the desktop's `vite preview` serve the app on APP_PORT and proxy `/api` to the
 * server, but under bun that proxy cannot carry a WebSocket (oven-sh/bun#24127), so the app's
 * sockets address the server directly on this port. `socketUrl` reads it off `window`.
 *
 * It is deliberately kept OUT of the built HTML. In production the server serves that same HTML on
 * its own origin and answers the upgrade there, so the socket is same-origin; a baked port would
 * point it at a container port an ingress terminating TLS on 443 does not expose, which is how a
 * build-time constant broke the fleet. The dev injection is gated on `ctx.server` so it never runs
 * during `vite build`; `vite preview` serves the static build unchanged and so is handled by its
 * own middleware below.
 */
function announceServerPort(port: number): Plugin {
  const tag = `<script>window.__OPENBOT_WS_PORT__=${JSON.stringify(String(port))};</script>`;
  const inject = (html: string) =>
    html.includes("__OPENBOT_WS_PORT__")
      ? html
      : html.replace("</head>", `    ${tag}\n  </head>`);
  return {
    name: "openbot-announce-server-port",
    transformIndexHtml(html, ctx) {
      return ctx.server ? inject(html) : html;
    },
    configurePreviewServer(server) {
      const indexPath = path.resolve(__dirname, "dist", "index.html");
      server.middlewares.use((request, response, next) => {
        const requestPath = (request.url ?? "/").split("?")[0];
        // Only the SPA entry, and this middleware runs before Vite's own — so everything Vite must
        // still handle has to fall through: a non-GET, an `/api` call the proxy carries to the
        // server (extension-less GETs like `/api/bots` included), and an asset with a file
        // extension. What is left is a navigation, which gets the app shell with the port announced.
        if (
          request.method !== "GET" ||
          requestPath.startsWith("/api") ||
          /\.[^/]+$/.test(requestPath)
        ) {
          return next();
        }
        let html: string;
        try {
          html = readFileSync(indexPath, "utf8");
        } catch {
          return next();
        }
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(inject(html));
      });
    },
  };
}

/*
 * The same address and the same proxy whether this is the dev server or the preview of a build.
 *
 * `preview` is a separate config key with its own defaults, so a deployment that serves the built
 * app rather than the dev server gets no `/api` proxy unless it is repeated here. A desktop install
 * serves the build, and without this every call it makes returns the app's own HTML.
 */
const appPort = listenPort(process.env.APP_PORT, 3010);
if (!appPort.ok) {
  throw new Error(appPort.reason.replace(/^PORT /, "APP_PORT "));
}
const apiPort = listenPort(process.env.SERVER_PORT, 3001);
if (!apiPort.ok) {
  throw new Error(apiPort.reason.replace(/^PORT /, "SERVER_PORT "));
}

/**
 * Only this machine, unless the deployment names an address beyond it (`appListenHosts`).
 *
 * The dev server passes `/api` to the server from this machine, and a single-user server admits a
 * caller from this machine as its administrator, so a dev server anybody on the network could open
 * handed them that. Refused here rather than by listening on one loopback, because Vite takes one
 * address and both loopbacks have to answer (see `serving`). Read from the root `.env` as well as the
 * environment, as the server reads it.
 */
export function thisMachineOnly(
  environment: Record<string, string | undefined>,
): Plugin {
  const beyond = appListenHosts(environment)[0] === "::";
  const refuseOthers = (
    request: IncomingMessage,
    response: ServerResponse,
    next: () => void,
  ) => {
    if (beyond || isLoopbackHost(request.socket.remoteAddress ?? "")) {
      next();
      return;
    }
    response.statusCode = 403;
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end(
      "This Turno only answers on the computer it runs on. Open it there.",
    );
  };
  return {
    name: "openbot-this-machine-only",
    configureServer(server) {
      server.middlewares.use(refuseOthers);
    },
    configurePreviewServer(server) {
      server.middlewares.use(refuseOthers);
    },
  };
}

const serving = {
  // Both loopbacks, which is what `::` gets you: Node opens a dual-stack socket, so 127.0.0.1 and
  // ::1 both answer. Left to itself Vite binds whichever one this runtime resolves `localhost`
  // to, which is ::1 under Node and 127.0.0.1 under bun, and the other address is then refused.
  // Whoever is told the URL has no way to know which they were given.
  // Empty APP_PORT=/SERVER_PORT= is unset (compose / leftover .env), not NaN — same trap as Bot PORT.
  host: "::",
  port: appPort.port,
  strictPort: true,
  proxy: {
    "/api": {
      target: `http://localhost:${apiPort.port}`,
    },
  },
};

type RouteSplitGroupings = Array<
  Array<
    "component" | "pendingComponent" | "errorComponent" | "notFoundComponent"
  >
>;

const componentRouteSplit: RouteSplitGroupings = [["component"]];

export function selectedRouteSplitBehavior({
  routeId,
}: {
  routeId: string;
}): RouteSplitGroupings | undefined {
  if (routeId === "/" || routeId.startsWith("/__root")) {
    return undefined;
  }
  return componentRouteSplit;
}

export const routeCodeSplittingOptions = {
  defaultBehavior: [],
  splitBehavior: selectedRouteSplitBehavior,
};

function normalizedModuleId(id: string): string {
  return id.replaceAll("\\", "/");
}

function routeComponentSplitPath(id: string): string | undefined {
  const normalized = normalizedModuleId(id);
  const [filePath, query = ""] = normalized.split("?");
  if (new URLSearchParams(query).get("tsr-split") !== "component") {
    return undefined;
  }
  const routesMarker = "/src/routes/";
  const routesIndex = filePath.lastIndexOf(routesMarker);
  if (routesIndex === -1) {
    return undefined;
  }
  return filePath.slice(routesIndex + routesMarker.length);
}

export function selectOpenBotManualChunk(id: string): string | undefined {
  const normalized = normalizedModuleId(id);
  if (normalized.endsWith("/src/i18n/locales/pt-BR.json")) {
    return "locale-pt-br";
  }
  if (
    normalized.includes("/@tiptap/") ||
    normalized.includes("/prosemirror-") ||
    normalized.includes("/linkifyjs/") ||
    normalized.includes("/src/components/office/tiptap-doc-editor")
  ) {
    return "office-tiptap";
  }
  if (
    normalized.includes("/@univerjs/") ||
    normalized.includes("/@wendellhu/redi/") ||
    normalized.includes("/@flatten-js/interval-tree/") ||
    normalized.includes("/ot-json1/") ||
    normalized.includes("/ot-text-unicode/") ||
    normalized.includes("/kdbush/") ||
    normalized.includes("/franc-min/") ||
    normalized.includes("/src/components/office/univer-sheet-editor")
  ) {
    return "office-univer";
  }
  if (
    normalized.includes("/recharts/") ||
    normalized.includes("/victory-vendor/") ||
    normalized.includes("/src/lib/copilot/a2ui-chart.") ||
    normalized.includes("/src/lib/copilot/a2ui-explorer.")
  ) {
    return "charts-recharts";
  }
  if (
    normalized.includes("/@xyflow/") ||
    normalized.includes("/src/components/boards/board-canvas") ||
    normalized.includes("/src/components/boards/flow-nodes") ||
    normalized.includes("/src/components/routines/routine-flow-view")
  ) {
    return "boards-flow";
  }
  const routePath = routeComponentSplitPath(id);
  if (!routePath) {
    return undefined;
  }
  if (routePath === "sign.tsx") {
    return "route-sign";
  }
  if (
    routePath === "_authed.tsx" ||
    routePath === "_authed/_app.tsx" ||
    routePath.startsWith("_authed/_app/channel/")
  ) {
    return "route-chat-core";
  }
  if (routePath.startsWith("_authed/admin/")) {
    return "route-admin";
  }
  if (routePath.startsWith("_authed/settings/")) {
    return "route-settings";
  }
  if (
    routePath.startsWith("_authed/_app/") ||
    routePath === "_authed/onboarding.tsx"
  ) {
    return "route-app-secondary";
  }
  return undefined;
}

/*
 * ONE COPY OF SHIKI (#401). Our code blocks use `@streamdown/code`, on Shiki 4; CopilotKit's own
 * markdown brings Streamdown 1.6, on Shiki 3. Two copies meant two of every grammar chunk (wasm,
 * cpp, emacs-lisp… twice). Streamdown 1.6 calls only what Shiki 4 still has (`createHighlighter`,
 * `bundledLanguages`, `codeToTokens`, the JavaScript engine and `shiki/langs/*.mjs`), so every
 * `shiki` import is resolved from where `@streamdown/code` finds it.
 */
/*
 * NO DIAGRAM RENDERER (#407). Streamdown bundles a mermaid renderer for ```mermaid fences, and that
 * chunk carries its own copy of Zod, which builds validators with `new Function`. Keeping it would
 * mean `'unsafe-eval'` on the whole page, and a chat draws text a model wrote from content the web
 * can shape: the one place where an injected string would become code. The product draws no
 * diagrams, so the import resolves to `src/lib/no-mermaid.ts` and the fence is drawn as code.
 */
function noMermaid(): Plugin {
  return {
    name: "openbot-no-mermaid",
    resolveId(source) {
      // The virtual name `transform` writes in place of Streamdown's renderer.
      if (source === "openbot:no-mermaid") {
        return path.resolve(__dirname, "src/lib/no-mermaid.ts");
      }
      return null;
    },
    enforce: "pre",
    /*
     * The renderer is a STATIC import in the package's own chunk — Vite turned Streamdown's `lazy` into
     * `import { M } from "./mermaid-<hash>.js"` — so no component override can stop it: it is loaded
     * and evaluated (its Zod compiling with `new Function`) whether a fence exists or not. Rewriting
     * the specifier to a local stub is the only place that holds.
     */
    transform(code, id) {
      if (process.env.DEBUG_IDS && /mermaid/.test(code)) {
        console.log("STREAMDOWN-ID", id);
      }
      // The package resolves through `node_modules/.bun/streamdown@…/node_modules/streamdown/dist/`.
      if (!id.includes("/streamdown/dist/")) return null;
      if (!/mermaid-[A-Za-z0-9_-]+\.js/.test(code)) return null;
      const rewritten = code.replace(
        /(["'])\.\/mermaid-[A-Za-z0-9_-]+\.js\1/g,
        (match) => `${match[0]}openbot:no-mermaid${match[0]}`,
      );
      return rewritten === code ? null : { code: rewritten, map: null };
    },
  };
}

/*
 * ONE STREAMDOWN, AND NO DIAGRAM RENDERER (#407). `@copilotkit/react-core` brings its own copy of
 * Streamdown (1.6), and THAT copy depends on `mermaid` and `katex`; the app's own is 2.6. The copy
 * was being bundled for the dependency alone, carrying a diagram renderer whose Zod compiles with
 * `new Function` — which is what would have forced `'unsafe-eval'` on the page. Resolving every
 * `streamdown` import to the app's copy removes it; the patched 2.6 does not import mermaid at all
 * (`patches/streamdown@2.6.0.patch`). The same shape as `oneShiki` below, and for the same reason:
 * two copies of one library cost twice and can disagree.
 */
/*
 * ONE ZOD (#407). The app calls `z.config({ jitless: true })` so that a policy without
 * `'unsafe-eval'` holds, but the setting lives in the module instance it was called on. A second
 * copy, pulled in by another dependency, kept Zod's own `supportsEval` probe — `new Function("")`,
 * run once at load — and that probe is the one violation left in the whole app. Every `zod` import
 * resolving to one file means one instance, and one setting.
 */
function oneZod(): Plugin {
  let anchor: Promise<string | undefined> | undefined;
  return {
    name: "openbot-one-zod",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/^zod(?:\/|$)/.test(source)) return null;
      // ZOD 3 IS LEFT WHERE IT IS. Only Zod 4 has the `new Function` probe that jitless turns off, and
      // a library written for Zod 3 breaks on Zod 4's API ("Cannot read properties of undefined
      // (reading 'call')" on the home screen of beta.3). So only an import that would land on a Zod 4
      // copy is sent to the app's one instance.
      const own = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      // `zod/v4…` inside a Zod 3.25 package IS Zod 4 (3.25 ships it under that path), with the same
      // probe, so it still goes to the one instance; only Zod 3's own API stays put.
      if (
        own &&
        /[\\/]zod@3\./.test(own.id) &&
        !/^zod\/v4(?:\/|$)/.test(source)
      )
        return null;
      anchor ??= this.resolve(
        "zod",
        path.resolve(__dirname, "src/lib/zod-jitless.ts"),
        { skipSelf: true },
      ).then((resolved) => resolved?.id);
      const from = await anchor;
      if (!from) return null;
      return this.resolve(source, from, { ...options, skipSelf: true });
    },
  };
}

function oneStreamdown(): Plugin {
  return {
    name: "openbot-one-streamdown",
    enforce: "pre",
    // BUILD ONLY. In `vite dev` an import resolved to a file path skips the dependency
    // pre-bundling, so Streamdown's CommonJS dependencies (style-to-js) were served raw and the app
    // did not mount ("does not provide an export named 'default'"). The policy this plugin serves is
    // the built app's; the dev server keeps Vite's own resolution and pre-bundling.
    apply: "build",
    resolveId(source) {
      // Every `import ... from "streamdown"` in the graph, whatever brought it, is the app's own.
      if (source !== "streamdown") return null;
      return path.resolve(__dirname, "node_modules/streamdown/dist/index.js");
    },
  };
}

function oneShiki(): Plugin {
  let anchor: Promise<string | undefined> | undefined;
  return {
    name: "openbot-one-shiki",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/^shiki(?:\/|$)/.test(source)) return null;
      anchor ??= this.resolve(
        "@streamdown/code",
        path.resolve(__dirname, "src/lib/markdown.tsx"),
        { skipSelf: true },
      ).then((resolved) => resolved?.id);
      const from = await anchor;
      if (!from) return null;
      return this.resolve(source, from, { ...options, skipSelf: true });
    },
  };
}

export const routeBuildRollupOutputOptions = {
  onlyExplicitManualChunks: true,
  manualChunks: selectOpenBotManualChunk,
};

/*
 * A CACHE OF ITS OWN, INSIDE THIS CHECKOUT (#477, phase 1).
 *
 * Vite's dependency cache defaults to `app/node_modules/.vite`. In a worktree that `node_modules` is
 * a symlink to the main checkout's, so every worktree and every parallel run shares one directory.
 * Two dev servers building it at once each rewrite `deps/` under the other: the browser then loads a
 * chunk whose hash no longer exists and Vite answers `504 Outdated Optimize Dep`, and an e2e run
 * dies mid-scenario with a page that never fills a field. Measured on 23/11: two `caminho-real` runs
 * in parallel, one 6/2 and one 0/8, the failing one with a wall of 504s.
 *
 * The cache belongs to the checkout that runs the server, not to the dependency folder: here it is
 * `app/node_modules/.vite` itself when that is a real directory (a plain checkout), and
 * `<checkout>/app/.vite` when `node_modules` is the shared symlink. Nothing else changes; a normal
 * developer checkout keeps the path it always had.
 */
function viteCacheDir(appDir: string): string | undefined {
  // The folder itself is asked, not `.vite` inside it: on a first run `.vite` does not exist yet.
  const dependencies = lstatSync(path.resolve(appDir, "node_modules"), {
    throwIfNoEntry: false,
  });
  return dependencies?.isSymbolicLink()
    ? path.resolve(appDir, ".vite")
    : undefined;
}

const cacheDir = viteCacheDir(__dirname);

export default defineConfig({
  // Absent means Vite's own default, `node_modules/.vite`, which a plain checkout keeps.
  ...(cacheDir ? { cacheDir } : {}),
  plugins: [
    thisMachineOnly(loadEnv("", path.resolve(__dirname, ".."), "")),
    announceDefaultLocale(),
    announceServerPort(apiPort.port),
    oneZod(),
    oneStreamdown(),
    noMermaid(),
    tanstackRouter({
      autoCodeSplitting: true,
      codeSplittingOptions: routeCodeSplittingOptions,
    }),
    react(),
    tailwindcss(),
    oneShiki(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    /*
     * ONE AG-UI IN THE PAGE. Since 1.0.3 @ag-ui/client takes zod as a peer, and @copilotkit/core
     * depends on zod 3 where the app is on zod 4, so the install holds a copy of AG-UI for each and
     * the page would carry both, one for CopilotKit's core and one for the rest of react-core. Every
     * import of AG-UI is the app's own (`@ag-ui/client` in package.json, the version react-core
     * ships), as tsconfig.json types it.
     */
    dedupe: ["@ag-ui/client", "@ag-ui/core"],
  },
  server: serving,
  preview: serving,
  build: {
    sourcemap: process.env.VITE_LOCAL_CHECK === "1" ? false : undefined,
    reportCompressedSize: process.env.VITE_LOCAL_CHECK !== "1",
    /*
     * THE BRAND MARKS STAY FILES (#401). Vite inlines any asset under 4 kB into the script, and most
     * of the 280 marks are under it: they would all be back in the main script as data URIs.
     */
    assetsInlineLimit: (file: string) =>
      normalizedModuleId(file).includes("/shared/marks/") ? false : undefined,
    rollupOptions: {
      output: routeBuildRollupOutputOptions,
    },
  },
});
