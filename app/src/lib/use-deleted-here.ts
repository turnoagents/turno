import { type MutationKey, useMutationState } from "@tanstack/react-query";

/*
 * From CopilotKit/OpenBot (MIT), `useDeletedHere` in routine-detail-missing.tsx (bb374f5c, #1531),
 * moved to its own file: our Routines screens do not have that page frame.
 */

/**
 * Whether the item a page shows was deleted from this browser: a delete of it, under
 * `mutationKey`, that is on its way or done.
 *
 * The page reads its item from a list, and the delete's own refetch of that list takes the page
 * down while the delete is still waiting on its other reads. So the page that asked is gone before
 * the delete ends, and a callback it gave `mutate` never runs. A reader asks this to stop reading
 * what the delete is about to remove.
 */
export function useDeletedHere<TVariables>(
  mutationKey: MutationKey,
  isThis: (variables: TVariables) => boolean,
): boolean {
  return (
    useMutationState({
      filters: {
        mutationKey,
        predicate: (mutation) =>
          (mutation.state.status === "pending" ||
            mutation.state.status === "success") &&
          mutation.state.variables !== undefined &&
          isThis(mutation.state.variables as TVariables),
      },
      select: (mutation) => mutation.mutationId,
    }).length > 0
  );
}
