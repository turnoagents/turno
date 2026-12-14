import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { clearTranscriptCache } from "@/lib/copilot/transcript-cache";
import {
  desktopConnectionQueryOptions,
  invokeDesktop,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { clearRemoteOfflineData } from "@/lib/remote/offline-cache";
import { authKeys } from "./queries";

const SIGN_OUT_UNFINISHED = "Signing out did not finish. Try again.";

async function signOut() {
  /*
   * THE BROWSER KEEPS THE LAST LINES OF EACH CONVERSATION, so signing out must take them with it
   * (#610 r2). Done before the session ends, so the next person on this browser cannot open a
   * conversation to the previous person's transcript.
   */
  await clearTranscriptCache();
  await clearRemoteOfflineData();
  await client("/api/auth/sign-out", {
    method: "POST",
    // What a refused sign-out means whoever answers it (Better Auth puts its sentence where `client` does not read).
    fallback: SIGN_OUT_UNFINISHED,
  });
}

/**
 * Whether this page is inside a Turno Desktop connected to a Turno that runs somewhere else. There
 * the desktop app holds the sign-in and the page holds none, so the desktop app is what signs out,
 * and it shows its own setup afterwards.
 */
export async function connectedThroughDesktop(
  queryClient: QueryClient,
): Promise<boolean> {
  if (desktopShell() === null) return false;
  const connection = await queryClient.ensureQueryData(
    desktopConnectionQueryOptions(),
  );
  return connection.mode === "connected";
}

/** Ask the desktop app to sign out of the Turno it is connected to. */
export async function signOutThroughDesktop() {
  try {
    await clearTranscriptCache();
    await clearRemoteOfflineData();
    await invokeDesktop("sign_out");
  } catch {
    throw new Error(SIGN_OUT_UNFINISHED);
  }
}

/** How a sign-out ended: `leaving` when the desktop app is taking the window back to its setup. */
export type SignedOut = { leaving: boolean };

/** Every way out of OpenBot signs out through here, the app's own menu included. */
export function signOutMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<SignedOut> => {
      if (await connectedThroughDesktop(queryClient)) {
        await signOutThroughDesktop();
        return { leaving: true };
      }
      await signOut();
      return { leaving: false };
    },
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: authKeys.all });
    },
  });
}

/** Saves the person's display name, then refreshes who they are. */
export function updateProfileNameMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (name: string) =>
      client("/api/me/profile", "profile", {
        method: "PATCH",
        body: { name },
        fallback: "Your name could not be saved",
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: authKeys.currentUser(),
        refetchType: "all",
      }),
  });
}
