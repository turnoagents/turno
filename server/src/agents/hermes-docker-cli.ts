import { spawn } from "node:child_process";
import type { DockerGatewayApi, DockerInspect } from "./hermes-docker-gateway";

/**
 * The Docker CLI as the small surface `createHermesDockerGateway` needs.
 *
 * The adapter never passes a user string to the shell: every call is an argv to `docker` with
 * `shell: false`, and the inspected document is parsed here. Output is capped, because a broken
 * daemon or a huge inspect is not a reason to hold the server's memory.
 */
export function createDockerCliApi(
  options: {
    docker?: string;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): DockerGatewayApi {
  const binary = options.docker ?? "docker";
  const timeoutMs = options.timeoutMs ?? 20_000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const run = (args: string[]): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = spawn(binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("The Docker command timed out."));
      }, timeoutMs);
      child.stdout.on("data", (part: Buffer) => {
        stdout += part.toString();
        if (stdout.length > 1_000_000) child.kill("SIGKILL");
      });
      child.stderr.on("data", (part: Buffer) => {
        stderr += part.toString();
        if (stderr.length > 16_000) child.kill("SIGKILL");
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new Error("The Docker command could not start."));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code !== 0)
          reject(
            new Error(
              `The Docker command failed${stderr.trim() ? `: ${stderr.trim()}` : "."}`,
            ),
          );
        else resolve(stdout);
      });
    });

  return {
    async inspect(id) {
      const output = await run(["inspect", id]);
      const rows = JSON.parse(output) as unknown;
      if (!Array.isArray(rows) || rows.length !== 1)
        throw new Error("The Docker inspect result was not one container.");
      return rows[0] as DockerInspect;
    },
    async signal(id, signal) {
      await run(["kill", "--signal", signal, id]);
    },
    async start(id) {
      await run(["start", id]);
    },
    sleep,
  };
}
