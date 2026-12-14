/**
 * Builds and runs the chat performance benchmark in production mode (`NODE_ENV="production"`).
 *
 * Usage:
 *   bun run scripts/bench/chat-perf.ts
 */

import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "../..");
const appDir = resolve(repoRoot, "app");
const appSrc = resolve(appDir, "src");
const entry = resolve(repoRoot, "scripts/bench/chat-perf-runner.tsx");
const outDir = mkdtempSync(join(appDir, ".bench-tmp-"));
const outFile = join(outDir, "chat-perf-runner.prod.js");

const EXTERNALS = new Set([
  "@happy-dom/global-registrator",
  "happy-dom",
  "maplibre-gl",
]);

try {
  const build = await Bun.build({
    entrypoints: [entry],
    outdir: outDir,
    naming: "chat-perf-runner.prod.js",
    target: "bun",
    minify: true,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    external: [...EXTERNALS],
    plugins: [
      {
        name: "app-alias-and-node-modules",
        setup(b) {
          b.onResolve({ filter: /^react-dom\/client$/ }, () => ({
            path: Bun.resolveSync("react-dom/profiling", appDir),
          }));
          b.onResolve({ filter: /^@\// }, (args) => ({
            path: Bun.resolveSync(resolve(appSrc, args.path.slice(2)), appDir),
          }));
          // Allow scripts/bench/chat-perf-runner.tsx to resolve packages installed in app/node_modules.
          b.onResolve({ filter: /^[^./]/ }, (args) => {
            if (
              EXTERNALS.has(args.path) ||
              args.path.startsWith("node:") ||
              !args.importer.includes("/scripts/bench/")
            ) {
              return undefined;
            }
            try {
              const resolved = Bun.resolveSync(args.path, appDir);
              if (resolved.startsWith("/")) return { path: resolved };
              return undefined;
            } catch {
              return undefined;
            }
          });
          b.onLoad({ filter: /\.css$/ }, () => ({
            contents: "",
            loader: "js",
          }));
          b.onLoad({ filter: /\/app\/src\/lib\/marks\.ts$/ }, () => ({
            contents: "export function markFor() { return null; }\n",
            loader: "ts",
          }));
          b.onLoad(
            { filter: /\/app\/src\/lib\/marks-dark-files\.ts$/ },
            () => ({
              contents: "export function markDarkFor() { return null; }\n",
              loader: "ts",
            }),
          );
        },
      },
    ],
  });

  if (!build.success) {
    for (const log of build.logs) {
      console.error(log);
    }
    process.exit(1);
  }

  const proc = Bun.spawnSync(["bun", "run", outFile], {
    cwd: appDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(proc.exitCode);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
