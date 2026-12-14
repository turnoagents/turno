import { expect, test } from "bun:test";
import {
  createHermesDockerGateway,
  type DockerGatewayApi,
} from "../src/agents/hermes-docker-gateway";

function fixture() {
  const id = "a".repeat(64);
  const calls: string[] = [];
  const row = {
    Id: id,
    Name: "/openbot-hermes-company-a",
    Config: {
      Labels: {
        "org.openbot.installation": "company-a",
        "org.openbot.component": "hermes-gateway",
      },
    },
    HostConfig: {
      NetworkMode: "bridge",
      PortBindings: { "8000/tcp": [{ HostPort: "3910" }] },
    },
    State: { Running: true, Pid: 123, StartedAt: "generation-1" },
    NetworkSettings: { Ports: {} },
  };
  const docker: DockerGatewayApi = {
    async inspect() {
      return structuredClone(row);
    },
    async signal(_id, signal) {
      calls.push(signal);
      row.State.Running = false;
    },
    async start() {
      calls.push("start");
      row.State = { Running: true, Pid: 124, StartedAt: "generation-2" };
    },
    async sleep() {},
  };
  return {
    row,
    calls,
    docker,
    gateway: createHermesDockerGateway({
      installation: "company-a",
      containerId: id,
      docker,
    }),
  };
}

test("a verified gateway is stopped and restarted as a new generation", async () => {
  const f = fixture();
  const old = await f.gateway.identity();
  await f.gateway.stop(old);
  expect(await f.gateway.start(old)).toEqual({
    pid: 124,
    generation: "generation-2",
  });
  expect(f.calls).toEqual(["SIGTERM", "start"]);
});

test("protected ports or changed identity refuse all signals", async () => {
  const f = fixture();
  const old = await f.gateway.identity();
  f.row.HostConfig.PortBindings["8000/tcp"][0]!.HostPort = "3906";
  await expect(f.gateway.stop(old)).rejects.toThrow();
  expect(f.calls).toEqual([]);
  f.row.HostConfig.PortBindings["8000/tcp"][0]!.HostPort = "3910";
  f.row.State.StartedAt = "other-generation";
  await expect(f.gateway.stop(old)).rejects.toThrow();
  expect(f.calls).toEqual([]);
});

test("boot recovery inspects a stopped container and starts a new generation", async () => {
  const f = fixture();
  const old = await f.gateway.identity();
  f.row.State.Running = false;
  f.row.State.Pid = 0;
  expect(await f.gateway.current()).toEqual({
    running: false,
    identity: null,
  });
  const next = await f.gateway.startStopped();
  expect(next).toEqual({ pid: 124, generation: "generation-2" });
  expect(next.generation).not.toBe(old.generation);
  expect(f.calls).toEqual(["start"]);
});

test("a stopped container with a protected port is never started", async () => {
  const f = fixture();
  f.row.State.Running = false;
  f.row.State.Pid = 0;
  f.row.HostConfig.PortBindings["8000/tcp"][0]!.HostPort = "8642";
  await expect(f.gateway.startStopped()).rejects.toThrow();
  expect(f.calls).toEqual([]);
});
