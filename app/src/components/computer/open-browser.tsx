import { IconWorld } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import i18n from "@/i18n";
import { botBrowserTabsMutationOptions } from "@/lib/bot-browser/mutations";
import { addressFrom } from "@/lib/browser/address";
import { useComputerControl } from "@/lib/computers/use-control";
import { queryClient } from "@/query-client";

/** The wheel can take a moment to change hands when the agent was mid-action; the tab is asked for a few times. */
const ATTEMPTS = 4;
const WAIT_MS = 700;

/**
 * "Open browser", for the person, when the agent's browser is closed.
 *
 * The panel only LOOKS at a browser (#277): its polling never launches one. Opening is the person's own act, and it
 * is made as the bar makes every tab: the person holds the wheel, and the computer launches the browser for the new
 * tab. So the wheel is taken first (the agent waits), and a tab is asked for, in the address typed or blank. The
 * server refuses a tab to anyone who does not hold the wheel, which is why this is not one request.
 */
export function OpenBrowser({ computerId }: { computerId: string }) {
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const control = useComputerControl(computerId);
  const tabs = useMutation(
    botBrowserTabsMutationOptions(queryClient, computerId),
  );

  async function open(event: FormEvent) {
    event.preventDefault();
    if (opening) return;
    setOpening(true);
    setProblem(null);
    const url = addressFrom(typed);
    try {
      if (control.control?.holder !== "human" && control.change) {
        const taken = await control.change("take");
        if (!taken)
          throw new Error(i18n.t("Couldn't take control. Try again."));
      }
      let last: unknown;
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        try {
          await tabs.mutateAsync(
            url ? { action: "new", url } : { action: "new" },
          );
          last = undefined;
          break;
        } catch (error) {
          last = error;
          await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
        }
      }
      if (last) throw last;
      await control.refresh?.();
    } catch (error) {
      setProblem(
        error instanceof Error && error.message
          ? error.message
          : i18n.t("Couldn't open the browser. Try again."),
      );
    } finally {
      setOpening(false);
    }
  }

  return (
    <form className="flex w-full flex-col gap-2 text-sm" onSubmit={open}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 basis-48 items-center gap-2 rounded-lg border bg-background px-3 py-2 text-foreground focus-within:ring-2 focus-within:ring-ring">
          <IconWorld
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <input
            aria-label={i18n.t("Address")}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            onChange={(event) => setTyped(event.target.value)}
            placeholder={i18n.t("Address or search")}
            type="text"
            value={typed}
          />
        </label>
        <button
          className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          disabled={opening}
          type="submit"
        >
          {opening ? i18n.t("Opening…") : i18n.t("Open browser")}
        </button>
      </div>
      <span className="text-muted-foreground text-xs">
        {i18n.t(
          "You take control while it is open. Hand it back when you're done.",
        )}
      </span>
      {problem ? (
        <span className="text-destructive text-xs" role="alert">
          {problem}
        </span>
      ) : null}
    </form>
  );
}
