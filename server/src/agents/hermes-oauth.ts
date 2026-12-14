import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

type Router = {
  request(path: string, method?: string): Promise<unknown>;
  close(): void | Promise<void>;
};
type SpawnRouter = () => Promise<Router>;
type DeviceStart = {
  session_id: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  poll_interval: number;
};

/** A single private, authenticated, loopback-only Hermes router, created for one operation. */
export function privateHermesRouter(options: {
  home: string;
  python: string;
  source: string;
  script: string;
}): SpawnRouter {
  return async () => {
    const token = randomBytes(32).toString("base64url");
    const child: ChildProcessWithoutNullStreams = spawn(
      options.python,
      [resolve(options.script)],
      {
        cwd: options.source,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          HERMES_HOME: options.home,
          PYTHONPATH: options.source,
          OPENBOT_HERMES_OAUTH_TOKEN: token,
          PYTHONUNBUFFERED: "1",
          PYTHONDONTWRITEBYTECODE: "1",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    child.stderr.resume();
    const port = await new Promise<number>((resolvePort, reject) => {
      let out = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("router unavailable"));
      }, 15_000);
      child.once("error", () => {
        clearTimeout(timer);
        reject(new Error("router unavailable"));
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("router unavailable"));
      });
      child.stdout.on("data", (part: Buffer) => {
        out += part.toString();
        if (out.length > 128) {
          clearTimeout(timer);
          child.kill();
          reject(new Error("router unavailable"));
          return;
        }
        if (!out.includes("\n")) return;
        const match = /^(\d{1,5})\r?\n/.exec(out);
        const portValue = Number(match?.[1]);
        if (!match || portValue < 1 || portValue > 65535) {
          clearTimeout(timer);
          child.kill();
          reject(new Error("router unavailable"));
          return;
        }
        clearTimeout(timer);
        resolvePort(portValue);
      });
    });
    const request = async (path: string, method = "GET"): Promise<unknown> => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error("router request failed");
      return response.json();
    };
    // The socket is already listening when its number is printed, but ASGI startup may still be running.
    try {
      let ready = false;
      for (let i = 0; i < 50; i++) {
        try {
          await request("/openbot/ready");
          ready = true;
          break;
        } catch {
          await new Promise((done) => setTimeout(done, 100));
        }
      }
      if (!ready) throw new Error("router unavailable");
      return {
        request,
        close: async () => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          await new Promise<void>((done) => {
            const timer = setTimeout(() => {
              child.kill("SIGKILL");
              done();
            }, 2_000);
            child.once("exit", () => {
              clearTimeout(timer);
              done();
            });
            child.kill();
          });
        },
      };
    } catch {
      child.kill();
      throw new Error("router unavailable");
    }
  };
}

/** Only display-safe fields escape this service; Hermes keeps all provider credentials. */
export function createHermesOAuth(
  spawnRouter: SpawnRouter,
  options: {
    onConnected?: () => Promise<void>;
    /**
     * Finishes the disconnect through the installation's persistent fence. Absent keeps logout
     * closed, which is the only safe answer when no verified gateway adapter was configured.
     */
    disconnect?: (actorUserId: string) => Promise<{ connected: false }>;
  } = {},
) {
  type State =
    | "idle"
    | "pending"
    | "connected"
    | "cancelled"
    | "expired"
    | "denied"
    | "failed"
    | "disconnected";
  type Active = {
    router: Router;
    session: string;
    deadline: number;
    timer: ReturnType<typeof setTimeout>;
    interval: ReturnType<typeof setInterval>;
  };
  let active: Active | undefined;
  let state: State = "idle";
  let tail: Promise<void> = Promise.resolve();
  let pollPending: Promise<{ state: State }> | undefined;
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = tail.then(fn, fn);
    tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };
  const finish = async (next: State) => {
    const old = active;
    active = undefined;
    state = next;
    if (old) {
      clearTimeout(old.timer);
      clearInterval(old.interval);
      await old.router.close();
    }
  };
  const poll = (): Promise<{ state: State }> => {
    if (pollPending) return pollPending;
    const task = exclusive(async () => {
      const current = active;
      if (!current) return { state, newlyConnected: false };
      if (Date.now() >= current.deadline) {
        await finish("expired");
        return { state, newlyConnected: false };
      }
      try {
        const value = (await current.router.request(
          `/api/providers/oauth/openai-codex/poll/${encodeURIComponent(current.session)}`,
        )) as { status?: unknown };
        const next: State =
          value.status === "pending"
            ? "pending"
            : value.status === "approved"
              ? "connected"
              : value.status === "cancelled"
                ? "cancelled"
                : value.status === "expired"
                  ? "expired"
                  : value.status === "denied"
                    ? "denied"
                    : "failed";
        if (next !== "pending") await finish(next);
        return { state: next, newlyConnected: next === "connected" };
      } catch {
        await finish("failed");
        return { state: "failed" as State, newlyConnected: false };
      }
    }).then(async (result) => {
      if (result.newlyConnected) {
        try {
          await options.onConnected?.();
        } catch {
          state = "failed";
          return { state };
        }
      }
      return { state: result.state };
    });
    pollPending = task;
    void task.finally(() => {
      if (pollPending === task) pollPending = undefined;
    });
    return task;
  };
  return {
    async start() {
      return exclusive(async () => {
        if (active) throw new Error("login already in progress");
        let router: Router | undefined;
        try {
          router = await spawnRouter();
          const value = (await router.request(
            "/api/providers/oauth/openai-codex/start",
            "POST",
          )) as Partial<DeviceStart>;
          const link = new URL(value.verification_url ?? "");
          if (
            link.protocol !== "https:" ||
            link.hostname !== "auth.openai.com" ||
            link.pathname !== "/codex/device" ||
            link.search ||
            link.hash ||
            link.username ||
            link.password ||
            link.port ||
            typeof value.session_id !== "string" ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(value.session_id) ||
            typeof value.user_code !== "string" ||
            !/^[a-zA-Z0-9-]{1,32}$/.test(value.user_code) ||
            typeof value.expires_in !== "number" ||
            !Number.isFinite(value.expires_in) ||
            value.expires_in <= 0
          )
            throw new Error("invalid device response");
          const expiresIn = Math.min(value.expires_in, 900);
          const pollInterval = Math.max(
            1,
            Math.min(30, Number(value.poll_interval) || 5),
          );
          const timer = setTimeout(() => {
            void exclusive(() => finish("expired"));
          }, expiresIn * 1000);
          const interval = setInterval(() => {
            void poll();
          }, pollInterval * 1000);
          timer.unref();
          interval.unref();
          active = {
            router,
            session: value.session_id,
            deadline: Date.now() + expiresIn * 1000,
            timer,
            interval,
          };
          state = "pending";
          return {
            state,
            userCode: value.user_code,
            verificationUrl: link.toString(),
            expiresIn,
            pollInterval,
          };
        } catch {
          await router?.close();
          throw new Error("Could not start model sign-in.");
        }
      });
    },
    poll,
    async cancel() {
      return exclusive(async () => {
        if (!active) return { state };
        try {
          await active.router.request(
            `/api/providers/oauth/sessions/${encodeURIComponent(active.session)}`,
            "DELETE",
          );
        } catch {
          await finish("failed");
          throw new Error("Could not cancel model sign-in.");
        }
        await finish("cancelled");
        return { state };
      });
    },
    async connected(provider: "openai-codex") {
      return exclusive(async () => {
        const existing = active?.router;
        const router = existing ?? (await spawnRouter());
        try {
          const value = (await router.request(`/openbot/pool/${provider}`)) as {
            connected?: unknown;
          };
          return value.connected === true;
        } finally {
          if (!existing) await router.close();
        }
      });
    },
    async logout(provider: "openai-codex", actorUserId?: string) {
      return exclusive(async () => {
        if (active) throw new Error("login already in progress");
        if (provider !== "openai-codex" || !options.disconnect || !actorUserId)
          throw new Error("Could not disconnect the model account safely.");
        try {
          const result = await options.disconnect(actorUserId);
          state = "disconnected";
          return result;
        } catch {
          state = "failed";
          throw new Error("Could not disconnect the model account safely.");
        }
      });
    },
    close: () => exclusive(() => finish("cancelled")),
  };
}
