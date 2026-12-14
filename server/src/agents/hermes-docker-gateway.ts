import { assertManagedHermesTarget } from "./hermes-target-guard";

type Identity = { pid: number; generation: string };
export type DockerInspect = {
  Id: string;
  Name: string;
  Config: { Labels?: Record<string, string> | null };
  HostConfig: {
    NetworkMode: string;
    PortBindings?: Record<string, { HostPort: string }[] | null>;
  };
  State: { Running: boolean; Pid: number; StartedAt: string };
  NetworkSettings: { Ports?: Record<string, { HostPort: string }[] | null> };
};

/** Docker API abstracted to make the target and every signal testable without a daemon. */
export type DockerGatewayApi = {
  inspect(id: string): Promise<DockerInspect>;
  signal(id: string, signal: "SIGTERM" | "SIGKILL"): Promise<void>;
  start(id: string): Promise<void>;
  sleep(ms: number): Promise<void>;
};

/** The caller must supply an installation-owned immutable Docker container id, never a user input. */
export function createHermesDockerGateway(input: {
  installation: string;
  containerId: string;
  docker: DockerGatewayApi;
  stopTimeoutMs?: number;
}) {
  const inspect = async (): Promise<DockerInspect> => {
    const result = await input.docker.inspect(input.containerId);
    if (result.Id !== input.containerId)
      throw new Error("Gateway identity changed.");
    return result;
  };
  const checked = (
    row: DockerInspect,
    options: { allowStopped?: boolean } = {},
  ): Identity => {
    const bindings = [
      ...Object.values(row.NetworkSettings.Ports ?? {}),
      ...Object.values(row.HostConfig.PortBindings ?? {}),
    ];
    const ports = bindings.flatMap((items) =>
      (items ?? []).map((entry) => Number(entry.HostPort)),
    );
    assertManagedHermesTarget(
      {
        installation: input.installation,
        containerId: row.Id,
        name: row.Name.replace(/^\//, ""),
        labels: row.Config.Labels ?? {},
        running: row.State.Running,
        pid: row.State.Pid,
        networkMode: row.HostConfig.NetworkMode,
        publishedPorts: ports,
      },
      options,
    );
    if (!row.State.StartedAt) throw new Error("Gateway generation is missing.");
    return { pid: row.State.Pid, generation: row.State.StartedAt };
  };
  const checkedRunning = (row: DockerInspect): Identity => checked(row);
  const same = (actual: Identity, expected: Identity) =>
    actual.pid === expected.pid && actual.generation === expected.generation;
  return {
    async identity(): Promise<Identity> {
      return checkedRunning(await inspect());
    },
    /** Read the container without requiring it to be running; used by boot recovery. */
    async current(): Promise<{
      running: boolean;
      identity: Identity | null;
    }> {
      const row = await inspect();
      const identity = checked(row, { allowStopped: true });
      return row.State.Running
        ? { running: true, identity }
        : { running: false, identity: null };
    },
    async stop(old: Identity): Promise<void> {
      if (!same(checkedRunning(await inspect()), old))
        throw new Error("Gateway identity changed.");
      await input.docker.signal(input.containerId, "SIGTERM");
      const deadline = Date.now() + (input.stopTimeoutMs ?? 3_000);
      while (Date.now() < deadline) {
        const row = await inspect();
        if (!row.State.Running) return;
        if (!same(checkedRunning(row), old))
          throw new Error("Gateway identity changed.");
        await input.docker.sleep(100);
      }
      if (!same(checkedRunning(await inspect()), old))
        throw new Error("Gateway identity changed.");
      await input.docker.signal(input.containerId, "SIGKILL");
      for (let attempt = 0; attempt < 50; attempt++) {
        const row = await inspect();
        if (!row.State.Running) return;
        if (!same(checkedRunning(row), old))
          throw new Error("Gateway identity changed.");
        await input.docker.sleep(100);
      }
      throw new Error("Gateway stop was not confirmed.");
    },
    async start(old: Identity): Promise<Identity> {
      const before = await inspect();
      if (before.State.Running || before.State.StartedAt !== old.generation)
        throw new Error("Gateway is not confirmed stopped.");
      // A stopped container's identity, label, network and published ports must still match.
      checked(
        { ...before, State: { ...before.State, Running: true, Pid: old.pid } },
        { allowStopped: true },
      );
      await input.docker.start(input.containerId);
      for (let attempt = 0; attempt < 50; attempt++) {
        const row = await inspect();
        if (row.State.Running) {
          const next = checkedRunning(row);
          if (next.pid === old.pid || next.generation === old.generation)
            throw new Error("A new gateway process was not confirmed.");
          return next;
        }
        await input.docker.sleep(100);
      }
      throw new Error("Gateway start was not confirmed.");
    },
    /**
     * Boot recovery has no previous identity to compare with: the server that held it is gone.
     * Verify the stopped target, start it, and require a generation different from the one on disk.
     */
    async startStopped(): Promise<Identity> {
      const before = await inspect();
      if (before.State.Running)
        throw new Error(
          "The gateway is still running; stop it before starting a new generation.",
        );
      if (!before.State.StartedAt)
        throw new Error("Gateway generation is missing.");
      checked(before, { allowStopped: true });
      const oldGeneration = before.State.StartedAt;
      await input.docker.start(input.containerId);
      for (let attempt = 0; attempt < 50; attempt++) {
        const row = await inspect();
        if (row.State.Running) {
          const next = checkedRunning(row);
          if (next.generation === oldGeneration)
            throw new Error("A new gateway process was not confirmed.");
          return next;
        }
        await input.docker.sleep(100);
      }
      throw new Error("Gateway start was not confirmed.");
    },
  };
}

/**
 * Resolve a configured container name once, then never dial that name again: every later signal
 * goes to the verified immutable id, so a recreated container cannot inherit the old one's intent.
 */
export async function createHermesDockerGatewayFromName(options: {
  installation: string;
  containerName: string;
  docker: DockerGatewayApi;
  stopTimeoutMs?: number;
}) {
  const row = await options.docker.inspect(options.containerName);
  if (row.Name.replace(/^\//, "") !== options.containerName)
    throw new Error("The configured gateway container is not the named one.");
  return createHermesDockerGateway({
    installation: options.installation,
    containerId: row.Id,
    docker: options.docker,
    ...(options.stopTimeoutMs === undefined
      ? {}
      : { stopTimeoutMs: options.stopTimeoutMs }),
  });
}
