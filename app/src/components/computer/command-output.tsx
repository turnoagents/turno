import i18n from "@/i18n";
/**
 * What a command printed.
 *
 * Shown behind the chevron on the transcript line and in the pane beside the screen, so the two say
 * the same thing in the same shape. Monospace and pre-wrapped, because shell output is laid out in
 * columns and reflowing it makes `ls -l` unreadable.
 *
 * A command that printed nothing says so. Blank space under an expanded line reads as a component
 * that failed to render, and "it printed nothing" is a real and common answer.
 */
export function CommandOutput({
  output,
  exitCode,
  truncated,
  timedOut,
  outOfMemory,
  stoppedBySignal,
}: {
  output: string;
  /** Absent for a file read or a listing, which have no exit status. */
  exitCode?: number;
  /** The far side cut the output short. Said out loud rather than left to be inferred. */
  truncated?: boolean;
  /** The command ran too long and was stopped, so what is here is not the whole story. */
  timedOut?: boolean;
  /** The computer's memory limit killed it before its deadline. */
  outOfMemory?: boolean;
  /** It ended on a signal; 9 is any SIGKILL, not necessarily the memory limit's. */
  stoppedBySignal?: number;
}) {
  const failed = typeof exitCode === "number" && exitCode !== 0;

  return (
    <div className="space-y-1.5">
      {truncated ? (
        <p className="text-muted-foreground text-xs">
          {i18n.t("The output was too long. This is the end of it.")}
        </p>
      ) : null}
      {output ? (
        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
          {output}
        </pre>
      ) : (
        <p className="text-muted-foreground text-xs italic">
          {i18n.t("It printed nothing.")}
        </p>
      )}
      {outOfMemory ? (
        <p className="text-destructive text-xs">
          {i18n.t("The command was stopped because it ran out of memory.")}
        </p>
      ) : timedOut ? (
        <p className="text-destructive text-xs">
          {i18n.t("It ran too long and was stopped.")}
        </p>
      ) : stoppedBySignal !== undefined ? (
        <p className="text-destructive text-xs">
          {i18n.t("Stopped by force (signal {{signal}})", {
            signal: stoppedBySignal,
          })}
        </p>
      ) : null}
      {failed ? (
        <p className="text-amber-600 text-xs dark:text-amber-500">
          {i18n.t("Exit code {{code}}.", { code: exitCode })}
        </p>
      ) : null}
    </div>
  );
}
