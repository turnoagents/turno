import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import {
  inBackground,
  patchRoutineEnabledInCache,
  putRoutineInCache,
} from "@/lib/in-background";
import { type RoutineRecord, routineKeys } from "./queries";

/**
 * Writes against a person's own standing instructions.
 *
 * Create is here, through the same store call a Bot's `create_routine` makes. The page also edits
 * the words and where a routine publishes; the schedule has its own write and the Bot stays fixed.
 * See `server/src/routines/routes.ts` for the full reasoning.
 */

const FALLBACK = "That routine could not be changed.";

function invalidateRoutines(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: routineKeys.all });
}

function isRoutineRecord(value: unknown): value is RoutineRecord {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    "id" in (value as RoutineRecord) &&
    "schedule" in (value as RoutineRecord) &&
    "instruction" in (value as RoutineRecord)
  );
}

/** What `POST /api/routines` accepts. The owner is whoever is signed in, never a field. */
export type RoutineInput = {
  agentId: string;
  instruction: string;
  title?: string;
  /** Five cron fields, built by `cronFrom` in `form.ts`. */
  cron: string;
  timezone: string;
  /** "Every N weeks", 1 to 52, with `anchorAt`: both or neither. */
  everyNWeeks?: number;
  /** The first day of the cycle, as an ISO instant (`anchorFrom` in `form.ts`). */
  anchorAt?: string;
  /** A conversation the person and the Bot share, `NEW_CONVERSATION`, or absent for the main one. */
  channelId?: string;
};

/**
 * New routine.
 *
 * With `NEW_CONVERSATION`, the sentinel goes to the server as it is: the server starts the
 * conversation as the person and the Bot, names it after the routine, and writes the routine and
 * that room in the same request (#633). Doing it here meant the server could not tell a room made
 * for the routine from one the person already used, so deleting the routine left the empty room
 * behind; and a refused form had to undo a create the server never saw.
 */
export function createRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      input: RoutineInput,
    ): Promise<RoutineRecord | { id: string }> =>
      client<RoutineRecord | { id: string }>("/api/routines", "routine", {
        method: "POST",
        body: input,
        fallback: "Couldn't set up that routine. Try again.",
      }),
    onSuccess: (routine) => {
      if (isRoutineRecord(routine)) {
        putRoutineInCache(queryClient, routine.id, routine);
      }
      inBackground(
        invalidateRoutines(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/** What `PUT /api/routines/:id` accepts. The owner is whoever is signed in, never a field. */
export type RoutineEdit = {
  instruction?: string;
  /** Null or an empty string clears the name; the instruction then names the routine. */
  title?: string | null;
  /** An existing conversation the person and the Bot share, or `NEW_CONVERSATION`. */
  channelId?: string;
};

/**
 * Edit the words and where it publishes.
 *
 * ONE REQUEST, like the create: the server checks the owner, the instruction and the conversation
 * together. A blank title is sent as `null`, which is how the store clears it. The schedule is not
 * part of this write; it has `PUT /:id/schedule`.
 */
export function updateRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      id,
      ...patch
    }: { id: string } & RoutineEdit): Promise<
      RoutineRecord | { routine: { id: string } }
    > =>
      client<RoutineRecord | { routine: { id: string } }>(
        `/api/routines/${encodeURIComponent(id)}`,
        "routine",
        {
          method: "PUT",
          body: patch,
          fallback: "That routine could not be saved.",
        },
      ),
    onSuccess: (routine, variables) => {
      if (isRoutineRecord(routine)) {
        putRoutineInCache(queryClient, variables.id, routine);
      }
      inBackground(
        invalidateRoutines(queryClient),
        ...(variables.channelId !== undefined
          ? [queryClient.invalidateQueries({ queryKey: channelKeys.all })]
          : []),
      );
    },
  });
}

/** Switch one routine on or off. Immediate; there is no save. */
export function setRoutineEnabled(id: string, enabled: boolean) {
  return client(`/api/routines/${encodeURIComponent(id)}/enabled`, {
    method: "PUT",
    body: { enabled },
    fallback: FALLBACK,
  });
}

export function setRoutineEnabledMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { id: string; enabled: boolean }) =>
      setRoutineEnabled(variables.id, variables.enabled),
    // The server says whether it is on now; the row shows that at once, and the rest is read again.
    onSuccess: (answer, { id, enabled }) => {
      const answeredEnabled =
        answer &&
        typeof answer === "object" &&
        "enabled" in answer &&
        typeof (answer as { enabled?: unknown }).enabled === "boolean"
          ? (answer as { enabled: boolean }).enabled
          : enabled;
      patchRoutineEnabledInCache(queryClient, id, answeredEnabled);
      inBackground(invalidateRoutines(queryClient));
    },
  });
}

/** Every routine delete, so what reads a routine can tell it is being deleted from this browser. */
export const deleteRoutineMutationKey = [...routineKeys.all, "delete"] as const;

/**
 * Delete a routine. Its runs stop existing with it, so they are removed rather than read again: a
 * read would ask for a routine that is gone and answer 404, which the screen still showing it used
 * to do once on its way back to the list. Every other routine read is refreshed.
 */
export function deleteRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: deleteRoutineMutationKey,
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: FALLBACK,
      }),
    onSuccess: async (_result, id) => {
      // A read of its runs already on its way is dropped too, not left to land in the cache.
      await queryClient.cancelQueries({ queryKey: routineKeys.runs(id) });
      queryClient.removeQueries({ queryKey: routineKeys.runs(id) });
      // Off the list a delete leads back to, at once.
      putRoutineInCache(queryClient, id, null);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: routineKeys.all,
          predicate: (query) => query.queryKey[1] !== id,
        }),
      );
    },
  });
}

/**
 * Run now — the Test button. This DOES REAL WORK: the Bot carries out the instruction in the
 * routine's channel exactly as a scheduled firing would. Refused for a paused routine.
 */
export function runRoutineNowMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}/run`, {
        method: "POST",
        fallback: "That routine could not be started.",
      }),
    onSuccess: () => {
      inBackground(invalidateRoutines(queryClient));
    },
  });
}

/**
 * Change when a routine runs, from the control on its open row. One field: the server recomputes
 * the next firing and refuses a schedule under its floor with its own sentence, which the row shows.
 */
export function setRoutineScheduleMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      id: string;
      cron: string;
    }): Promise<RoutineRecord | undefined> => {
      const response = await client(
        `/api/routines/${encodeURIComponent(variables.id)}/schedule`,
        {
          method: "PUT",
          body: { cron: variables.cron },
          fallback: "That schedule could not be saved.",
        },
      );
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { routine?: RoutineRecord } | null;
      return body?.routine;
    },
    onSuccess: (routine, { id }) => {
      if (isRoutineRecord(routine)) {
        putRoutineInCache(queryClient, id, routine);
      }
      inBackground(invalidateRoutines(queryClient));
    },
  });
}
