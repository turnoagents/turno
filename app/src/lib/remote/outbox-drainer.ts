/**
 * App-level drainer for the phone outbox.
 *
 * Runs whenever the remote link becomes online (`direct` or `relay`), regardless of which screen or
 * conversation is open. Each pending outbox item is forwarded one by one in FIFO order to the
 * computer's server queue (`POST /api/channels/:channelId/queue`) with its original phone-minted
 * UUID `id`, making retries idempotent and letting the server queue coordinate busy agents.
 */
import type { QueryClient } from "@tanstack/react-query";
import { enqueueServerMessage } from "@/components/channels/composer/queue-store";
import { channelKeys } from "@/lib/channels/queries";
import { withQuote } from "@/lib/channels/quote";
import {
  listAllRemoteOutbox,
  removeRemoteOutboxEntry,
  updateRemoteOutboxEntry,
} from "./outbox";
import { getRemoteOfflineScope, isRemoteOnline } from "./session";

let activeDrain: Promise<void> | null = null;
let pendingDrainAgain = false;

function isTransientError(error: unknown): boolean {
  if (!isRemoteOnline()) return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  ) {
    const status = (error as { status: number }).status;
    return status >= 500 || status === 408 || status === 429;
  }
  return true;
}

async function runDrainPass(queryClient?: QueryClient): Promise<void> {
  if (!isRemoteOnline()) return;
  const scope = getRemoteOfflineScope();
  if (!scope) return;

  const entries = await listAllRemoteOutbox(scope);
  const drainedChannels = new Set<string>();

  for (const entry of entries) {
    if (!isRemoteOnline()) break;
    // Skip items explicitly marked failed until the person taps Retry.
    if (entry.status === "failed") continue;

    await updateRemoteOutboxEntry(entry.id, {
      status: "sending",
      error: undefined,
    });

    const content = entry.replyTo?.text
      ? withQuote(entry.text, entry.replyTo.text)
      : entry.text;

    try {
      await enqueueServerMessage(entry.channelId, {
        id: entry.id,
        text: content,
        attachments: [],
        commandIds: entry.commandIds,
        connectionKeys: entry.connectionKeys,
        agentId: entry.agentId ?? undefined,
      });
      await removeRemoteOutboxEntry(entry.id);
      drainedChannels.add(entry.channelId);
    } catch (error) {
      if (isTransientError(error)) {
        await updateRemoteOutboxEntry(entry.id, {
          status: "queued",
          error: undefined,
        });
        break;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Couldn't send this message.";
      await updateRemoteOutboxEntry(entry.id, {
        status: "failed",
        error: message,
      });
    }
  }

  if (queryClient && drainedChannels.size > 0) {
    void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
    for (const channelId of drainedChannels) {
      void queryClient.invalidateQueries({
        queryKey: channelKeys.detail(channelId),
      });
    }
  }
}

/**
 * Triggers a single-flight drain of all pending phone outbox messages into the server queue.
 */
export function drainRemoteOutbox(queryClient?: QueryClient): Promise<void> {
  if (activeDrain) {
    pendingDrainAgain = true;
    return activeDrain;
  }
  const run = (async () => {
    do {
      pendingDrainAgain = false;
      await runDrainPass(queryClient);
    } while (pendingDrainAgain && isRemoteOnline());
  })().finally(() => {
    if (activeDrain === run) {
      activeDrain = null;
    }
  });
  activeDrain = run;
  return run;
}
