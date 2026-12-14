import type { QueryClient } from "@tanstack/react-query";
import { currentUserQueryOptions } from "./queries";

/**
 * What OpenBot said when asked again who is signed in: somebody, nobody, or no answer (the network,
 * a 5xx, a page that is not OpenBot's), which is never read as signed out (`signed-out.ts`).
 *
 * Ported from CopilotKit/OpenBot, #2816 (MIT).
 */
export type SessionAnswer = "signed-in" | "signed-out" | "unknown";

/*
 * A SIGNED-OUT TAB MUST STOP ASKING. A browser hides the status of a WebSocket upgrade it was
 * refused, and only says the socket closed. A tab signed out elsewhere went on reconnecting and
 * reading a computer's wheel for hours and never told the person. So a socket refused before it
 * opens asks here, once, who is signed in; nobody means wait for a sign-in, and the app's gate runs
 * again (`SignedOutWatch`).
 */
const listeners = new Set<() => void>();
let asking: Promise<SessionAnswer> | undefined;

/**
 * Ask OpenBot again whether anybody is signed in, past the cached answer. One question at a time,
 * however many sockets and reads ask together. Nobody signed in is told to `onSignedOutFound`.
 */
export function askWhoIsSignedIn(
  queryClient: QueryClient,
): Promise<SessionAnswer> {
  if (asking) return asking;
  const question = queryClient
    .fetchQuery({ ...currentUserQueryOptions(), staleTime: 0 })
    .then(
      (user): SessionAnswer => (user ? "signed-in" : "signed-out"),
      (): SessionAnswer => "unknown",
    )
    .then((answer) => {
      if (answer === "signed-out")
        for (const listener of [...listeners]) listener();
      return answer;
    })
    .finally(() => {
      if (asking === question) asking = undefined;
    });
  asking = question;
  return question;
}

/** Hear that OpenBot answered nobody is signed in. Returns how to stop hearing. */
export function onSignedOutFound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the cached answer to who is signed in is somebody: a sign-in again, after nobody. */
export function signedInNow(queryClient: QueryClient): boolean {
  return Boolean(queryClient.getQueryData(currentUserQueryOptions().queryKey));
}
