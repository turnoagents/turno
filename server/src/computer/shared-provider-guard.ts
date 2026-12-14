/**
 * S-01 (#405, #772) — `COMPUTER_PROVIDER=shared` with more than one active person.
 *
 * WHAT IS SAFE. One shared computer is a legitimate way to run a personal or single-person
 * deployment: `activePeople <= 1` changes nothing.
 *
 * WHAT HAPPENS WITH MORE THAN ONE. The server still starts, because refusing to boot would take
 * down an installation that updated into this state. Instead the gate is a **live** object: boot
 * and every person change re-count the active people, `/api/capabilities` reads the current state,
 * every gateway call asks `isBlocked()` per call, and `/api/computers` checks per request. A person
 * who arrives after boot by invitation, SSO, SCIM or the admin screen therefore blocks the computer
 * immediately. It is sticky: revoking somebody does not reopen it until a restart, as the message
 * says.
 *
 * The refusal to create or invite a second person is still HTTP 409 (`assertCanAddPerson...`).
 */
import { ComputerUnavailableError } from "./client";

export const SHARED_COMPUTER_BLOCKED_MESSAGE =
  "Este servidor está com COMPUTER_PROVIDER=shared e mais de uma pessoa ativa. Um computador compartilhado não isola as pessoas, então as ações de computador estão bloqueadas. Troque para um provider isolado (COMPUTER_PROVIDER=kubernetes, docker ou daytona) ou remova as pessoas extras e reinicie o servidor.";

export const SHARED_COMPUTER_INVITE_REFUSAL_MESSAGE =
  "Cannot invite or create another person while COMPUTER_PROVIDER=shared is active: a shared computer has no isolation between people. Switch to an isolated computer provider before adding a second person.";

export class SharedComputerMultiPersonError extends Error {
  readonly status = 409 as const;
  readonly code = "shared_computer_single_person_only" as const;
  override name = "SharedComputerMultiPersonError";
  constructor(message = SHARED_COMPUTER_INVITE_REFUSAL_MESSAGE) {
    super(message);
  }
}

export function isSharedComputerProvider(input: {
  providerIsolation?: string | null;
  providerName?: string | null;
  envComputerProvider?: string | null;
}): boolean {
  const iso = (input.providerIsolation ?? "").trim().toLowerCase();
  const name = (input.providerName ?? "").trim().toLowerCase();
  const env = (input.envComputerProvider ?? "").trim().toLowerCase();
  return iso === "shared" || name === "shared" || env === "shared";
}

export type SharedComputerAccess = {
  shared: boolean;
  activePeople: number;
  blocked: boolean;
  message: string;
};

export type SharedComputerGate = {
  /**
   * Whether the computer is blocked. Reads the real count from the database (a 2 s cache) on every
   * check, so any person-creation path — known or future — is covered without a hook. Sticky: once
   * blocked, it stays blocked until a restart.
   */
  isBlocked(): Promise<boolean>;
  /** The last known value, for the two synchronous gateway methods. Never triggers a count. */
  isBlockedCached(): boolean;
  current(): SharedComputerAccess;
  /** Runs `isBlocked()` (cache-aware) and returns the state for capabilities. */
  snapshot(): Promise<SharedComputerAccess>;
  /** Forces the count now and returns the fresh state. */
  refresh(): Promise<SharedComputerAccess>;
  /** Marks the cache stale; the next isBlocked() counts. Does not unblock. */
  invalidate(): void;
  /** For a path that knows the deployment is unsafe but cannot count. */
  markBlocked(): void;
};

const ACTIVE_PEOPLE_CACHE_MS = 2_000;

/**
 * The live gate reads the database, not a boot snapshot and not a hook. The count is a single SQL
 * query (8 ms with 10,001 people) cached for 2 s, so `organizationAuth`, an SSO invitation or a row
 * inserted directly by an operator is covered on the next request. The hooks remain only as cache
 * invalidation, and the gate is sticky.
 */
export function createSharedComputerGate(input: {
  /** Read on demand: the provider instance may be created after the gate. */
  shared: () => boolean;
  countActive: () => Promise<number>;
}): SharedComputerGate {
  let activePeople = 0;
  let blocked = false;
  let lastCountAt = 0;
  let inFlight: Promise<SharedComputerAccess> | null = null;

  const gate: SharedComputerGate = {
    isBlockedCached: () => blocked,
    current: () => ({
      shared: input.shared(),
      activePeople,
      blocked,
      message: blocked ? SHARED_COMPUTER_BLOCKED_MESSAGE : "",
    }),
    async snapshot() {
      await gate.isBlocked();
      return gate.current();
    },
    async isBlocked() {
      if (!input.shared()) return false;
      if (blocked) return true;
      if (
        lastCountAt > 0 &&
        Date.now() - lastCountAt < ACTIVE_PEOPLE_CACHE_MS
      ) {
        return false;
      }
      return (await gate.refresh()).blocked;
    },
    async refresh() {
      if (blocked) return gate.current();
      if (inFlight) return await inFlight;
      inFlight = (async () => {
        try {
          if (input.shared()) {
            activePeople = Math.max(0, Math.trunc(await input.countActive()));
            if (activePeople > 1) blocked = true;
          }
          lastCountAt = Date.now();
        } catch (error) {
          // A count that cannot be read is the unsafe direction on a shared computer: fail closed.
          if (input.shared()) blocked = true;
          console.error(
            JSON.stringify({
              type: "shared-computer-count-failed",
              error: error instanceof Error ? error.name : "unknown",
            }),
          );
        }
        return gate.current();
      })().finally(() => {
        inFlight = null;
      });
      return await inFlight;
    },
    invalidate() {
      lastCountAt = 0;
    },
    markBlocked() {
      if (input.shared()) blocked = true;
    },
  };
  return gate;
}

/** One-shot assessment, for boot and tests. The live gate is what production keeps. */
export async function assessSharedComputerProvider(input: {
  providerIsolation?: string | null;
  providerName?: string | null;
  envComputerProvider?: string | null;
  countActive: () => Promise<number>;
}): Promise<SharedComputerAccess> {
  const gate = createSharedComputerGate({
    shared: () => isSharedComputerProvider(input),
    countActive: input.countActive,
  });
  return gate.refresh();
}

/** The public shape `/api/capabilities` uses, so the warning cannot drift from the guard. */
export function capabilitiesComputerState(input: {
  shared: boolean;
  blocked: boolean;
  message: string;
}): { shared: boolean; multiPersonBlocked?: boolean; message?: string } {
  return {
    shared: input.shared,
    ...(input.blocked
      ? { multiPersonBlocked: true, message: input.message }
      : {}),
  };
}

/**
 * Methods that are synchronous in `ComputerGateway`. They keep returning a value; every other
 * function is wrapped as a promise, which is what the interface declares. No `constructor.name`
 * inspection: a method that returns a promise without being `async` still gets a rejection.
 */
const SYNC_GATEWAY_METHODS = new Set(["addressOf", "tokenFor"]);

/** Refuses every function on the gateway while `blocked()` is true, checked per call. */
export function guardComputerGateway<T extends object>(
  gateway: T,
  options: {
    blocked: () => boolean | Promise<boolean>;
    /** The cached value, for `addressOf`/`tokenFor`, which cannot await. */
    blockedCached?: () => boolean;
    message?: string;
  },
): T {
  return new Proxy(gateway, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (SYNC_GATEWAY_METHODS.has(String(property))) {
        return (...args: unknown[]) => {
          if (options.blockedCached?.() === true) {
            throw new ComputerUnavailableError(
              options.message ?? SHARED_COMPUTER_BLOCKED_MESSAGE,
            );
          }
          return (value as (...inner: unknown[]) => unknown).apply(
            target,
            args,
          );
        };
      }
      return async (...args: unknown[]) => {
        let blocked = false;
        try {
          blocked = await options.blocked();
        } catch {
          blocked = true;
        }
        if (blocked) {
          throw new ComputerUnavailableError(
            options.message ?? SHARED_COMPUTER_BLOCKED_MESSAGE,
          );
        }
        return await (value as (...inner: unknown[]) => unknown).apply(
          target,
          args,
        );
      };
    },
  });
}

export async function assertCanAddPersonUnderComputerProvider(input: {
  providerIsolation?: string | null;
  providerName?: string | null;
  envComputerProvider?: string | null;
  countActive: () => Promise<number>;
}): Promise<void> {
  const shared = isSharedComputerProvider(input);
  if (!shared) return;
  if ((await input.countActive()) >= 1) {
    throw new SharedComputerMultiPersonError(
      SHARED_COMPUTER_INVITE_REFUSAL_MESSAGE,
    );
  }
}
