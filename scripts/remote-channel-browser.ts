#!/usr/bin/env bun
/**
 * `bun scripts/remote-channel-browser.ts`
 *
 * The remote channel between two peers in WebKit with an iPhone profile. See
 * `scripts/browser-harness.ts`.
 *
 * `REAL=1 bun scripts/remote-channel-browser.ts` runs the application's own link instead of the
 * fake peer: it reads `SIGNALING_URL`, `PHONE_TOKEN` and `COMPUTER_ID` from the environment (which
 * `./central/dev.sh env` prints) and connects through the central. `PHONE_DEVICE_ID` is optional.
 * What it can prove without the computer running is the socket and the offer; the state it reaches
 * is reported as what happened.
 */
import { runHarness } from "./browser-harness";

const real = process.env.REAL === "1";
if (real) {
  const missing = ["SIGNALING_URL", "PHONE_TOKEN", "COMPUTER_ID"].filter(
    (name) => !process.env[name],
  );
  if (missing.length > 0) {
    console.error(
      `REAL=1 needs ${missing.join(", ")}. Run ./central/dev.sh env.`,
    );
    process.exit(1);
  }
}
const query = real
  ? `?real=1&signaling=${encodeURIComponent(process.env.SIGNALING_URL ?? "")}` +
    `&token=${encodeURIComponent(process.env.PHONE_TOKEN ?? "")}` +
    `&computerId=${encodeURIComponent(process.env.COMPUTER_ID ?? "")}` +
    `&deviceId=${encodeURIComponent(process.env.PHONE_DEVICE_ID ?? "phone-dev-1")}`
  : "";
const ok = await runHarness(
  "remote-channel.ts",
  real ? "remote channel, real peer" : "remote channel",
  query,
);
process.exit(ok ? 0 : 1);
