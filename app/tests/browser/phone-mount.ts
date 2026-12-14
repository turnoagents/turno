/**
 * The phone as the app now mounts it: `startRemote` against the real account routes, a real
 * `link.rs` on the other side, and `iceTransportPolicy: "relay"` so a `direct` answer would mean
 * the test never touched TURN.
 *
 * It is the mount's proof, not a component bench: the page gets no token and no computer list as
 * parameters. It asks the account server for both, exactly as `PhoneAccessPage` does, and the only
 * injected piece is the peer factory that forces relay.
 */
import { startRemote } from "../../src/lib/remote/boot";
import { createMacFetch } from "../../src/lib/remote/http";
import { memoryTrustStore } from "../../src/lib/remote/trust";

type Step = { name: string; ok: boolean; detail?: string; ms?: number };
const steps: Step[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function run(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const accountServer = params.get("accountServer") ?? "";
  const proofServer = params.get("proofServer") ?? "";
  const apiOrigin = params.get("apiOrigin") ?? "";
  const deviceId = params.get("deviceId") ?? "phone-mount";
  // `signaling` is not read here on purpose: `startRemote` gets it from the account route, which is
  // the whole point of mounting the client instead of handing it a token.
  void params.get("signaling");

  // The app's own fetch, redirected to the account server's origin. In production they are the
  // same origin and this wrapper does nothing.
  const post = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    return fetch(new URL(raw, accountServer), init);
  }) as typeof fetch;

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

  const states: string[] = [];
  let settle:
    | { ok: true; state: string; path?: string }
    | { ok: false; reason: string }
    | undefined;
  const arrived = Promise.withResolvers<void>();
  const settleWith = (
    value:
      | { ok: true; state: string; path?: string }
      | { ok: false; reason: string },
  ) => {
    if (settle) return;
    settle = value;
    arrived.resolve();
  };

  const link = await startRemote({
    identity,
    appVersion: "phone-mount-e2e",
    trust: memoryTrustStore(),
    post,
    onSnapshot: (snapshot) => {
      if (states.at(-1) !== snapshot.state) states.push(snapshot.state);
      if (snapshot.state === "direct" || snapshot.state === "relay")
        settleWith({
          ok: true,
          state: snapshot.state,
          ...(snapshot.path ? { path: snapshot.path } : {}),
        });
      if (
        snapshot.state === "refused" ||
        snapshot.state === "error" ||
        snapshot.state === "identity-changed" ||
        snapshot.state === "two-factor"
      )
        settleWith({ ok: false, reason: snapshot.state });
    },
    // ONLY this test: without relay the proof is meaningless.
    createPeer: (configuration) =>
      new RTCPeerConnection({ ...configuration, iceTransportPolicy: "relay" }),
  });

  await step(
    "the app asks the account for a token and a computer list",
    async () => {
      if (!link) throw new Error("startRemote returned no link");
      await Promise.race([
        arrived.promise,
        sleep(30_000).then(() => {
          throw new Error(`no settled state: ${states.join(" -> ")}`);
        }),
      ]);
      if (!settle) throw new Error("no state");
      if (!settle.ok) throw new Error(`settled at ${settle.reason}`);
      return `${settle.state}${settle.path ? ` (${settle.path})` : ""}; states ${states.join(" -> ")}`;
    },
  );

  await step("the route is relay, as forced", async () => {
    if (!settle?.ok) throw new Error("no settled state");
    if (settle.state !== "relay")
      throw new Error(
        `route was ${settle.state}: the test did not exercise TURN`,
      );
    return settle.path ?? "relay";
  });

  await step("the channel has a mux after auth-ok", async () => {
    if (!link?.mux || link.mux.closed) throw new Error("no open mux");
    return "open";
  });

  /*
   * THE BRIDGE TAKES A MOMENT AFTER `auth-ok`. The peer reports `relay` as soon as the selected
   * pair succeeds; the Mac's 3002 listener has its own start, and a request sent in that gap waits
   * in the mux for a stream the bridge has not opened yet. The app's first paint takes longer than
   * this; the test waits the same way rather than proving a race.
   */
  await sleep(750);

  const macFetch = createMacFetch({
    mux: () => link?.mux,
    credential: () => undefined,
    // The Mac's 3002 answers only its configured host; the path resolves against it, and the
    // channel carries the request to the Mac, never the network from the phone.
    origin: apiOrigin || proofServer,
  });

  /** A request through the channel, with the phone's own patience: no answer is a failure. */
  const through = (path: string, init?: RequestInit) =>
    Promise.race([
      macFetch(path, init),
      sleep(20_000).then(() => {
        throw new Error(`the computer did not answer ${path} in 20 s`);
      }),
    ]);

  await step(
    "hello-ok / auth-ok and a conversation through the channel",
    async () => {
      const conversation = await through("/api/conversation");
      if (conversation.status !== 200)
        throw new Error(`conversation answered ${conversation.status}`);
      const body = (await conversation.json()) as { surface?: string };
      if (body.surface !== "remote")
        throw new Error(
          `the answer did not come from the remote surface: ${body.surface}`,
        );
      const sent = await through("/api/conversation/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "PING do celular montado" }),
      });
      if (sent.status !== 200)
        throw new Error(`message answered ${sent.status}`);
      const reply = (await sent.json()) as {
        reply?: string;
        received?: string;
      };
      if (reply.received !== "PING do celular montado")
        throw new Error(`the Mac did not receive the text: ${reply.received}`);
      return reply.reply ?? "answered";
    },
  );

  /*
   * THE ATTACK IS DRIVEN FROM THE SCRIPT, with account B's own socket, and this page stays alive
   * until it is over: the last check is that A's channel still answers after B tried. The page has
   * no attack of its own, so a test-only WebSocket cannot make the product's flow pass or fail.
   */
  const afterAttack = Promise.withResolvers<string>();
  (
    window as unknown as {
      __mount: { afterAttack: () => Promise<string> };
    }
  ).__mount = {
    afterAttack: async () => {
      const again = await through("/api/conversation");
      const verdict = `still ${again.status}`;
      afterAttack.resolve(verdict);
      return verdict;
    },
  };

  await step("the attack did not disturb account A's channel", async () => {
    const verdict = await Promise.race([
      afterAttack.promise,
      sleep(60_000).then(() => {
        throw new Error("the script never ran the attack");
      }),
    ]);
    if (!verdict.endsWith("200")) throw new Error(verdict);
    return verdict;
  });

  link?.disconnect();
}

await run()
  .then(() => publish(true))
  .catch((error) => {
    steps.push({
      name: "the mount",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
    publish(true);
  });
