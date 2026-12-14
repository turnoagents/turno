import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type LearningEvent,
  learningEventsKey,
  learningEventsQueryOptions,
} from "./events";

/**
 * The learning feed, driven by the turn rather than by a clock.
 *
 * It is read when the conversation mounts, polled only while a run has the turn, and read once
 * more when that run ends — the read that catches the events the Bot's profile released a beat
 * after its reply. An idle conversation, or a tab in the background, sends nothing.
 */
export function useLearningEvents(threadId: string, working: boolean) {
  const [hidden, setHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );
  const queryClient = useQueryClient();
  const previous =
    queryClient.getQueryData<LearningEvent[]>(learningEventsKey(threadId)) ??
    [];
  const learning = useQuery({
    ...learningEventsQueryOptions(threadId, previous),
    refetchInterval: working && !hidden ? 3_000 : false,
    refetchOnWindowFocus: true,
  });
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) void learning.refetch();
    wasWorking.current = working;
  }, [working, learning.refetch]);
  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  // Coming back to a running conversation asks once at once; the interval takes it from there.
  useEffect(() => {
    if (!hidden && working) void learning.refetch();
  }, [hidden, working, learning.refetch]);
  return learning;
}
