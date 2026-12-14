/** Verify identity and published ports from a fresh Docker inspect before any gateway signal. */
export function assertManagedHermesTarget(
  input: {
    installation: string;
    containerId: string;
    name: string;
    labels: Record<string, string | undefined>;
    running: boolean;
    pid: number;
    networkMode: string;
    publishedPorts: number[];
  },
  options: { allowStopped?: boolean } = {},
): void {
  const protectedNames = new Set([
    "plataforma-hermes",
    "other-project-hermes",
    "other-project-waha",
    "another-project-waha",
  ]);
  const protectedPorts = new Set([
    3905, 3906, 4310, 47820, 47821, 47823, 8642, 8652,
  ]);
  if (
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.installation) ||
    !/^[a-f0-9]{64}$/.test(input.containerId) ||
    protectedNames.has(input.name) ||
    input.name !== `openbot-hermes-${input.installation}` ||
    input.labels["org.openbot.installation"] !== input.installation ||
    input.labels["org.openbot.component"] !== "hermes-gateway" ||
    (!options.allowStopped && !input.running) ||
    (input.running && (!Number.isSafeInteger(input.pid) || input.pid <= 1)) ||
    input.networkMode === "host" ||
    input.networkMode.startsWith("container:") ||
    input.publishedPorts.some(
      (port) =>
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        protectedPorts.has(port),
    )
  ) {
    throw new Error("Gateway target could not be verified safely.");
  }
}
