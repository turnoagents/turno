import type { RoutineStatus } from "./api";
import type { Ui } from "./ui";

/** Run history in the words the routine page uses: Running, Succeeded, Failed. */
export const RUN_LABELS: Record<RoutineStatus, string> = {
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting for you",
};
/** The run's colour, from the theme, so a failed run is readable in the dark too. */
export const runColors = (ui: Ui): Record<RoutineStatus, string> => ({
  running: ui.colors.link,
  succeeded: ui.colors.success,
  failed: ui.colors.error,
  skipped: ui.colors.muted,
  waiting: ui.colors.warning,
});
export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString() : "Not yet";
/** "Add routine" opens the Bot's conversation with this sentence started for the person to finish. */
export const ADD_ROUTINE_DRAFT = "Set up a routine to ";
