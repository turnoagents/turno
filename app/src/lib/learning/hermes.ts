import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * What a Bot's Hermes learned, as the server answers it (server/src/learning/hermes-routes.ts).
 * Suggestions wait for the person; memories are shown and can be edited or deleted.
 */

/** A skill the Bot suggests. `body` is untrusted text: show it as text, never as HTML or run it. */
export type HermesSkillSuggestion = {
  /** `name` or `category/name`: the key the approval routes use. */
  key: string;
  /** Hash of the files the person was shown; approval must match it. */
  hash: string;
  body: string;
};

/** Which file a memory came from. USER.md is what it knows about the person, MEMORY.md about the work. */
export type HermesMemoryFile = "MEMORY.md" | "USER.md";

export type HermesMemory = {
  /** `<file>#<index>`, recomputed on every read: only good for the read it came from. */
  id: string;
  file: HermesMemoryFile;
  text: string;
};

export const hermesKeys = {
  all: ["learning", "hermes"] as const,
  suggestions: (agentId: string) =>
    ["learning", "hermes", "suggestions", agentId] as const,
  memories: (agentId: string) =>
    ["learning", "hermes", "memories", agentId] as const,
};

const base = (agentId: string) =>
  `/api/learning/hermes/${encodeURIComponent(agentId)}`;

export function hermesSuggestionsQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: hermesKeys.suggestions(agentId),
    retry: false,
    // With a key, `client` returns that field of the body: the list itself.
    queryFn: (): Promise<HermesSkillSuggestion[]> =>
      client<HermesSkillSuggestion[]>(
        `${base(agentId)}/skills/suggestions`,
        "suggestions",
        { fallback: "Couldn't load what it learned." },
      ),
  });
}

export function hermesMemoriesQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: hermesKeys.memories(agentId),
    retry: false,
    queryFn: (): Promise<HermesMemory[]> =>
      client<HermesMemory[]>(`${base(agentId)}/memories`, "memories", {
        fallback: "Couldn't load what it remembers.",
      }),
  });
}

/** Approve the skill as it was shown; the server refuses if it changed since (`hash`). */
export function approveHermesSkill(
  agentId: string,
  input: { key: string; hash: string },
) {
  return client(`${base(agentId)}/skills/approve`, "learning", {
    method: "POST",
    body: input,
    fallback: "Couldn't approve this skill.",
  });
}

export function rejectHermesSkill(agentId: string, key: string) {
  return client(`${base(agentId)}/skills/reject`, "learning", {
    method: "POST",
    body: { key },
    fallback: "Couldn't reject this skill.",
  });
}

export function editHermesMemory(agentId: string, id: string, text: string) {
  return client(`${base(agentId)}/memories/edit`, "learning", {
    method: "POST",
    body: { id, text },
    fallback: "Couldn't save this memory.",
  });
}

export function deleteHermesMemory(agentId: string, id: string) {
  return client(`${base(agentId)}/memories/delete`, "learning", {
    method: "POST",
    body: { id },
    fallback: "Couldn't delete this memory.",
  });
}
