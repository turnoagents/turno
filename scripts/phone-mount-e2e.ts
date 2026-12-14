/**
 * The mounted phone, end to end, through relay (#302, brief 2).
 *
 * The pieces are the product's: the real account routes (`createConnectRoutes`, mounted by the
 * proof server), the real central (with coturn), the real `link.rs` (the `phone_e2e_computer`
 * example), and the app's own `startRemote` in WebKit. The page is given no token and no computer
 * list; it asks for both exactly as `PhoneAccessPage` does. `iceTransportPolicy: "relay"` is the
 * only test-only piece, so a `direct` answer fails the run instead of hiding a missing TURN path.
 *
 * Run through `pesado.sh` (Docker). Build the example first:
 *   CARGO_TARGET_DIR=<existing target> cargo build --example phone_e2e_computer
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { mintSignalingToken } from "../shared/signaling-token";
import { runHarness } from "./browser-harness";

const ROOT = join(import.meta.dir, "..");
const SECRET = "dev-302-signaling-secret-not-for-production";
const TURN_SECRET = "dev-302-turn-secret";
const HOST = "alice.pessoa.turnoagents.com";
const SIGNALING = "ws://127.0.0.1:3200/v1/signal";
const CENTRAL_HTTP = "http://127.0.0.1:3200";
const CONTAINER = `turno-mount-${process.pid}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Proof = {
  localApi: string;
  server: string;
  computerId: string;
  computerToken: string;
  personId: string;
  phoneId: string;
  endpointId: string;
  endpointSecret: string;
  installToken: string;
};

function docker(args: string[]): void {
  const result = Bun.spawnSync({
    cmd: ["docker", ...args],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `docker ${args.join(" ")} failed: ${result.stderr.toString().slice(0, 500)}`,
    );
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

async function waitPortFree(port: number, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await portBusy(port))) return;
    await sleep(100);
  }
  throw new Error(`port ${port} stayed busy`);
}

async function waitHealth(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await sleep(150);
  }
  throw new Error(`${url} did not answer`);
}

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

type PhoneList = {
  pending: { id: string; name: string; expiresAt: string } | null;
  devices: { id: string; state: string; route: string }[];
};

async function main(): Promise<number> {
  const binary =
    process.env.PHONE_E2E_COMPUTER?.trim() ||
    join(ROOT, "desktop/src-tauri/target/debug/examples/phone_e2e_computer");
  if (!(await Bun.file(binary).exists()))
    throw new Error(
      `the phone_e2e_computer example is not built at ${binary}:\n` +
        "CARGO_TARGET_DIR=<existing target> cargo build --example phone_e2e_computer",
    );

  for (const port of [3001, 3002, 3200]) {
    if (await portBusy(port)) throw new Error(`port ${port} is already in use`);
  }

  const work = join("/tmp", `turno-mount-${process.pid}`);
  mkdirSync(work, { recursive: true });
  let central: ReturnType<typeof Bun.spawn> | undefined;
  let proof: ReturnType<typeof Bun.spawn> | undefined;
  let computer: ReturnType<typeof Bun.spawn> | undefined;
  let started = false;
  try {
    docker([
      "run",
      "-d",
      "--rm",
      "--name",
      CONTAINER,
      "-p",
      "127.0.0.1:3478:3478/udp",
      "-p",
      "127.0.0.1:3478:3478/tcp",
      "-p",
      "127.0.0.1:49160-49200:49160-49200/udp",
      "coturn/coturn:4.6.3",
      "-n",
      "--log-file=stdout",
      `--static-auth-secret=${TURN_SECRET}`,
      "--realm=turnoagents.com",
      "--external-ip=127.0.0.1",
      "--min-port=49160",
      "--max-port=49200",
      "--no-tls",
      "--no-dtls",
      "--fingerprint",
      "--no-cli",
    ]);
    started = true;
    await sleep(1_500);

    central = Bun.spawn(["bun", "src/index.ts"], {
      cwd: join(ROOT, "central"),
      env: {
        ...process.env,
        ACCOUNT_SIGNING_SECRET: SECRET,
        TURN_SHARED_SECRET: TURN_SECRET,
        TURN_COLLECTOR_SECRET: "dev-302-collector-secret",
        CENTRAL_TURN_PORT: "3200",
        CENTRAL_BIND: "127.0.0.1",
        CENTRAL_TURN_DB: join(work, "turn.sqlite"),
        CENTRAL_COMPUTERS_DB: join(work, "computers.sqlite"),
        TURN_URLS: "turn:127.0.0.1:3478",
        TURN_STUN_URL: "stun:127.0.0.1:3478",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    await waitHealth(`${CENTRAL_HTTP}/health`);

    proof = Bun.spawn(["bun", "scripts/prove-302-app.ts"], {
      cwd: join(ROOT, "server"),
      env: { ...process.env, ACCOUNT_SIGNING_SECRET: SECRET },
      stdout: "pipe",
      stderr: "pipe",
    });
    const line = await waitForLine(proof.stdout, "PROOF ");
    const parsed = JSON.parse(line.slice(line.indexOf("PROOF ") + 6)) as Proof;
    console.log(
      `proof server: ${parsed.localApi} (computer ${parsed.computerId})`,
    );

    // The Mac's account key: the product connector registers it before the link starts. The
    // transport test does not need the Mac's own DTLS certificate here, only a valid P-256 key the
    // phone can pin; the account binds it to the computer id in the token.
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const registered = await fetch(`${CENTRAL_HTTP}/v1/computers`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${parsed.computerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Mac de prova", publicKeyJwk: jwk }),
    });
    if (registered.status !== 200)
      throw new Error(
        `the central refused the computer key: ${registered.status} ${await registered.text()}`,
      );

    computer = Bun.spawn([binary], {
      env: {
        ...process.env,
        LINK_SIGNALING_URL: SIGNALING,
        LINK_COMPUTER_TOKEN: parsed.computerToken,
        LINK_COMPUTER_ID: parsed.computerId,
        LINK_PERSON_ID: parsed.personId,
        LINK_ENDPOINT_ID: parsed.endpointId,
        LINK_ENDPOINT_SECRET: parsed.endpointSecret,
        LINK_SERVER: parsed.server,
        LINK_LOCAL_API: parsed.localApi,
        LINK_INSTALL_TOKEN: parsed.installToken,
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    await waitForLine(computer.stderr, "COMPUTER-READY");
    console.log("the real link is up and waiting for the phone");

    const deviceId = `mount-${Date.now()}`;
    const attack = mintSignalingToken({
      accountId: "account-b",
      secret: SECRET,
      role: "phone",
      deviceId: "attack-phone",
      name: "Conta B",
    });
    /*
     * Account B's list, from the central itself: the room is keyed by account and computer, and B's
     * token must name B's account, so A's registered Mac cannot appear. A real browser would make
     * this request too; the script does it without CORS, which is a harness detail.
     */
    const other = await fetch(`${CENTRAL_HTTP}/v1/computers`, {
      headers: { authorization: `Bearer ${attack.token}` },
    });
    const otherBody = (await other.json().catch(() => ({}))) as {
      computers?: unknown[];
    };
    if ((otherBody.computers?.length ?? 0) > 0)
      throw new Error(
        `account B saw ${otherBody.computers?.length} computer(s): ${JSON.stringify(otherBody)}`,
      );
    console.log(
      `account B: central answers ${other.status}, ${otherBody.computers?.length ?? 0} computer(s)`,
    );

    const query = `?${new URLSearchParams({
      accountServer: parsed.localApi,
      proofServer: parsed.server,
      signaling: SIGNALING,
      deviceId,
      attackToken: attack.token,
      attackComputerId: parsed.computerId,
      apiOrigin: `http://${HOST}`,
    }).toString()}`;

    const localHeaders = {
      "x-openbot-install-token": parsed.installToken,
    };
    const phones = async (): Promise<PhoneList> => {
      const response = await fetch(`${parsed.localApi}/api/remote/phones`, {
        headers: localHeaders,
      });
      if (!response.ok) throw new Error(`phones answered ${response.status}`);
      return (await response.json()) as PhoneList;
    };

    const passed = await runHarness(
      "phone-mount.ts",
      "the mounted phone through relay",
      query,
      async (page: Page) => {
        const startedAt = performance.now();
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const list = await phones();
          if (list.pending?.id === deviceId) break;
          await sleep(100);
        }
        const listed = await phones();
        if (listed.pending?.id !== deviceId)
          throw new Error(`the phone never appeared pending (${deviceId})`);
        console.log(
          `pending after ${Math.round(performance.now() - startedAt)} ms`,
        );
        const approving = performance.now();
        const response = await fetch(
          `${parsed.localApi}/api/remote/phones/${encodeURIComponent(deviceId)}/approve`,
          { method: "POST", headers: localHeaders },
        );
        if (!response.ok)
          throw new Error(`approve answered ${response.status}`);
        console.log(
          `approved in ${Math.round(performance.now() - approving)} ms`,
        );

        // The conversation through the channel must be over before the attack; the page exposes
        // itself only after that, and then stays alive for the last check.
        await page.waitForFunction(
          () =>
            (window as unknown as { __mount?: unknown }).__mount !== undefined,
          undefined,
          { timeout: 90_000 },
        );

        const attacked = performance.now();
        const socket = new WebSocket(
          `${SIGNALING}?token=${encodeURIComponent(attack.token)}`,
        );
        const seen: { type?: string }[] = [];
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("the attack socket did not open")),
            8_000,
          );
          socket.addEventListener("open", () => {
            clearTimeout(timer);
            resolve();
          });
          socket.addEventListener("error", () => {
            clearTimeout(timer);
            reject(new Error("the attack socket errored"));
          });
        });
        socket.addEventListener("message", (event) => {
          try {
            seen.push(JSON.parse(String(event.data)) as { type?: string });
          } catch {
            // Not the central's JSON.
          }
        });
        socket.send(
          JSON.stringify({
            v: 1,
            type: "hello",
            body: {
              role: "phone",
              deviceId: "attack-phone",
              computerId: parsed.computerId,
            },
          }),
        );
        await sleep(1_500);
        const joined = seen.find((message) => message.type === "peer-joined");
        if (joined)
          throw new Error(
            `account B reached the computer: ${JSON.stringify(joined)}`,
          );
        socket.close();
        console.log(
          `attack: no peer-joined in ${Math.round(performance.now() - attacked)} ms; frames ${seen.map((message) => message.type ?? "?").join(",") || "none"}`,
        );

        const verdict = await page.evaluate(() =>
          (
            window as unknown as {
              __mount: { afterAttack: () => Promise<string> };
            }
          ).__mount.afterAttack(),
        );
        console.log(`after the attack, account A's channel: ${verdict}`);
        if (!verdict.endsWith("200"))
          throw new Error(`account A was disturbed: ${verdict}`);
      },
      180_000,
    );

    const stats = await fetch(`${CENTRAL_HTTP}/v1/turn/usage`, {
      headers: { authorization: `Bearer ${attack.token}` },
    })
      .then((response) => response.text())
      .catch(() => "unreadable");
    console.log(`central turn usage: ${stats.slice(0, 200)}`);
    return passed ? 0 : 1;
  } finally {
    if (computer) {
      computer.kill();
      await computer.exited.catch(() => undefined);
    }
    if (proof) {
      proof.kill();
      await proof.exited.catch(() => undefined);
    }
    if (central) {
      central.kill();
      await central.exited.catch(() => undefined);
    }
    if (started) {
      try {
        docker(["rm", "-f", CONTAINER]);
      } catch {
        // Already gone.
      }
    }
    await waitPortFree(3001).catch(() => undefined);
    await waitPortFree(3002).catch(() => undefined);
    await waitPortFree(3200).catch(() => undefined);
    const cleanup = Bun.spawnSync({ cmd: ["rm", "-rf", work] });
    if (cleanup.exitCode !== 0) console.error(`could not remove ${work}`);
  }
}

process.exit(await main());
