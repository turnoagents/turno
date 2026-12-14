import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ComposerDraft } from "@/components/channels/composer";
import i18n from "@/i18n";
import {
  enqueueRemoteOutbox,
  listRemoteOutbox,
  type RemoteOutboxEntry,
  removeRemoteOutboxEntry,
  subscribeRemoteOutbox,
  updateRemoteOutboxEntry,
} from "@/lib/remote/outbox";
import { drainRemoteOutbox } from "@/lib/remote/outbox-drainer";
import { getRemoteOfflineScope, useRemoteSession } from "@/lib/remote/session";

export function useChannelRemoteOutbox(
  channelId: string,
  queries: QueryClient,
) {
  const remoteSession = useRemoteSession();
  const remoteAsleep =
    remoteSession.active && remoteSession.snapshot?.state === "asleep";
  const remoteScope = useMemo(
    () =>
      remoteSession.active && remoteSession.computerId && remoteSession.userId
        ? {
            computerId: remoteSession.computerId,
            userId: remoteSession.userId,
          }
        : null,
    [remoteSession.active, remoteSession.computerId, remoteSession.userId],
  );
  const [remoteOutbox, setRemoteOutbox] = useState<RemoteOutboxEntry[]>([]);
  const [remoteOutboxError, setRemoteOutboxError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!remoteScope) {
      setRemoteOutbox([]);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      void listRemoteOutbox(remoteScope, channelId).then((entries) => {
        if (!cancelled) setRemoteOutbox(entries);
      });
    };
    refresh();
    const unsubscribe = subscribeRemoteOutbox(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [remoteScope, channelId]);

  useEffect(() => {
    if (!remoteAsleep) {
      setRemoteOutboxError(null);
    }
  }, [remoteAsleep]);

  const enqueueWhileAsleep = useCallback(
    async (
      draft: ComposerDraft,
      quoted: { messageId: string; text: string } | undefined,
    ) => {
      setRemoteOutboxError(null);
      if (draft.attachments.length > 0) {
        const refusal = i18n.t(
          "Attachments can only be sent when your computer is on.",
        );
        setRemoteOutboxError(refusal);
        throw new Error(refusal);
      }
      const scope = getRemoteOfflineScope();
      if (!scope) {
        const message = i18n.t(
          "Couldn't save your message while your computer is asleep. Try again.",
        );
        setRemoteOutboxError(message);
        throw new Error(message);
      }
      try {
        await enqueueRemoteOutbox({
          scope,
          channelId,
          text: draft.text,
          agentId: draft.agentId,
          commandIds: draft.commandIds,
          connectionKeys: draft.connectionKeys,
          ...(quoted
            ? { replyTo: { id: quoted.messageId, text: quoted.text } }
            : {}),
        });
      } catch {
        const message = i18n.t(
          "Couldn't save your message while your computer is asleep. Try again.",
        );
        setRemoteOutboxError(message);
        throw new Error(message);
      }
    },
    [channelId],
  );

  const editRemoteOutbox = useCallback(async (id: string, text: string) => {
    await updateRemoteOutboxEntry(id, { text });
  }, []);

  const removeRemoteOutbox = useCallback(async (id: string) => {
    await removeRemoteOutboxEntry(id);
  }, []);

  const retryRemoteOutbox = useCallback(
    async (id: string) => {
      await updateRemoteOutboxEntry(id, {
        status: "queued",
        error: undefined,
      });
      void drainRemoteOutbox(queries);
    },
    [queries],
  );

  return {
    remoteAsleep,
    remoteScope,
    remoteOutbox,
    remoteOutboxError,
    enqueueWhileAsleep,
    editRemoteOutbox,
    removeRemoteOutbox,
    retryRemoteOutbox,
  };
}
