/**
 * The phone in WebKit against the computer's real Link, with the negative cases.
 *
 * Starts the proof server (3001/3002), reads the tokens it minted, starts the Rust example that
 * runs `run_computer`, and drives the WebKit harness. The approval, the pause and the revoke go
 * through the same routes the computer's "Access from a phone" screen uses
 * (`/api/remote/phones`), so the test measures the product path, not a shortcut.
 *
 * Test-only. It does not touch the product's UI or start Docker.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { runHarness } from "./browser-harness";

const ROOT = join(import.meta.dir, "..");
const INSTALL = "proof-302-installation-secret-0123456789";
const SECRET = "dev-302-signaling-secret-not-for-production";
const HOST = "alice.pessoa.turnoagents.com";
const SIGNALING = "ws://127.0.0.1:3200/v1/signal";

type Proof = {
  localApi: string;
  server: string;
  remoteHost: string;
  installToken: string;
  personId: string;
  computerId: string;
  computerToken: string;
  endpointId: string;
  endpointSecret: string;
};

type PhoneList = {
  pending: { id: string; name: string; expiresAt: string } | null;
  devices: { id: string; state: string; route: string }[];
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForLine(
  stream: ReadableStream<Uint8Array> | null | undefined,
  needle: string,
  timeoutMs = 30_000,
): Promise<string> {
  const reader = stream?.getReader();
  if (!reader) throw new Error("no stream to read");
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const read = await Promise.race([
      reader.read(),
      sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (read === null) break;
    if (read.done) break;
    buffer += decoder.decode(read.value, { stream: true });
    const line = buffer.split("\n").find((entry) => entry.includes(needle));
    if (line) {
      reader.releaseLock();
      return line;
    }
  }
  throw new Error(`no line containing ${needle}`);
}

async function portBusy(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(500),
    });
    return true;
  } catch {
    return false;
  }
}

async function waitPortFree(port: number, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await portBusy(port))) return;
    await sleep(100);
  }
  throw new Error(`port ${port} stayed busy`);
}

async function ensureCentral(): Promise<{ started: boolean }> {
  if (await portBusy(3200)) return { started: false };
  const child = Bun.spawn(["bash", "central/dev.sh", "start"], {
    cwd: ROOT,
    env: { ...process.env, ACCOUNT_SIGNING_SECRET: SECRET },
    stdout: "ignore",
    stderr: "ignore",
  });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await portBusy(3200)) return { started: true };
    if (child.exitCode !== null)
      throw new Error(`central exited with ${child.exitCode}`);
    await sleep(100);
  }
  throw new Error("the central did not start on 3200");
}

type Rig = {
  proof: Proof;
  mintPhone: (deviceId: string) => Promise<string>;
  phones: () => Promise<PhoneList>;
  register: (deviceId: string) => Promise<void>;
  approve: (deviceId: string) => Promise<void>;
  pause: (deviceId: string) => Promise<void>;
  revoke: (deviceId: string) => Promise<void>;
  waitPending: (deviceId: string, timeoutMs?: number) => Promise<number>;
  /** The Rust example serves one session then returns; the app's supervisor would restart it. */
  restartComputer: () => Promise<void>;
};

async function startComputer(
  proof: Proof,
): Promise<ReturnType<typeof Bun.spawn>> {
  const computer = Bun.spawn(
    [join(ROOT, "desktop/src-tauri/target/debug/examples/phone_e2e_computer")],
    {
      env: {
        ...process.env,
        LINK_SIGNALING_URL: SIGNALING,
        LINK_COMPUTER_TOKEN: proof.computerToken,
        LINK_COMPUTER_ID: proof.computerId,
        LINK_PERSON_ID: proof.personId,
        LINK_ENDPOINT_ID: proof.endpointId,
        LINK_ENDPOINT_SECRET: proof.endpointSecret,
        LINK_SERVER: proof.server,
        LINK_LOCAL_API: proof.localApi,
        LINK_INSTALL_TOKEN: INSTALL,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  await waitForLine(computer.stderr, "COMPUTER-READY", 20_000);
  // Keep the Rust side's later diagnostics visible; the ready line is consumed above.
  const stderr = computer.stderr?.getReader();
  if (stderr) {
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const read = await stderr.read();
        if (read.done) return;
        for (const line of decoder.decode(read.value).split("\n"))
          if (line.trim()) console.log(`  computer: ${line}`);
      }
    })();
  }
  await sleep(500);
  return computer;
}

function localHeaders(): Record<string, string> {
  return { "x-openbot-install-token": INSTALL };
}

async function withRig(
  name: string,
  work: (rig: Rig) => Promise<boolean>,
): Promise<boolean> {
  await waitPortFree(3001);
  await waitPortFree(3002);
  const proofServer = Bun.spawn(["bun", "scripts/prove-302-app.ts"], {
    cwd: join(ROOT, "server"),
    env: { ...process.env, ACCOUNT_SIGNING_SECRET: SECRET },
    stdout: "pipe",
    stderr: "pipe",
  });
  let computer: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const line = await waitForLine(proofServer.stdout, "PROOF ", 40_000);
    const proof = JSON.parse(
      line.slice(line.indexOf("PROOF ") + "PROOF ".length),
    ) as Proof;

    computer = await startComputer(proof);

    const listUrl = `${proof.localApi}/api/remote/phones`;
    const phones = async (): Promise<PhoneList> => {
      const response = await fetch(listUrl, { headers: localHeaders() });
      if (!response.ok) throw new Error(`phones answered ${response.status}`);
      return (await response.json()) as PhoneList;
    };
    const route = async (method: string, path: string): Promise<void> => {
      const response = await fetch(`${proof.localApi}${path}`, {
        method,
        headers: localHeaders(),
      });
      if (!response.ok)
        throw new Error(`${method} ${path} answered ${response.status}`);
    };
    const rig: Rig = {
      proof,
      mintPhone: async (deviceId) => {
        const response = await fetch(
          `${proof.localApi}/api/connect/signaling-token`,
          {
            method: "POST",
            headers: { "content-type": "application/json", ...localHeaders() },
            body: JSON.stringify({ role: "phone", deviceId }),
          },
        );
        const body = (await response.json()) as { token?: string };
        if (response.status !== 200 || !body.token)
          throw new Error(`mint phone ${response.status}`);
        return body.token;
      },
      phones,
      register: async (deviceId) => {
        const response = await fetch(`${proof.localApi}/api/remote/devices`, {
          method: "POST",
          headers: { "content-type": "application/json", ...localHeaders() },
          body: JSON.stringify({
            id: deviceId,
            name: "Celular de prova",
            system: "iOS 18",
            publicKeyThumbprint: "0".repeat(64),
          }),
        });
        if (response.status !== 201)
          throw new Error(`register ${deviceId} answered ${response.status}`);
      },
      approve: (deviceId) =>
        route(
          "POST",
          `/api/remote/phones/${encodeURIComponent(deviceId)}/approve`,
        ),
      pause: (deviceId) =>
        route(
          "POST",
          `/api/remote/phones/${encodeURIComponent(deviceId)}/pause`,
        ),
      revoke: (deviceId) =>
        route("DELETE", `/api/remote/phones/${encodeURIComponent(deviceId)}`),
      waitPending: async (deviceId, timeoutMs = 15_000) => {
        const started = performance.now();
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const list = await phones();
          if (list.pending?.id === deviceId)
            return Math.round(performance.now() - started);
          await sleep(100);
        }
        throw new Error(`${deviceId} never appeared pending`);
      },
      restartComputer: async () => {
        computer?.kill();
        await computer?.exited.catch(() => undefined);
        await sleep(300);
        computer = await startComputer(proof);
      },
    };

    console.log(`\n=== ${name} ===`);
    return await work(rig, computer);
  } finally {
    computer?.kill();
    await computer?.exited.catch(() => undefined);
    proofServer.kill();
    await proofServer.exited.catch(() => undefined);
    await waitPortFree(3001).catch(() => undefined);
    await waitPortFree(3002).catch(() => undefined);
    await sleep(300);
  }
}

function query(input: {
  token: string;
  computerId: string;
  deviceId: string;
  scenario: string;
  hold?: boolean;
}): string {
  return `?${new URLSearchParams({
    signaling: SIGNALING,
    token: input.token,
    computerId: input.computerId,
    deviceId: input.deviceId,
    apiOrigin: `http://${HOST}`,
    scenario: input.scenario,
    ...(input.hold ? { hold: "1" } : {}),
  }).toString()}`;
}

async function approveWhenPending(rig: Rig, deviceId: string): Promise<void> {
  const waited = await rig.waitPending(deviceId);
  const started = performance.now();
  await rig.approve(deviceId);
  const stored = await fetch(
    `${rig.proof.localApi}/api/remote/devices/${encodeURIComponent(deviceId)}`,
    { headers: localHeaders() },
  )
    .then((response) => response.json())
    .catch(() => null);
  console.log(
    `  pending after ${waited} ms; approve route ${Math.round(performance.now() - started)} ms; stored thumbprint ${(stored as { device?: { publicKeyThumbprint?: string } } | null)?.device?.publicKeyThumbprint ?? "unreadable"}`,
  );
}

async function runApproved(rig: Rig): Promise<boolean> {
  const deviceId = "phone-e2e-approved";
  const token = await rig.mintPhone(deviceId);
  return runHarness(
    "phone-e2e.ts",
    "approved + live revoke",
    query({
      token,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "approved",
      hold: true,
    }),
    async (page: Page) => {
      await approveWhenPending(rig, deviceId);
      await page.waitForFunction(
        () => (window as { __phone?: unknown }).__phone !== undefined,
        undefined,
        { timeout: 25_000 },
      );
      const before = await rig.phones();
      const record = before.devices.find((device) => device.id === deviceId);
      console.log(
        `  before revoke: ${record?.state ?? "absent"} / ${record?.route ?? "?"}`,
      );
      const started = performance.now();
      await rig.revoke(deviceId);
      console.log(
        `  revoke route ${Math.round(performance.now() - started)} ms`,
      );
      await page.evaluate(() =>
        (
          window as unknown as { __phone: { afterRevoke: () => Promise<void> } }
        ).__phone.afterRevoke(),
      );
    },
  );
}

async function runPending(rig: Rig): Promise<boolean> {
  const deviceId = "phone-e2e-second";
  const token = await rig.mintPhone(deviceId);
  return runHarness(
    "phone-e2e.ts",
    "second phone without approval",
    query({
      token,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "pending",
    }),
    async () => {
      await sleep(1_200);
      const first = await rig.phones();
      console.log(
        `  at 1.2 s: pending=${first.pending?.id ?? "none"} devices=${first.devices.map((device) => `${device.id}:${device.state}`).join(",") || "none"}`,
      );
      await sleep(3_500);
      const second = await rig.phones();
      console.log(
        `  at 4.7 s: pending=${second.pending?.id ?? "none"} devices=${second.devices.map((device) => `${device.id}:${device.state}`).join(",") || "none"}`,
      );
    },
  );
}

async function runPaused(rig: Rig): Promise<boolean> {
  const deviceId = "phone-e2e-paused";
  const token = await rig.mintPhone(deviceId);
  return runHarness(
    "phone-e2e.ts",
    "paused after approval",
    query({
      token,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "approved",
      hold: true,
    }),
    async (page: Page) => {
      await approveWhenPending(rig, deviceId);
      await page.waitForFunction(
        () => (window as { __phone?: unknown }).__phone !== undefined,
        undefined,
        { timeout: 25_000 },
      );
      const started = performance.now();
      await rig.pause(deviceId);
      const list = await rig.phones();
      const record = list.devices.find((device) => device.id === deviceId);
      console.log(
        `  pause route ${Math.round(performance.now() - started)} ms; screen says ${record?.state ?? "absent"} / ${record?.route ?? "?"}`,
      );
      await page.evaluate(() =>
        (
          window as unknown as { __phone: { afterPause: () => Promise<void> } }
        ).__phone.afterPause(),
      );
    },
  );
}

async function runRevokedBefore(rig: Rig): Promise<boolean> {
  const deviceId = "phone-e2e-revoked";
  await rig.register(deviceId);
  await rig.approve(deviceId);
  await rig.revoke(deviceId);
  const token = await rig.mintPhone(deviceId);
  return runHarness(
    "phone-e2e.ts",
    "revoked phone reconnecting",
    query({
      token,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "revoked-before",
    }),
  );
}

async function runRotated(rig: Rig): Promise<boolean> {
  const deviceId = "phone-e2e-rotated";
  const firstToken = await rig.mintPhone(deviceId);
  const first = await runHarness(
    "phone-e2e.ts",
    "rotation, first key approved",
    query({
      token: firstToken,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "approved",
      hold: true,
    }),
    async (page: Page) => {
      await approveWhenPending(rig, deviceId);
      const started = performance.now();
      await page.waitForFunction(
        () => (window as { __phone?: unknown }).__phone !== undefined,
        undefined,
        { timeout: 25_000 },
      );
      console.log(
        `  first key authenticated in ${Math.round(performance.now() - started)} ms`,
      );
      await page.evaluate(() =>
        (
          window as unknown as { __phone: { finish: () => Promise<void> } }
        ).__phone.finish(),
      );
    },
  );
  if (!first) return false;
  await rig.restartComputer();
  const secondToken = await rig.mintPhone(deviceId);
  return runHarness(
    "phone-e2e.ts",
    "rotation, new key with the same approved id",
    query({
      token: secondToken,
      computerId: rig.proof.computerId,
      deviceId,
      scenario: "rotated",
    }),
    async () => {
      await approveWhenPending(rig, deviceId);
    },
  );
}

function attackQuery(input: {
  computerId: string;
  tokenA: string;
  tokenBad: string;
  tokenRevoked: string;
  tokenRace: string;
  timingTokens: string[];
}): string {
  return `?${new URLSearchParams({
    signaling: SIGNALING,
    computerId: input.computerId,
    tokenA: input.tokenA,
    tokenBad: input.tokenBad,
    tokenRevoked: input.tokenRevoked,
    tokenRace: input.tokenRace,
    timingTokens: JSON.stringify(input.timingTokens),
  }).toString()}`;
}

/**
 * Frame-level attacks against the real `link.rs`. The page writes `hello`/`auth` itself; this
 * driver only provisions the devices, approves the two legitimate rotations and records the
 * per-attempt timings the page publishes.
 */
async function runFrameAttacks(rig: Rig): Promise<boolean> {
  const a = "attack-a";
  const revoked = "attack-revoked";
  const race = "attack-race";
  // A and race start approved with a placeholder key: the page's fresh key is a rotation, so the
  // computer must ask for a new approval; revoked is already revoked.
  await rig.register(a);
  await rig.approve(a);
  await rig.register(revoked);
  await rig.approve(revoked);
  await rig.revoke(revoked);
  await rig.register(race);
  await rig.approve(race);

  const tokenA = await rig.mintPhone(a);
  const tokenBad = await rig.mintPhone("attack-bad");
  const tokenRevoked = await rig.mintPhone(revoked);
  const tokenRace = await rig.mintPhone(race);
  const timingTokens = await Promise.all(
    Array.from({ length: 5 }, () => rig.mintPhone("attack-timing")),
  );

  const ok = await runHarness(
    "frame-attacks.ts",
    "frame-level phone attacks",
    attackQuery({
      computerId: rig.proof.computerId,
      tokenA,
      tokenBad,
      tokenRevoked,
      tokenRace,
      timingTokens,
    }),
    async (page: Page) => {
      const deadline = Date.now() + 600_000;
      let raceComputerRestarted = false;
      while (Date.now() < deadline) {
        const done = await page
          .evaluate(
            () =>
              (window as { __remoteResult?: { done?: boolean } }).__remoteResult
                ?.done === true,
          )
          .catch(() => false);
        if (done) break;
        if (!raceComputerRestarted) {
          const racePhase = await page
            .evaluate(
              () => (window as { __frameRace?: boolean }).__frameRace === true,
            )
            .catch(() => false);
          if (racePhase) {
            raceComputerRestarted = true;
            // The timing batch took long enough to expire the token minted at the start. Give
            // the race its own short-lived credential, then a fresh one-channel computer.
            const fresh = await rig.mintPhone(race);
            await page.evaluate((token: string) => {
              (window as { __raceToken?: string }).__raceToken = token;
            }, fresh);
            await rig.restartComputer();
            console.log("  fresh token and computer for the race");
          }
        }
        const list = await rig.phones().catch(() => null);
        const pending = list?.pending;
        if (pending && (pending.id === a || pending.id === race)) {
          const started = performance.now();
          await rig.approve(pending.id);
          console.log(
            `  approved ${pending.id} after ${Math.round(performance.now() - started)} ms`,
          );
        }
        await sleep(100);
      }
      const timings = await page
        .evaluate(
          () => (window as { __frameTiming?: unknown }).__frameTiming ?? null,
        )
        .catch(() => null);
      if (timings)
        writeFileSync(
          "/tmp/frame-attacks-timing.json",
          JSON.stringify(timings, null, 2),
        );
    },
    600_000,
  );
  const list = await rig.phones();
  const unexpected = [
    ...(list.pending ? [`pending:${list.pending.id}`] : []),
    ...list.devices.map((device) => `${device.id}:${device.state}`),
  ].filter(
    (entry) => entry.includes("attack-bad") || entry.includes("attack-timing"),
  );
  console.log(
    `  devices after attacks: ${unexpected.length ? unexpected.join(",") : "no attack-bad/attack-timing"}`,
  );
  return ok && unexpected.length === 0;
}

async function main(): Promise<number> {
  const central = await ensureCentral();
  if (process.env.FRAME_ATTACKS === "1") {
    console.log(
      `central 3200 ${central.started ? "started by this run" : "already running"}`,
    );
    const ok = await withRig("frame-attacks", runFrameAttacks);
    return ok ? 0 : 1;
  }
  console.log(
    `central 3200 ${central.started ? "started by this run" : "already running"}`,
  );

  const results: { name: string; ok: boolean }[] = [];
  const all: [string, (rig: Rig) => Promise<boolean>][] = [
    ["approved", runApproved],
    ["pending", runPending],
    ["paused", runPaused],
    ["revoked-before", runRevokedBefore],
    ["rotated", runRotated],
  ];
  const only = process.env.SCENARIO?.split(",").map((name) => name.trim());
  const scenarios = only ? all.filter(([name]) => only.includes(name)) : all;
  for (const [name, run] of scenarios) {
    try {
      const ok = await withRig(name, run);
      results.push({ name, ok });
    } catch (error) {
      console.error(`\n=== ${name} ===`);
      console.error(
        `  rig: ${error instanceof Error ? error.message : String(error)}`,
      );
      results.push({ name, ok: false });
    }
  }

  console.log("\nSUMMARY");
  for (const result of results)
    console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}`);
  const defects = results.filter((result) => !result.ok);
  if (defects.length > 0)
    console.log(
      `\n${defects.length} scenario(s) failed; see the steps above and RELATORIO.md.`,
    );
  return defects.length > 0 ? 1 : 0;
}

process.exit(await main());
