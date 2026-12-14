import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import { ClientError, client } from "@/lib/client";
import { agentApiPath, agentKeys } from "./queries";

/** The server's limit for a Bot's picture, and the picker's: one number, so they cannot disagree. */
export const AVATAR_MAX_BYTES = 256 * 1024;
/** Pictures are drawn square; the picker crops and scales to this many pixels a side. */
export const AVATAR_SIZE = 256;

const fallback = () => i18n.t("Couldn't save the picture.");

/**
 * Sends the cropped picture as the request body, the way the server reads it: raw bytes with their
 * type (`image/webp`, `image/jpeg` or `image/png`), no multipart. `client` only speaks JSON, so this
 * is the one write that does its own fetch.
 */
async function putAvatar(agentId: string, blob: Blob): Promise<void> {
  const response = await fetch(`${agentApiPath(agentId)}/avatar`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": blob.type || "image/png" },
    body: blob,
  });
  if (!response.ok) {
    const message = await response
      .json()
      .then((body: { error?: string }) => body.error)
      .catch(() => undefined);
    throw new ClientError(response.status, message ?? fallback());
  }
}

export function uploadAvatarMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { agentId: string; image: Blob }) =>
      putAvatar(variables.agentId, variables.image),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all }),
  });
}

/** Back to the generated face. */
export function removeAvatarMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (agentId: string) =>
      client(`${agentApiPath(agentId)}/avatar`, {
        method: "DELETE",
        fallback: fallback(),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all }),
  });
}
