/**
 * Local relay proof: a real coturn in Docker, two WebRTC peers on loopback, and the app's own
 * `selectedRoute`. The peers are forced to `relay` only, so a `direct` report would mean the test
 * did not exercise TURN; the expected answer is `relay`.
 *
 * Run through `Shared/team/bin/pesado.sh`. The TURN secret below is a test-only value and never
 * reaches production; coturn is removed on exit.
 */
import { createHmac } from "node:crypto";
import { runHarness } from "./browser-harness";

const SECRET = "turno-local-relay-test-secret";
const NAME = `turno-turn-relay-${process.pid}`;
const RANGE = "49160-49200";

function docker(args: string[]): number {
  const result = Bun.spawnSync({
    cmd: ["docker", ...args],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `docker ${args.join(" ")} failed: ${result.stderr.toString().slice(0, 500)}`,
    );
  return result.exitCode ?? 0;
}

async function main(): Promise<number> {
  try {
    docker(["rm", "-f", NAME]);
  } catch {
    // No previous container is the normal case.
  }
  try {
    docker([
      "run",
      "-d",
      "--rm",
      "--name",
      NAME,
      "-p",
      "127.0.0.1:3478:3478/udp",
      "-p",
      "127.0.0.1:3478:3478/tcp",
      "-p",
      `127.0.0.1:${RANGE}:${RANGE}/udp`,
      "coturn/coturn:4.6.3",
      "-n",
      "--log-file=stdout",
      `--static-auth-secret=${SECRET}`,
      "--realm=turnoagents.com",
      "--external-ip=127.0.0.1",
      `--min-port=49160`,
      `--max-port=49200`,
      "--no-tls",
      "--no-dtls",
      "--fingerprint",
      "--no-cli",
    ]);
    await Bun.sleep(1_500);
    const expiry = Math.floor(Date.now() / 1000) + 600;
    const username = `${expiry}:relay-test`;
    const credential = createHmac("sha1", SECRET)
      .update(username)
      .digest("base64");
    const query = `?${new URLSearchParams({
      turnUrl: "turn:127.0.0.1:3478",
      username,
      credential,
    }).toString()}`;
    return (await runHarness("turn-relay.ts", "TURN relay on loopback", query))
      ? 0
      : 1;
  } finally {
    try {
      docker(["rm", "-f", NAME]);
    } catch {
      // Already gone.
    }
  }
}

process.exit(await main());
