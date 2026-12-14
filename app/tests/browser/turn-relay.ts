/**
 * Two real peers, forced through TURN. The app's own `selectedRoute` decides whether the selected
 * candidate pair is `relay`; this page only wires the peers and waits for the channel.
 */
import { selectedRoute } from "../../src/lib/remote/route";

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

async function run(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const turnUrl = params.get("turnUrl") ?? "";
  const username = params.get("username") ?? "";
  const credential = params.get("credential") ?? "";
  const configuration: RTCConfiguration = {
    iceServers: [{ urls: turnUrl, username, credential }],
    // ONLY for this test: without relay the proof is meaningless.
    iceTransportPolicy: "relay",
  };

  const phone = new RTCPeerConnection(configuration);
  const mac = new RTCPeerConnection(configuration);
  phone.onicecandidate = (event) => {
    if (event.candidate) void mac.addIceCandidate(event.candidate);
  };
  mac.onicecandidate = (event) => {
    if (event.candidate) void phone.addIceCandidate(event.candidate);
  };

  const opened = Promise.withResolvers<RTCDataChannel>();
  mac.ondatachannel = (event) => opened.resolve(event.channel);
  const channel = phone.createDataChannel("turno.v1", { ordered: true });
  channel.binaryType = "arraybuffer";

  await step("offer and answer through TURN", async () => {
    const offer = await phone.createOffer();
    await phone.setLocalDescription(offer);
    await mac.setRemoteDescription(offer);
    const answer = await mac.createAnswer();
    await mac.setLocalDescription(answer);
    await phone.setRemoteDescription(answer);
    return "SDP exchanged";
  });

  await step("the forced relay channel opens", async () => {
    const remote = await Promise.race([
      opened.promise,
      sleep(15_000).then(() => {
        throw new Error("no data channel within 15 s");
      }),
    ]);
    remote.binaryType = "arraybuffer";
    if (channel.readyState !== "open") {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(
          () => reject(new Error("channel did not open")),
          15_000,
        );
        channel.onopen = () => {
          window.clearTimeout(timer);
          resolve();
        };
      });
    }
    return channel.readyState;
  });

  await step("selectedRoute reports relay", async () => {
    const deadline = Date.now() + 15_000;
    let last = "unknown";
    while (Date.now() < deadline) {
      const selected = await selectedRoute(phone);
      last = selected.route;
      if (last === "relay") return selected.path ?? "relay";
      await sleep(200);
    }
    throw new Error(`route stayed ${last}`);
  });

  phone.close();
  mac.close();
}

await run()
  .catch((error) => {
    steps.push({
      name: "harness",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  })
  .finally(() => publish(true));
