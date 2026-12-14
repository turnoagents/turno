/**
 * The two pollers. Cloud API is webhook-only; Baileys is a local bridge that exposes `/messages`;
 * Telegram can run without a public URL through `getUpdates`. The handlers are the same ones the
 * webhooks call, so a pairing code or an opt-out behaves the same on every entry.
 *
 * SINGLE POLLER PER ACCOUNT is a deployment assumption here (one server, or a leader). The inbox's
 * unique key makes a duplicate update harmless if two pollers briefly overlap; a multi-replica
 * deployment should add a lease before turning Telegram polling on everywhere.
 */
import type { AccountService } from "./accounts";
import type { InboundHandler } from "./inbound";
import type { DeliveryStore } from "./store";
import { parseTelegramUpdate } from "./telegram";
import { DeliveryProviderError } from "./types";
import type { WhatsAppAgentDownloadedMedia } from "./whatsapp-agent";

type AgentPollState = {
  nextAllowedAt: number;
  errorStreak: number;
  conflictCount: number;
  inFlight: boolean;
  offset?: number;
};

export function createDeliveryRunners(input: {
  store: Pick<DeliveryStore, "activeAccounts" | "setAccountStatus"> & {
    updateAccount?: DeliveryStore["updateAccount"];
  };
  accounts: AccountService;
  inbound: InboundHandler;
  whatsappEveryMs?: number;
  /** How long an empty transport waits before asking the database again. */
  idleEveryMs?: number;
  telegramTimeoutSeconds?: number;
  whatsappAgentTimeoutSeconds?: number;
  whatsappAgentConflictBackoffMs?: number;
  whatsappAgentRateLimitBackoffMs?: number;
  whatsappAgentBaseBackoffMs?: number;
  whatsappAgentMaxBackoffMs?: number;
  now?: () => number;
  onWhatsAppAgentMedia?: (info: {
    accountId: string;
    messageId: string;
    mediaId: string;
    kind: string;
    downloaded: WhatsAppAgentDownloadedMedia;
  }) => Promise<void> | void;
}) {
  const offsets = new Map<string, number>();
  const agentPollStates = new Map<string, AgentPollState>();
  let stopped = false;
  let whatsappLoop: Promise<void> | undefined;
  let telegramLoop: Promise<void> | undefined;
  let whatsappAgentLoop: Promise<void> | undefined;
  const whatsappEveryMs = input.whatsappEveryMs ?? 1_000;
  const idleEveryMs = input.idleEveryMs ?? 5_000;
  const telegramTimeout = input.telegramTimeoutSeconds ?? 25;
  const whatsappAgentTimeout = input.whatsappAgentTimeoutSeconds ?? 15;
  const conflictBackoffMs = input.whatsappAgentConflictBackoffMs ?? 60_000;
  const rateLimitBackoffMs = input.whatsappAgentRateLimitBackoffMs ?? 60_000;
  const baseBackoffMs = input.whatsappAgentBaseBackoffMs ?? 2_000;
  const maxBackoffMs = input.whatsappAgentMaxBackoffMs ?? 60_000;
  const now = input.now ?? Date.now;

  type Sweep = { handled: number; active: number };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function sweepWhatsApp(): Promise<Sweep> {
    let handled = 0;
    let accounts: Awaited<ReturnType<typeof input.store.activeAccounts>>;
    try {
      accounts = await input.store.activeAccounts("whatsapp");
    } catch {
      return { handled: 0, active: 0 };
    }
    for (const account of accounts) {
      if (account.status === "disabled") continue;
      if (
        account.status === "action_required" &&
        account.lastErrorCode === "whatsapp_logged_out"
      )
        continue;
      try {
        const client = await input.accounts.bridgeClient(account);
        const health = await client.health();
        if (health?.status === "connected" && account.status !== "connected")
          await input.store.setAccountStatus(account.id, "connected", null);
        for (const message of await client.messages()) {
          await input.inbound.bridgeMessage(account, message, client);
          handled += 1;
        }
      } catch {
        // The bridge is starting or reconnecting; the next tick tries again.
      }
    }
    return { handled, active: accounts.length };
  }

  async function sweepTelegram(): Promise<Sweep> {
    let handled = 0;
    let accounts: Awaited<ReturnType<typeof input.store.activeAccounts>>;
    try {
      accounts = await input.store.activeAccounts("telegram");
    } catch {
      return { handled: 0, active: 0 };
    }
    for (const account of accounts) {
      if (account.status === "disabled") continue;
      if (account.config.webhook === true) continue;
      try {
        const transport = await input.accounts.telegramTransport(account);
        const offset = offsets.get(account.id) ?? 0;
        const updates = await transport.getUpdates(offset, telegramTimeout);
        for (const update of updates) {
          const raw = update as { update_id?: unknown };
          if (typeof raw.update_id === "number")
            offsets.set(account.id, raw.update_id + 1);
          const parsed = parseTelegramUpdate(update);
          if (parsed && !parsed.isBot) {
            await input.inbound.telegramUpdate(account, parsed);
            handled += 1;
          }
        }
      } catch {
        // Network or 429: back off in the loop below.
      }
    }
    return { handled, active: accounts.length };
  }

  async function sweepWhatsAppAgent(): Promise<Sweep> {
    let handled = 0;
    let accounts: Awaited<ReturnType<typeof input.store.activeAccounts>>;
    try {
      accounts = await input.store.activeAccounts("whatsapp_agent");
    } catch {
      return { handled: 0, active: 0 };
    }
    for (const account of accounts) {
      if (account.status === "disabled") continue;
      if (
        account.status === "action_required" &&
        account.lastErrorCode === "whatsapp_agent_token_invalid"
      )
        continue;
      const state: AgentPollState = agentPollStates.get(account.id) ?? {
        nextAllowedAt: 0,
        errorStreak: 0,
        conflictCount: 0,
        inFlight: false,
      };
      agentPollStates.set(account.id, state);
      if (state.inFlight) continue;
      if (now() < state.nextAllowedAt) continue;

      const persistedOffset =
        typeof account.config.nextOffset === "number" &&
        Number.isFinite(account.config.nextOffset)
          ? account.config.nextOffset
          : state.offset;

      state.inFlight = true;
      try {
        const transport = await input.accounts.whatsappAgentTransport(account);
        const result = await transport.getUpdates({
          ...(persistedOffset !== undefined ? { offset: persistedOffset } : {}),
          timeoutSeconds: whatsappAgentTimeout,
        });
        state.errorStreak = 0;
        state.conflictCount = 0;
        state.nextAllowedAt = 0;
        if (
          account.status !== "connected" ||
          account.lastErrorCode === "whatsapp_agent_in_use_elsewhere"
        ) {
          await input.store.setAccountStatus(account.id, "connected", null);
        }
        if (
          result.nextOffset !== null &&
          result.nextOffset !== persistedOffset
        ) {
          state.offset = result.nextOffset;
          account.config = { ...account.config, nextOffset: result.nextOffset };
          await input.store
            .updateAccount?.(account.id, {
              config: account.config,
            })
            .catch(() => undefined);
        }
        for (const message of result.messages) {
          await input.inbound.whatsappAgentMessage(
            account,
            message,
            transport,
            input.onWhatsAppAgentMedia
              ? { onMediaDownloaded: input.onWhatsAppAgentMedia }
              : undefined,
          );
          handled += 1;
        }
      } catch (error) {
        if (
          error instanceof DeliveryProviderError &&
          error.provider === "WhatsAppAgent"
        ) {
          if (error.code === "token_invalid") {
            await input.store
              .setAccountStatus(
                account.id,
                "action_required",
                "whatsapp_agent_token_invalid",
              )
              .catch(() => undefined);
          } else if (error.code === "poll_replaced") {
            state.conflictCount += 1;
            state.nextAllowedAt = now() + conflictBackoffMs;
            if (state.conflictCount >= 2) {
              await input.store
                .setAccountStatus(
                  account.id,
                  "connected",
                  "whatsapp_agent_in_use_elsewhere",
                )
                .catch(() => undefined);
            }
          } else if (error.code === "rate_limited") {
            state.nextAllowedAt = now() + rateLimitBackoffMs;
          } else {
            state.errorStreak += 1;
            const delay = Math.min(
              maxBackoffMs,
              baseBackoffMs * 2 ** (state.errorStreak - 1),
            );
            state.nextAllowedAt = now() + delay;
          }
        } else {
          state.errorStreak += 1;
          const delay = Math.min(
            maxBackoffMs,
            baseBackoffMs * 2 ** (state.errorStreak - 1),
          );
          state.nextAllowedAt = now() + delay;
        }
      } finally {
        state.inFlight = false;
      }
    }
    return { handled, active: accounts.length };
  }

  /*
   * Poll at the transport's own pace while there is an account to poll, and back off when there is
   * none. The empty case used to build a select every second for each transport: with no account at
   * all that was the largest single consumer of the API process, and it bought nothing.
   */
  async function whatsappForever(): Promise<void> {
    while (!stopped) {
      let result: Sweep = { handled: 0, active: 0 };
      try {
        result = await sweepWhatsApp();
      } catch {
        result = { handled: 0, active: 0 };
      }
      await sleep(result.active > 0 ? whatsappEveryMs : idleEveryMs);
    }
  }

  async function telegramForever(): Promise<void> {
    while (!stopped) {
      let result: Sweep = { handled: 0, active: 0 };
      try {
        result = await sweepTelegram();
      } catch {
        result = { handled: 0, active: 0 };
      }
      const delay =
        result.active === 0 ? idleEveryMs : result.handled > 0 ? 0 : 1_000;
      if (delay > 0) await sleep(delay);
    }
  }

  async function whatsappAgentForever(): Promise<void> {
    while (!stopped) {
      let result: Sweep = { handled: 0, active: 0 };
      try {
        result = await sweepWhatsAppAgent();
      } catch {
        result = { handled: 0, active: 0 };
      }
      const delay =
        result.active === 0 ? idleEveryMs : result.handled > 0 ? 0 : 1_000;
      if (delay > 0) await sleep(delay);
    }
  }

  function start(): void {
    stopped = false;
    if (!whatsappLoop) whatsappLoop = whatsappForever();
    if (!telegramLoop) telegramLoop = telegramForever();
    if (!whatsappAgentLoop) whatsappAgentLoop = whatsappAgentForever();
  }

  async function stop(): Promise<void> {
    stopped = true;
    await Promise.all([whatsappLoop, telegramLoop, whatsappAgentLoop]);
    whatsappLoop = undefined;
    telegramLoop = undefined;
    whatsappAgentLoop = undefined;
  }

  return { sweepWhatsApp, sweepTelegram, sweepWhatsAppAgent, start, stop };
}
