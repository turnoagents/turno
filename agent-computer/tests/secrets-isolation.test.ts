import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretFiles } from "../src/secrets";
import { createWorkspaces } from "../src/workspaces";

/**
 * #153: what "Only this Bot" means once the value is a file on the computer.
 *
 * The server enforces the scope when it decides WHETHER to materialise a value: `findLive` answers a
 * Bot-wide row only to that Bot, and a person-wide one to every Bot of the person. That is the whole
 * boundary as long as the value never touches a filesystem another Bot's command can read.
 *
 * It does. `secrets.ts` writes every secret under one root (`/var/lib/openbot-secrets` by default),
 * one directory per secret id, and the command that runs in `shell.ts` is an ordinary process of the
 * computer: same OS user, no mount namespace of its own. `workspaces.ts` gives each Bot a folder for
 * its FILE TOOLS, and says in as many words that a command can still read any path the container can.
 *
 * The two tests at the bottom are the audit: a person-wide secret is readable by the person's other
 * Bots (which its scope allows), and a Bot-only secret is not (which its scope promises). The second
 * one is RED on `c6b94b52`; it is the proof that the promise is currently a label, not a boundary.
 * Fixing it means removing the shared path (a user or mount per seat, or no file at all) — a decision
 * for the CEO, not a change this audit makes.
 *
 * WHY A TEMPORARY ROOT. The layout is the one production uses, but under `mkdtemp`, so the test never
 * reads or writes a real secret and leaves nothing behind. The command runs as the same user that
 * wrote the file, exactly as `agent-computer` runs as root and its shell as root.
 */
let root: string;
let secretsRoot: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "secret-isolation-"));
  secretsRoot = join(root, "openbot-secrets");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const PERSON_VALUE = "person-wide-value";
const AGENT_VALUE = "agent-only-value";

/**
 * Bot A's command, on the computer where Bot B's two secrets were just written.
 *
 * `separate` is on, which is the strongest the workspace layer offers: each Bot has its own folder.
 * It changes nothing here, because the secret root is outside every workspace on purpose.
 */
async function onOneComputer() {
  const files = createSecretFiles(secretsRoot);
  const expiresAt = Date.now() + 60_000;
  await files.put({
    id: "secret-person",
    name: "SHARED_TOKEN",
    value: PERSON_VALUE,
    expiresAt,
  });
  await files.put({
    id: "secret-agent",
    name: "PRIVATE_TOKEN",
    value: AGENT_VALUE,
    expiresAt,
  });

  const workspaces = createWorkspaces(join(root, "workspaces"), true, {
    PATH: process.env.PATH,
  });
  const botA = await workspaces.for("bot-a");
  const botB = await workspaces.for("bot-b");
  return {
    botA,
    botB,
    close: () => {
      botA.shell.dispose();
      botB.shell.dispose();
    },
  };
}

describe("what a Bot's command can see of another Bot's secret", () => {
  test("a person-wide secret is readable by the person's other Bots, as its scope promises", async () => {
    const { botA, close } = await onOneComputer();
    try {
      const path = join(secretsRoot, "secret-person", "SHARED_TOKEN");
      const result = await botA.shell.run({ command: `cat '${path}'` });
      expect(result.stdout).toContain(PERSON_VALUE);
    } finally {
      close();
    }
  });

  // Known limitation of #153: the file is on the same computer as the other Bot. `test.failing`
  // keeps the suite green and turns red the day the isolation is fixed, which is the signal to
  // remove `.failing`.
  test.failing("a Bot-only secret is NOT readable by another Bot", async () => {
    const { botA, close } = await onOneComputer();
    try {
      const path = join(secretsRoot, "secret-agent", "PRIVATE_TOKEN");
      const result = await botA.shell.run({ command: `cat '${path}'` });
      // The file is 0600 and its folder 0700, but the command is the same OS user that wrote it.
      expect(result.stdout).not.toContain(AGENT_VALUE);
    } finally {
      close();
    }
  });

  test.failing("another Bot cannot even list the Bot-only secret's folder", async () => {
    const { botA, close } = await onOneComputer();
    try {
      const result = await botA.shell.run({
        command: `ls '${secretsRoot}'`,
      });
      expect(result.stdout).not.toContain("secret-agent");
    } finally {
      close();
    }
  });
});
