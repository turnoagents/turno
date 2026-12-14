import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import type { ComputerSeat } from "../src/computer/computer-key";
import { personSeat } from "../src/computer/computer-key";
import {
  type ComputerGateway,
  ComputerNotRunningError,
  ComputerStillStartingError,
} from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";

describe("computer routes", () => {
  test("gets a screenshot through the governed computer gateway", async () => {
    const requestedBotIds: string[] = [];
    // The panel's route goes through the gateway's LOOKING call (#277): the picture is the same, and the
    // call that may launch a browser is never made for it.
    let launching = 0;
    const gateway = {
      seatFor: async (botId: string, personId: string) =>
        personSeat(personId, botId),
      status: async (seat: ComputerSeat) => ({
        botId: seat.botId,
        state: "ready",
      }),
      watchScreenshot: async (seat: ComputerSeat) => {
        requestedBotIds.push(seat.botId);
        return { image: "aGVsbG8=", mimeType: "image/png" as const };
      },
      screenshot: async () => {
        launching++;
        throw new Error("the panel must not use the launching screenshot");
      },
    } as unknown as ComputerGateway;
    const policyStore = {} as PolicyStore;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", { id: "user-1", email: "u@openbot.test" } as never);
      await next();
    };
    // Permissive: what this covers is the gateway seam, not who may act as the Bot. That question
    // has its own suite in bot-access.test.ts.
    const routes = createComputerRoutes(
      gateway,
      policyStore,
      requireUser,
      async () => true,
    );

    const response = await routes.request(
      "http://openbot.test/bot-17/screenshot",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      image: "aGVsbG8=",
      mimeType: "image/png",
    });
    expect(requestedBotIds).toEqual(["bot-17"]);
    expect(launching).toBe(0);
  });

  test("a control read that outlives the deadline answers 503 and aborts the gateway call", async () => {
    let received: AbortSignal | undefined;
    const gateway = {
      seatFor: async (botId: string, personId: string) =>
        personSeat(personId, botId),
      control: async (
        _seat: ComputerSeat,
        _requestId?: string,
        signal?: AbortSignal,
      ) => {
        received = signal;
        await new Promise(() => undefined);
        return { holder: "bot" };
      },
    } as unknown as ComputerGateway;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", { id: "user-1", email: "u@openbot.test" } as never);
      await next();
    };
    const routes = createComputerRoutes(
      gateway,
      {} as PolicyStore,
      requireUser,
      async () => true,
    );

    const started = Date.now();
    const response = await routes.request("http://openbot.test/bot-17/control");
    expect(response.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(received?.aborted).toBe(true);
  }, 5_000);
});

/**
 * The panel only LOOKS (#277). Opening it, or leaving it open, must never start a browser the Bot is not
 * using: a browser Stop had killed came back within three seconds, 108 MiB to 712 MiB, because the panel's
 * once-a-second screenshot launched it. A closed browser is an answer, not an error and not a launch.
 */
describe("a computer whose browser is closed", () => {
  test("is shown as closed, and the panel's poll never takes the launching screenshot", async () => {
    let launching = 0;
    let looks = 0;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", { id: "user-1", email: "u@openbot.test" } as never);
      await next();
    };
    const routes = createComputerRoutes(
      {
        seatFor: async (botId: string, personId: string) =>
          personSeat(personId, botId),
        status: async (seat: ComputerSeat) => ({
          botId: seat.botId,
          state: "ready",
        }),
        watchScreenshot: async () => {
          looks++;
          return { browserClosed: true };
        },
        screenshot: async () => {
          launching++;
          throw new Error("must not be called");
        },
      } as unknown as ComputerGateway,
      {} as PolicyStore,
      requireUser,
      async () => true,
    );

    // Ten polls, a panel left open for ten seconds.
    for (let poll = 0; poll < 10; poll++) {
      const response = await routes.request("http://openbot.test/b/screenshot");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        ready: true,
        browserClosed: true,
      });
    }
    expect(looks).toBe(10);
    expect(launching).toBe(0);
  });
});

/**
 * Watching a computer must not start it, and a slow start must not read as a failure.
 *
 * `screenshot` resumes a suspended computer on the way, so the panel polling it once a second used
 * to be what woke every Bot it was opened on, and the first poll to give up drew "can't show the
 * screen" over a computer that was simply still booting.
 */
describe("a computer that is not ready yet", () => {
  function routesFor(gateway: Partial<ComputerGateway>) {
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", { id: "user-1", email: "u@openbot.test" } as never);
      await next();
    };
    return createComputerRoutes(
      {
        seatFor: async (botId: string, personId: string) =>
          personSeat(personId, botId),
        ...gateway,
      } as ComputerGateway,
      {} as PolicyStore,
      requireUser,
      async () => true,
    );
  }

  test("three windows watching the same wheel share one read of it", async () => {
    let reads = 0;
    let answer!: (state: Record<string, unknown>) => void;
    const routes = routesFor({
      control: () => {
        reads++;
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    });

    const watching = [
      routes.request("http://openbot.test/bot-17/control"),
      routes.request("http://openbot.test/bot-17/control"),
      routes.request("http://openbot.test/bot-17/control"),
    ];
    // Let all three arrive at the route before the first read answers.
    await Bun.sleep(20);
    expect(reads).toBe(1);
    answer({
      holder: "bot",
      since: "2026-12-03T00:00:00.000Z",
      requested: false,
      transitioning: false,
      resumeSnapshotRequired: false,
      recoveryRequired: false,
    });
    const responses = await Promise.all(watching);
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    expect(await responses[0]!.json()).toMatchObject({ holder: "bot" });

    // And the state it just answered is served for a second: no fourth read.
    const cached = await routes.request("http://openbot.test/bot-17/control");
    expect(cached.status).toBe(200);
    expect(reads).toBe(1);
  });

  test("a change of the wheel is read again at once, not served from the cache", async () => {
    let reads = 0;
    const state = {
      holder: "bot",
      since: "2026-12-03T00:00:00.000Z",
      requested: false,
      transitioning: false,
      resumeSnapshotRequired: false,
      recoveryRequired: false,
    };
    const routes = routesFor({
      control: async () => {
        reads++;
        return state;
      },
      takeControl: async () => ({ ...state, holder: "human" as const }),
    });

    await routes.request("http://openbot.test/bot-17/control");
    await routes.request("http://openbot.test/bot-17/control");
    expect(reads).toBe(1);

    const taken = await routes.request(
      "http://openbot.test/bot-17/control/take",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: "request-1" }),
      },
    );
    expect(taken.status).toBe(200);

    await routes.request("http://openbot.test/bot-17/control");
    expect(reads).toBe(2);
  });

  test.each(["absent", "starting"] as const)(
    "answers %s as a state, without taking a screenshot",
    async (state) => {
      let screenshots = 0;
      const routes = routesFor({
        status: async (seat: ComputerSeat) => ({ botId: seat.botId, state }),
        screenshot: async () => {
          screenshots++;
          return { base64: "AAAA", width: 1, height: 1, capturedAt: "" };
        },
      });

      const response = await routes.request("http://openbot.test/b/screenshot");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ready: false, state });
      expect(screenshots).toBe(0);
    },
  );

  test("passes an unreachable computer's reason through, still as an answer", async () => {
    const routes = routesFor({
      status: async (seat: ComputerSeat) => ({
        botId: seat.botId,
        state: "unreachable",
        reason: "The supervisor could not be reached.",
      }),
      screenshot: async () => {
        throw new Error("must not be called");
      },
    });

    const response = await routes.request("http://openbot.test/b/screenshot");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ready: false,
      state: "unreachable",
      reason: "The supervisor could not be reached.",
    });
  });

  test("a computer that is not running is a coded 503, not only a sentence", async () => {
    const routes = routesFor({
      control: async () => {
        throw new ComputerNotRunningError();
      },
    });

    const started = Date.now();
    const response = await routes.request("http://openbot.test/bot-1/control");

    expect(response.status).toBe(503);
    // The wire contract the app acts on to stop polling (#102). Pinned as a literal on purpose:
    // renaming it here must be a deliberate change on both sides, not a rename in a type.
    expect(await response.json()).toEqual({
      error: "The Bot's computer isn't running.",
      code: "computer_not_running",
    });
    // No computer is an answer, not a wait (#694): the window gets it at once and stops asking.
    expect(Date.now() - started).toBeLessThan(100);
  });

  test("an action whose cold start ran out says it was not performed, and is marked as starting", async () => {
    const routes = routesFor({
      navigate: async () => {
        throw new ComputerStillStartingError();
      },
    });

    const response = await routes.request("http://openbot.test/b/navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    });

    expect(response.status).toBe(503);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.starting).toBe(true);
    expect(body.notPerformed).toBe(true);
    expect(String(body.error)).toContain("still starting");
    expect(String(body.error)).toContain("not performed");
  });
});

/**
 * The fleet listing is the one route here that is not about the Bot in its path.
 *
 * `:botId` is ignored and the handler returns every computer, so a signed-in person asking about a
 * Bot they own learned every Bot id in the deployment and whether its computer was running,
 * private coworkers included. Being signed in is not the question; administering the deployment is.
 */
const member: AuthenticatedActor = {
  id: "user-1",
  email: "member@openbot.test",
  role: "user",
};

const administrator: AuthenticatedActor = {
  id: "admin-1",
  email: "admin@openbot.test",
  role: "admin",
};

function asActor(
  actor: AuthenticatedActor,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", actor);
    await next();
  };
}

function appFor(actor: AuthenticatedActor, computers: () => Promise<unknown>) {
  let listed = 0;
  const countingGateway = {
    seatFor: async (botId: string, personId: string) =>
      personSeat(personId, botId),
    async computers() {
      listed += 1;
      return computers();
    },
  } as ComputerGateway;

  return {
    app: createComputerRoutes(
      countingGateway,
      {} as PolicyStore,
      asActor(actor),
      // Permissive. Whether this person may act as the Bot in the path is a different question with
      // its own suite, and `:botId` is not what this route answers about anyway.
      async () => true,
    ),
    listed: () => listed,
  };
}

describe("computer fleet listing", () => {
  test("refuses a signed-in user the fleet, and does not ask the gateway", async () => {
    const { app, listed } = appFor(member, async () => ({
      isolation: "per-person",
      computers: [
        { botId: "private-coworker", running: true, startedAt: null },
      ],
    }));

    const response = await app.request("http://openbot.test/any-bot/computers");

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Only an admin can do this.",
    });
    // Refused before the gateway is asked: a check that runs after the fleet has been read is not a
    // check, it is a filter on the response.
    expect(listed()).toBe(0);
  });

  test("lets an administrator see the fleet", async () => {
    const fleet = {
      isolation: "per-person" as const,
      computers: [
        {
          botId: "private-coworker",
          running: true,
          startedAt: "2026-08-20T00:00:00.000Z",
          egress: null,
        },
      ],
    };
    const { app, listed } = appFor(administrator, async () => fleet);

    const response = await app.request("http://openbot.test/any-bot/computers");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(fleet);
    expect(listed()).toBe(1);
  });
});

/**
 * The kind of human input is what the path says, and only what the path says.
 *
 * The route checks `:kind` against the four gestures a person's mouse and keyboard produce, and then
 * built the call as `{ kind, ...body }`, so a body carrying its own `kind` replaced the value that
 * had just been checked. The gateway puts that value straight into the path it calls on the
 * computer, so the check decided one thing and the request went somewhere else.
 *
 * This route is the one that deliberately skips the policy decision and the audit row, because a
 * takeover exists so a person can type the thing nothing should keep. That makes it the worst one to
 * be able to redirect: nothing downstream writes the row that would have shown where it went.
 */
describe("human input", () => {
  function recordingGateway() {
    const calls: Array<{ botId: string; input: Record<string, unknown> }> = [];
    const gateway = {
      seatFor: async (botId: string, personId: string) =>
        personSeat(personId, botId),
      humanInput: async (botId: string, input: Record<string, unknown>) => {
        calls.push({ botId, input });
        return { ok: true };
      },
    } as unknown as ComputerGateway;
    return {
      calls,
      app: createComputerRoutes(
        gateway,
        {} as PolicyStore,
        asActor(member),
        async () => true,
      ),
    };
  }

  async function send(body: unknown, kind = "click") {
    const { app, calls } = recordingGateway();
    const response = await app.request(
      `http://openbot.test/bot-1/human/${kind}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return { response, calls };
  }

  test("carries a real gesture through with its coordinates", async () => {
    const { response, calls } = await send({ x: 10, y: 20 });

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input.kind).toBe("click");
    expect(calls[0]?.input.x).toBe(10);
  });

  test("a body naming its own kind does not decide where the call goes", async () => {
    // `../computers/reset` is the shape that matters: the gateway interpolates this into the path it
    // calls, and a fetch resolves the `..` away, so the request lands on a different endpoint of the
    // computer's API carrying the deployment's computer token.
    const { calls } = await send({ kind: "../computers/reset", x: 1, y: 1 });

    expect(calls[0]?.input.kind).toBe("click");
  });

  test("a body naming its own kind cannot reach the shell either", async () => {
    const { calls } = await send(
      { kind: "../exec", text: "cat /workspace/notes" },
      "type",
    );

    expect(calls[0]?.input.kind).toBe("type");
  }, 10_000);

  test("a kind the path does not allow is still refused", async () => {
    // The existing check, which must go on working: the four gestures are the whole surface.
    const { response, calls } = await send({ x: 1 }, "screenshot");

    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
