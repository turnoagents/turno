import { toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { ClientError } from "@/lib/client";

/**
 * A refused move or save, said in a toast that stays until it is closed. A 409 whose reason is
 * "running" (the server's `agent_working`) is the server saying an agent is working on it: that gets its own sentence.
 */
export function reportMoveError(error: unknown): void {
  const reason =
    error instanceof ClientError &&
    error.status === 409 &&
    error.body &&
    typeof error.body === "object"
      ? "error" in error.body && error.body.error === "agent_working"
        ? "running"
        : "reason" in error.body
          ? error.body.reason
          : undefined
      : undefined;
  toast.add({
    title:
      reason === "running"
        ? i18n.t("The agent is working on this task.")
        : // The server's reason is an English key; a browser error (a body it could not read, a
          // dropped connection) is not ours to show, in English, to the person (CEO 14/12).
          error instanceof ClientError && error.message
          ? i18n.t(error.message)
          : i18n.t("Couldn't finish that."),
    type: "error",
  });
}
