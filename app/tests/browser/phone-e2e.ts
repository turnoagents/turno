/**
 * The phone, in WebKit with an iPhone profile, against the computer's real Link.
 *
 * It joins the room through the central, waits for the computer's approval, then uses the same
 * `createMacFetch` the app installs to open the conversation and send a message through the
 * DataChannel. The server behind the computer is the proof harness; the answer is its fake model.
 * Test-only: not product UI.
 *
 * `scenario` decides what is proved:
 * - `approved`: the full happy path; with `hold=1`, the page stays alive and exposes
 *   `window.__phone.afterRevoke()` / `afterPause()` so the driver can cut access mid-session.
 * - `pending` / `paused`: the phone must stay without `auth-ok` and without access.
 * - `revoked-before`: a device already revoked must be refused when it connects.
 * - `rotated`: an approved device id connecting with a new key must go back to `pending` and only
 *   authenticate after the driver approves the new key; direct acceptance is the defect.
 */
import { createMacFetch } from "../../src/lib/remote/http";
import { RemoteLink } from "../../src/lib/remote/link";
import { openSignalingSocket } from "../../src/lib/remote/signaling";

type Step = { name: string; ok: boolean; detail?: string; ms?: number };
const steps: Step[] = [];

function publish(done = false): void {
  (window as unknown as { __remoteResult: unknown }).__remoteResult = {
    done,
    ok: steps.every((entry) => entry.ok),
    steps,
    userAgent: navigator.userAgent,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true,
  };
}

async function step(name: string, work: () => Promise<string | undefined>) {
  const started = performance.now();
  try {
    const detail = await work();
    steps.push({
      name,
      ok: true,
      ms: Math.round(performance.now() - started),
      ...(detail ? { detail } : {}),
    });
  } catch (error) {
    steps.push({
      name,
      ok: false,
      ms: Math.round(performance.now() - started),
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  publish();
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function run(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const signalingUrl = params.get("signaling") ?? "";
  const token = params.get("token") ?? "";
  const computerId = params.get("computerId") ?? "";
  const deviceId = params.get("deviceId") ?? "phone-e2e";
  const apiOrigin =
    params.get("apiOrigin") ?? "http://alice.pessoa.turnoagents.com";
  const scenario = params.get("scenario") ?? "approved";
  const hold = params.get("hold") === "1";
  const states: string[] = [];
  const refusals: string[] = [];

  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const identity = {
    deviceId,
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
  };

  let authenticated = false;
  let pendingSeen = false;
  let readyResolve: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  const link = new RemoteLink({
    identity,
    appVersion: "phone-e2e",
    onSnapshot: (snapshot) => {
      if (snapshot.state === "refused")
        refusals.push(snapshot.reason ?? "no reason");
      if (snapshot.state === "pending") pendingSeen = true;
      if (states.at(-1) !== snapshot.state) states.push(snapshot.state);
    },
    onReady: () => {
      authenticated = true;
      readyResolve();
    },
    openSignaling: async () =>
      openSignalingSocket(
        { token, expiresAt: Date.now() + 120_000, signalingUrl },
        { deviceId, computerId },
      ),
  });

  const macFetch = () =>
    createMacFetch({
      mux: () => link.mux,
      credential: () => undefined,
      origin: apiOrigin,
    });

  await step("join the central room", async () => {
    await link.connect();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && states.length === 0) await sleep(50);
    if (states.length === 0) throw new Error("the central said nothing");
    return states.join(" -> ");
  });

  if (scenario === "pending" || scenario === "paused") {
    await step("wait for the computer's approval", async () => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const last = states.at(-1) ?? "connecting";
        if (states.includes("pending")) break;
        if (last === "refused" || last === "error") break;
        await sleep(100);
      }
      if (!states.includes("pending"))
        throw new Error(`never reached pending: ${states.join(" -> ")}`);
      const held = performance.now();
      await sleep(4_000);
      if (authenticated)
        throw new Error(
          `auth-ok arrived without approval: ${states.join(" -> ")}`,
        );
      return `pending held for ${Math.round(performance.now() - held)} ms; no auth-ok (${states.join(" -> ")})`;
    });
    await step("the unapproved phone has no access", async () => {
      if (!link.mux) return "no mux at all";
      const answer = await Promise.race([
        macFetch()("/api/conversation").then(
          async (response) =>
            `answered ${response.status}: ${(await response.text()).slice(0, 80)}`,
        ),
        sleep(3_000).then(() => "no answer within 3000 ms"),
      ]);
      if (answer.startsWith("answered 200"))
        throw new Error(`the unapproved phone reached the computer: ${answer}`);
      return answer;
    });
    link.disconnect();
    return;
  }

  if (scenario === "revoked-before") {
    await step("the revoked device is refused", async () => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (authenticated)
          throw new Error(`ACCEPTED WITHOUT APPROVAL (${states.join(" -> ")})`);
        if (states.includes("refused"))
          return `refused: ${refusals.at(-1) ?? "no reason"} (${states.join(" -> ")})`;
        await sleep(100);
      }
      throw new Error(
        `no refusal: ${states.at(-1) ?? "connecting"} (${states.join(" -> ")})`,
      );
    });
    link.disconnect();
    return;
  }

  if (scenario === "rotated") {
    await step(
      "a new key goes back to pending and is approved again",
      async () => {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          if (authenticated) {
            if (!pendingSeen)
              throw new Error(
                `ACCEPTED WITHOUT APPROVAL (${states.join(" -> ")})`,
              );
            return `pending -> auth-ok after the new approval (${states.join(" -> ")})`;
          }
          const last = states.at(-1) ?? "connecting";
          if (last === "refused" || last === "error")
            throw new Error(
              `${last}: ${refusals.at(-1) ?? "no reason"} (${states.join(" -> ")})`,
            );
          await sleep(100);
        }
        throw new Error(
          `no auth-ok after the new approval: ${states.join(" -> ")}`,
        );
      },
    );
  }

  if (scenario !== "rotated") {
    await step(
      "the computer approves and the channel authenticates",
      async () => {
        const outcome = await Promise.race([
          ready.then(() => "ready"),
          sleep(30_000).then(() => "timeout"),
        ]);
        if (outcome === "timeout")
          throw new Error(`no auth-ok: ${states.join(" -> ")}`);
        return `${states.join(" -> ")} — approval`;
      },
    );
  }

  await step("open the conversation through the link", async () => {
    const response = await macFetch()("/api/conversation");
    if (response.status !== 200)
      throw new Error(`conversation answered ${response.status}`);
    const body = (await response.json()) as { id?: string; surface?: string };
    if (body.surface !== "remote")
      throw new Error(`the server saw ${body.surface ?? "no surface"}`);
    return `${body.id} on ${body.surface}`;
  });

  await step("send a message and hear the fake model", async () => {
    const response = await macFetch()("/api/conversation/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Olá do WebKit" }),
    });
    if (response.status !== 200)
      throw new Error(`message answered ${response.status}`);
    const body = (await response.json()) as {
      reply?: string;
      received?: string;
      surface?: string;
    };
    if (body.reply !== "PONG do modelo falso")
      throw new Error(`unexpected answer: ${JSON.stringify(body)}`);
    return `${body.reply} (echo: ${body.received}, ${body.surface})`;
  });

  await step("the channel path", async () => `${states.at(-1)}`);

  if (hold) {
    (
      window as unknown as {
        __phone: {
          afterRevoke: () => Promise<void>;
          afterPause: () => Promise<void>;
          finish: () => Promise<void>;
        };
      }
    ).__phone = {
      async afterRevoke() {
        await step("a request after the revoke is refused", async () => {
          try {
            const response = await macFetch()("/api/conversation");
            const body = await response.text();
            if (response.status === 401) return `401 ${body.slice(0, 100)}`;
            throw new Error(`status ${response.status}: ${body.slice(0, 120)}`);
          } catch (error) {
            if (message(error).startsWith("status ")) throw error;
            return `no answer: ${message(error)}`;
          }
        });
        publish(true);
      },
      async afterPause() {
        await step("a request after the pause is refused", async () => {
          try {
            const response = await macFetch()("/api/conversation");
            const body = await response.text();
            if (response.status === 401) return `401 ${body.slice(0, 100)}`;
            throw new Error(`status ${response.status}: ${body.slice(0, 120)}`);
          } catch (error) {
            if (message(error).startsWith("status ")) throw error;
            return `no answer: ${message(error)}`;
          }
        });
        publish(true);
      },
      async finish() {
        link.disconnect();
        publish(true);
      },
    };
    return;
  }

  link.disconnect();
}

await run()
  .catch((error) => {
    steps.push({
      name: "harness",
      ok: false,
      detail: message(error),
    });
  })
  .finally(() => {
    const current = (
      window as unknown as { __remoteResult?: { done?: boolean } }
    ).__remoteResult;
    if (!current?.done) publish(true);
  });
