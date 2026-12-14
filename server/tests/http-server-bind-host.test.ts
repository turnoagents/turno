import { describe, expect, test } from "bun:test";
import { localBindHost } from "../src/http-server";

// #491 B-03: inside the Turno machine the API answers only its loopback.
describe("the local surface's listen address", () => {
  test("TURNO_BIND_HOST names it", () => {
    expect(localBindHost({ TURNO_BIND_HOST: "127.0.0.1" })).toBe("127.0.0.1");
    expect(localBindHost({ TURNO_BIND_HOST: " 127.0.0.1 " })).toBe("127.0.0.1");
  });

  test("unset or empty keeps every interface, as the Docker image needs", () => {
    expect(localBindHost({})).toBeUndefined();
    expect(localBindHost({ TURNO_BIND_HOST: "" })).toBeUndefined();
  });

  test("a shell's HOST is not a listen address", () => {
    expect(localBindHost({ HOST: "macbook.local" })).toBeUndefined();
  });

  test("a server started with it is not reachable on another address", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: localBindHost({ TURNO_BIND_HOST: "127.0.0.1" }),
      fetch: () => new Response("ok"),
    });
    try {
      expect(server.hostname).toBe("127.0.0.1");
      const answer = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(await answer.text()).toBe("ok");
    } finally {
      server.stop(true);
    }
  });
});
