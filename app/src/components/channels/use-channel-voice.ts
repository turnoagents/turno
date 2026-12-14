import type { Message } from "@ag-ui/core";
import { useEffect, useMemo, useState } from "react";
import { VOICE_WAIT_MS } from "@/components/channels/channel-chat-helpers";
import { askChannelAgent, voiceContext } from "@/lib/voice/agent-bridge";
import {
  loadVoiceArchive,
  useVoiceArchive,
  voiceArchiveContext,
} from "@/lib/voice/archive";
import { useVoiceCall } from "@/lib/voice/use-voice-call";

/** Whether `VOICE_WAIT_MS` has passed since `waiting` became true. Reset whenever it is false. */
function useWaitedOut(waiting: boolean, key: string): boolean {
  const [waitedOut, setWaitedOut] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaitedOut(key), VOICE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, key]);
  return waiting && waitedOut === key;
}

export function useChannelVoice({
  channelId,
  active,
  restoring,
  seeded,
  agentRef,
  turnsRef,
  stopEpochRef,
  sayRef,
}: {
  channelId: string;
  active: boolean;
  restoring: boolean;
  seeded: boolean;
  agentRef: { current: { messages: readonly Message[]; isRunning: boolean } };
  turnsRef: { current: number };
  stopEpochRef: { current: number };
  sayRef: { current: (text: string) => Promise<string> };
}) {
  const voiceArchive = useVoiceArchive(channelId);
  const [voiceContextNotice, setVoiceContextNotice] = useState<string | null>(
    null,
  );

  const voiceWaitedOut = useWaitedOut(
    !restoring && !seeded && voiceArchive.pending,
    channelId,
  );

  const call = useVoiceCall({
    channelId,
    disabled: !active,
    context: async () =>
      [
        voiceArchiveContext(await loadVoiceArchive(channelId)).slice(-6000),
        voiceContext(agentRef.current.messages).slice(-6000),
      ]
        .filter(Boolean)
        .join("\n\n"),
    anchorMessageId: () => agentRef.current.messages.at(-1)?.id ?? null,
    askAgent: async (request, signal) => {
      const started = stopEpochRef.current;
      const answer = await askChannelAgent(request, signal, {
        busy: () => turnsRef.current > 0 || agentRef.current.isRunning,
        send: (text) => sayRef.current(text),
      });
      if (started !== stopEpochRef.current)
        throw new Error("The user stopped this task before it completed.");
      return answer;
    },
  });

  const voiceCallProp = useMemo(
    () =>
      call.available
        ? {
            active: call.active,
            supported: call.supported,
            onStart: call.open,
          }
        : undefined,
    [call.available, call.active, call.supported, call.open],
  );

  return {
    voiceArchive,
    voiceContextNotice,
    setVoiceContextNotice,
    voiceWaitedOut,
    call,
    voiceCallProp,
  };
}
