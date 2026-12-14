import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * The person's own secrets — the ones a Bot asked for in a card, or that they saved themselves.
 *
 * Never a value: the list is names, scope and dates, and the only thing it can do with a secret is
 * replace or remove it. `agentId` is set for a secret narrowed to one Bot, null when it serves every
 * Bot of this person.
 */
export type VaultSecret = {
  id: string;
  name: string;
  title: string;
  scope: "person" | "agent";
  agentId: string | null;
  updatedAt: string;
  lastUsedAt: string | null;
};

export const secretKeys = {
  all: ["secrets"] as const,
  list: () => [...secretKeys.all, "list"] as const,
};

export const secretsQueryOptions = () =>
  queryOptions({
    queryKey: secretKeys.list(),
    queryFn: async (): Promise<VaultSecret[]> => {
      return client<VaultSecret[]>("/api/secrets", "secrets", {
        fallback: "Couldn't load your saved secrets.",
      });
    },
  });

/** Replace one value. The answer is the secret without it; the list reloads from the server. */
export async function replaceSecret(id: string, value: string): Promise<void> {
  await client(`/api/secrets/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: { value },
    fallback: "Couldn't save the new value.",
  });
}

/** Remove: the server revokes the row, so the name stops answering and the history keeps it. */
export async function removeSecret(id: string): Promise<void> {
  await client(`/api/secrets/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "Couldn't remove that secret.",
  });
}
