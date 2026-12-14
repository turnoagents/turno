import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { onSignedOutFound } from "@/lib/auth/session-check";

/**
 * Found out, while the app is open, that nobody is signed in any more: the signed-in gate runs
 * again (`_authed`), and does what it does on a load. Draws nothing.
 *
 * Ported from CopilotKit/OpenBot, #2816 (MIT).
 */
export function SignedOutWatch() {
  const router = useRouter();
  useEffect(
    () =>
      onSignedOutFound(() => {
        void router.invalidate();
      }),
    [router],
  );
  return null;
}
