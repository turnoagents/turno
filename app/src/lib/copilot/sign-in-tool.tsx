import { IconLock } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { ToolLine } from "@/components/channels/tool-line";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cancelSignInMutationOptions,
  readSignIn,
  requestSignIn,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  passwordKeys,
  pendingSignInRequestsQueryOptions,
} from "@/lib/passwords/queries";
import { type ToolCallContext, useBotOfCall } from "./active-bot";
import { useFrontendTool } from "./approval-tools";
import { type OfferRule, useOfferedTo } from "./bot-offer";
import { offeredBrowser } from "./computer-available";

/** How long the open chat waits for the person to answer. The server's request lasts as long. */
const WAIT_MS = 15 * 60_000;
const POLL_MS = 1_500;

/** Must match SIGN_IN_TOOL_DESCRIPTION in server/src/computer/headless-tools.ts. */
const DESCRIPTION =
  "Ask the person you work for to sign you in to a website. They get a private sign-in form outside this conversation (or take over the browser), and their login is typed straight into your browser by the computer. You never see the username, password or code, and must never ask for them any other way. Open the site's sign-in page first, then call this with the site's address. This turn pauses until they answer; you are then told only whether it worked.";

type Outcome = {
  ok?: boolean;
  signedIn?: boolean;
  site?: string;
  requestId?: string;
  result?: string;
  reason?: string;
  /** The person declined: not a failure. */
  declined?: boolean;
  /** The request ran out of time before anybody answered: nobody declined it. */
  expired?: boolean;
};

function parse(result: string | undefined): Outcome {
  if (!result) return {};
  try {
    const value = JSON.parse(result) as unknown;
    return value && typeof value === "object" ? (value as Outcome) : {};
  } catch {
    return {};
  }
}

/**
 * The open chat's half of `computer_request_sign_in`.
 *
 * The handler opens the request and waits on it; the render draws a card whose button opens the
 * private form in a dialog. The form posts to the server, never into this tool call, so neither the
 * arguments nor the result the model reads ever carry a credential. An unattended turn uses the
 * headless tool of the same name, and its owner gets the form as a link on their delivery channels.
 *
 * THE CARD FINDS ITS REQUEST ON THE SERVER, by the tool call that asked, never from state the
 * handler sets here. The SDK keeps the renderer from this component's first render and does not
 * re-register it when it changes (see approval-tools.tsx), so the request id the handler used to put
 * in state never reached the card, and it waited with no way to open the form.
 */
/** A sign-in is typed into the Bot's browser, so it is offered with the browser; see `bot-offer.ts`. */
const OFFERED: Readonly<Record<string, OfferRule>> = {
  computer_request_sign_in: offeredBrowser,
};

export function SignInTool() {
  const botOf = useBotOfCall();
  // Stable for the provider's life, so the SDK's once-registered handler may keep it.
  const queryClient = useQueryClient();
  useOfferedTo(OFFERED);
  useFrontendTool({
    name: "computer_request_sign_in",
    description: DESCRIPTION,
    parameters: z.object({
      site: z
        .string()
        .describe("The website's address, e.g. https://example.com"),
      reason: z
        .string()
        .optional()
        .describe("Why you need to be signed in, in a few words"),
    }),
    handler: async (
      input: { site: string; reason?: string },
      { signal, toolCall, agent }: ToolCallContext = {},
    ) => {
      const asked = await requestSignIn(
        {
          // Into the browser of the Bot that asked, which need not be the one on screen.
          botId: botOf(agent),
          site: input.site,
          ...(input.reason ? { reason: input.reason } : {}),
          ...(toolCall?.id ? { toolCallId: toolCall.id } : {}),
        },
        signal,
      );
      if (!asked.ok) return { ok: false, reason: asked.reason };
      const id = asked.request.id;
      // Draw the button now: a background tab does not poll, and the card may have looked before
      // the request existed.
      void queryClient.invalidateQueries({ queryKey: passwordKeys.pending() });
      const deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        if (signal?.aborted)
          return {
            ok: false,
            requestId: id,
            result: "The request was stopped.",
          };
        const state = await readSignIn(id, signal);
        if (state && FINAL_SIGN_IN.includes(state.status)) {
          const refused = state.status === "cancelled";
          const expired = state.status === "expired";
          return {
            ok: state.status === "signed_in",
            signedIn: state.status === "signed_in",
            // The person's own decision is not a failure, and a request nobody answered is not
            // one either: each says in a neutral tone what happened.
            ...(refused ? { declined: true } : {}),
            ...(expired ? { expired: true } : {}),
            site: state.origin,
            requestId: id,
            result:
              state.outcome ??
              (state.status === "signed_in"
                ? `Signed in to ${state.origin}.`
                : refused
                  ? `The person did not sign in to ${state.origin}.`
                  : expired
                    ? `The sign-in request for ${state.origin} expired.`
                    : `The sign-in to ${state.origin} did not complete.`),
            note: "You were not told the credentials and must never ask for them another way.",
          };
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      return {
        ok: false,
        requestId: id,
        result: "Nobody signed in. Do not ask for the login another way.",
      };
    },
    render: ({ args, result, status, toolCallId }) => (
      <SignInCard
        site={typeof args?.site === "string" ? args.site : ""}
        toolCallId={toolCallId}
        running={status !== "complete"}
        outcome={parse(result)}
      />
    ),
  });
  return null;
}

function SignInCard({
  site,
  toolCallId,
  running,
  outcome,
}: {
  site: string;
  toolCallId?: string;
  running: boolean;
  outcome: Outcome;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  const [open, setOpen] = useState(false);
  // While the call waits there is no result to carry the id, so the open request that this call
  // asked for is looked up instead, polled until the handler has opened it.
  const lookup = running && !outcome.requestId && Boolean(toolCallId);
  const { data: requests } = useQuery({
    ...pendingSignInRequestsQueryOptions(),
    enabled: lookup,
    /*
     * ASK AGAIN WHEN THE CARD APPEARS (#552). The pending list may have been read before this call
     * asked — another card, the sign-in screen or a reload of the conversation — and the app keeps a
     * read fresh for 30 s. The card then mounted to an empty answer that was never asked for again,
     * and the request, already on the server, stayed invisible until the cache went stale or the
     * page was reloaded. This query is the one read that must never be served from that freshness.
     */
    staleTime: 0,
    refetchOnMount: "always",
    // A tab in the background must still find the request: coming back to it has to show the button.
    refetchIntervalInBackground: true,
    refetchInterval: (query) =>
      query.state.data?.some((request) => request.toolCallId === toolCallId)
        ? false
        : POLL_MS,
  });
  const requestId =
    outcome.requestId ??
    (lookup
      ? requests?.find((request) => request.toolCallId === toolCallId)?.id
      : undefined);
  return (
    <div className="flex flex-col gap-2">
      <ToolLine
        label={
          running
            ? t("Waiting for you to sign in")
            : outcome.signedIn
              ? t("Signed in")
              : outcome.declined
                ? t("You declined the sign-in")
                : outcome.expired
                  ? t("The request expired")
                  : t("Sign-in did not complete")
        }
        detail={site}
        running={running}
        failed={
          !running && !outcome.signedIn && !outcome.declined && !outcome.expired
        }
      >
        {!running && !outcome.declined && (outcome.result ?? outcome.reason) ? (
          <p className="text-muted-foreground text-sm">
            {outcome.result ?? outcome.reason}
          </p>
        ) : undefined}
      </ToolLine>
      {/* Outside the line, so the one thing the person must do is not behind a disclosure. */}
      {running && requestId ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={cancel.isPending}
            onClick={() => setOpen(true)}
          >
            <IconLock />
            {t("Open private sign-in")}
          </Button>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(requestId)}
          >
            {t("Decline")}
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("Sign in to {{site}}", { site })}</DialogTitle>
                <DialogDescription>
                  {t(
                    "Goes to your agent's browser, not into this conversation.",
                  )}
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="mt-4 overflow-y-auto">
                <SignInForm inDialog requestId={requestId} />
              </DialogBody>
            </DialogContent>
          </Dialog>
        </div>
      ) : null}
    </div>
  );
}
