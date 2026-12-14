/**
 * Parallel incremental TypeScript typecheck across all workspaces.
 *
 * Replaces `bun run --filter '*' --sequential typecheck` by running `generate:app-config` once
 * up front and then running each workspace's `tsc --noEmit` in parallel (capped at 4 concurrent
 * processes for 16 GB Macs) while preserving full strictness and incremental `.tsbuildinfo` caches.
 *
 * Usage:
 *   bun scripts/typecheck-parallel.ts                    # all workspaces + central
 *   bun scripts/typecheck-parallel.ts app server         # only named workspaces
 */

import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

export interface TypecheckTarget {
  name: string;
  cwd: string;
  args: string[];
}

const ALL_TARGETS: TypecheckTarget[] = [
  { name: "app", cwd: resolve(root, "app"), args: ["bunx", "tsc", "--noEmit"] },
  {
    name: "server",
    cwd: resolve(root, "server"),
    args: ["bunx", "tsc", "--noEmit"],
  },
  {
    name: "worker",
    cwd: resolve(root, "worker"),
    args: ["bunx", "tsc", "--noEmit"],
  },
  {
    name: "extension",
    cwd: resolve(root, "extension"),
    args: ["bunx", "tsc", "--noEmit"],
  },
  {
    name: "shared",
    cwd: resolve(root, "shared"),
    args: ["bunx", "tsc", "--noEmit"],
  },
  {
    name: "toolkit",
    cwd: resolve(root, "toolkit"),
    args: ["bunx", "tsc", "--noEmit"],
  },
  {
    name: "central",
    cwd: root,
    args: ["bunx", "tsc", "--noEmit", "-p", "central"],
  },
];

function selectTargets(names: string[]): TypecheckTarget[] {
  if (names.length === 0) return ALL_TARGETS;
  const wanted = new Set(names);
  return ALL_TARGETS.filter((t) => wanted.has(t.name));
}

async function runTarget(target: TypecheckTarget) {
  const started = Date.now();
  const proc = Bun.spawn({
    cmd: target.args,
    cwd: target.cwd,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return {
    name: target.name,
    exitCode,
    ms: Date.now() - started,
    output: `${stdout}\n${stderr}`.trim(),
  };
}

if (import.meta.main) {
  const requested = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const targets = selectTargets(requested);
  if (targets.length === 0) {
    console.error(
      `typecheck-parallel: no matching targets for ${requested.join(", ")}`,
    );
    process.exit(2);
  }

  const gen = Bun.spawnSync({
    cmd: ["bun", "run", "generate:app-config"],
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (gen.exitCode !== 0) process.exit(gen.exitCode ?? 1);

  const concurrency = Math.max(
    1,
    Math.min(4, Number(process.env.TYPECHECK_WORKERS ?? "4") || 4),
  );
  const started = Date.now();
  const results: Awaited<ReturnType<typeof runTarget>>[] = [];
  let idx = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
      while (idx < targets.length) {
        const current = targets[idx++];
        results.push(await runTarget(current));
      }
    }),
  );

  let failed = 0;
  for (const res of results) {
    const secs = (res.ms / 1000).toFixed(2);
    if (res.exitCode !== 0) {
      failed += 1;
      console.error(`\n[FAIL] ${res.name} (${secs}s)\n${res.output}`);
    } else {
      console.log(`  ok ${res.name} (${secs}s)`);
    }
  }
  console.log(
    `typecheck-parallel: ${targets.length} target(s) in ${((Date.now() - started) / 1000).toFixed(2)}s`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

export { ALL_TARGETS, selectTargets };
