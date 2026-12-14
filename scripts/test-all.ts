/**
 * The suite, with the app's files isolated from each other.
 *
 * WHY TWO RUNS. The app's UI tests share one bun process by default, so a module mock, a global
 * `fetch` stub or a language left behind by one file changes the next file's result — the
 * "passes alone, fails in the suite" failures the app cannot afford. `bun test --isolate` gives
 * every file a fresh global and module registry, and Bun 1.4.4 does not read that option from
 * `bunfig.toml`, so it has to be a command line. The rest of the suite (server, workers, desktop)
 * keeps the faster shared process it was written for.
 *
 * The arguments (`--shard`, `--timings`, a file filter) go to both runs. The counts are summed into
 * one summary line, because `scripts/test-ci.ts` reads the last "Ran N tests across" line for the
 * floor and for each shard's record.
 */

const args = process.argv.slice(2);
const summary = /Ran (\d+) tests? across (\d+) files?/;

/** Bun's output for the whole suite is large; wait for the pipe instead of truncating it on exit. */
async function writeStderr(text: string) {
  if (!text) return;
  if (process.stderr.write(text)) return;
  await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
}

async function run(command: string[]) {
  const proc = Bun.spawn(command, { stdout: "inherit", stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  // Bun writes results and the summary to stderr; echo them in order, as one run did.
  await writeStderr(stderr);
  const found = summary.exec(stderr);
  return {
    code,
    tests: found?.[1] ? Number.parseInt(found[1], 10) : 0,
    files: found?.[2] ? Number.parseInt(found[2], 10) : 0,
    counted: found !== null,
  };
}

/*
 * `./app`, not `app`: bun treats a bare word as a substring filter and would pull in
 * `server/tests/config-github-app.test.ts` and every other file whose name contains "app".
 */
const app = await run(["bun", "test", "--isolate", "./app", ...args]);
const rest = await run([
  "bun",
  "test",
  "--path-ignore-patterns=app/**",
  ...args,
]);

/*
 * The synthetic line is what the CI floor reads. It counts only a run that printed its own summary:
 * a file that threw on import takes its tests with it, and reporting a smaller total is exactly how
 * the floor notices.
 */
await writeStderr(
  `\nRan ${app.tests + rest.tests} tests across ${app.files + rest.files} files in 2 runs ` +
    `(app isolated: ${app.tests}, rest: ${rest.tests}).\n`,
);
process.exitCode = app.code !== 0 || rest.code !== 0 ? 1 : 0;
