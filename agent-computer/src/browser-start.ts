/**
 * How long a browser may take to start, and what the model is told when it does not.
 *
 * A cold Chromium on a busy machine can take longer than Playwright's 30-second default. The
 * timeout is ours so a deployment can raise it without changing code, and the sentence is in
 * Portuguese so the person reads the same language the interface uses instead of Playwright's
 * English stack trace.
 */
export const DEFAULT_BROWSER_START_TIMEOUT_MS = 60_000;

export function browserStartFailure(error: unknown, timeoutMs: number): Error {
  if (error instanceof Error && error.name === "TimeoutError") {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    return new Error(
      `O navegador não abriu em ${seconds} segundos nesta máquina. Tente de novo em instantes.`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}
