#!/usr/bin/env bun
/**
 * M6 acceptance battery. Runs the automated groups against a dedicated, migrated PostgreSQL
 * database and prints one line per group. The login rows (ChatGPT, Claude, Google/xAI) are M5b/M5c
 * and are reported as pending, never as a pass.
 *
 *   createdb nexus_m6_test
 *   DATABASE_URL=postgres://.../nexus_m6_test bun server/scripts/migrate.ts
 *   M6_DATABASE_URL=postgres://.../nexus_m6_test bun scripts/m6-acceptance.ts
 *   M6_DATABASE_URL=... bun scripts/m6-acceptance.ts --browser   # also the 1440/390 screens
 *
 * The real kill is not run here: it needs a private server PID, a private Hermes container and the
 * two restart commands, documented in `M6-ACEITE-MATRIZ.md`.
 */
import { randomBytes } from "node:crypto";

const database =
  process.env.M6_DATABASE_URL?.trim() || process.env.TEST_DATABASE_URL?.trim();
if (!database) {
  console.error(
    "M6_DATABASE_URL (or TEST_DATABASE_URL) must point at a dedicated, migrated test database.",
  );
  process.exit(2);
}
const key =
  process.env.KEY_ENCRYPTION_KEY?.trim() || randomBytes(32).toString("base64");
const browser = process.argv.includes("--browser");

const groups = [
  {
    id: "M1-M5 platform (identity, MCP approval, restart, journal, profiles)",
    files: [
      "server/tests/execution-identity.test.ts",
      "server/tests/mcp-approval.integration.test.ts",
      "server/tests/m4-restart.integration.test.ts",
      "server/tests/hermes-runs.integration.test.ts",
      "server/tests/hermes-profiles.test.ts",
      "server/tests/approval-disconnect-schema.integration.test.ts",
      "server/tests/local-persistence.integration.test.ts",
      "server/tests/approvals-policy.integration.test.ts",
      "server/tests/config.test.ts",
    ],
    env: {},
  },
  {
    id: "Hermes bridge (stream, order, stop, resume, reconcile, redaction)",
    files: ["agent-hermes/tests"],
    env: {},
  },
  {
    id: "App conversation (approval card, run state)",
    files: [
      "app/tests/hermes-approval.test.tsx",
      "app/tests/hermes-run-status.test.tsx",
      "app/tests/approval-words.test.tsx",
    ],
    env: {},
  },
  ...(browser
    ? [
        {
          id: "Screen matrix (1440 light, 390 dark)",
          files: ["app/tests/m6-acceptance-states.test.tsx"],
          env: {
            OPENBOT_APP_BROWSER: "1",
            ...(process.env.M6_SHOTS
              ? { OPENBOT_APP_SHOTS: process.env.M6_SHOTS }
              : {}),
          },
        },
      ]
    : []),
];

let failed = 0;
const first = Bun.spawnSync(["bun", "--version"], { stdout: "pipe" });
if (first.exitCode !== 0) {
  console.error("bun is not available");
  process.exit(2);
}

for (const group of groups) {
  const result = Bun.spawnSync(["bun", "test", ...group.files], {
    env: {
      ...process.env,
      DATABASE_URL: database,
      TEST_DATABASE_URL: database,
      KEY_ENCRYPTION_KEY: key,
      ...group.env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  const pass = output.match(/(\d+) pass/)?.[1] ?? "?";
  const fail = output.match(/(\d+) fail/)?.[1] ?? "?";
  const ok = result.exitCode === 0;
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${group.id}: ${pass} pass, ${fail} fail`,
  );
  if (!ok) console.log(output.split("\n").slice(-30).join("\n"));
}

console.log(
  "PENDING M5b/M5c: ChatGPT login, Claude login, Google/xAI (plan tests 15-17).",
);
console.log(
  "MANUAL: real kill -9 of the private server + Hermes (server/scripts/hermes-m6-kill.ts).",
);
process.exit(failed ? 1 : 0);
