import { IconKey, IconLock } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { ToolLine } from "@/components/channels/tool-line";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { client } from "@/lib/client";
import { type ToolCallContext, useBotOfCall } from "./active-bot";
import { useFrontendTool } from "./approval-tools";
import { type OfferRule, useOfferedTo } from "./bot-offer";
import { offeredComputer } from "./computer-available";

/** How long the open chat waits for the person to answer. The server's request lasts as long. */
const WAIT_MS = 15 * 60_000;
const POLL_MS = 1_500;

/** Must match SECRET_TOOL_DESCRIPTION in server/src/secrets/tool.ts. */
const DESCRIPTION =
  "Ask the person for a secret your command needs — an API key, a token, a password — that you do not have. They type it into a private card in this conversation; it is saved in their vault and you are given a file path to read it from, never the value itself. Use it in a command like API_KEY=\"$(cat '<path>')\" and never print, log or copy it anywhere. A person-wide secret is delivered to every Bot of theirs; a Bot-only secret is delivered to this Bot, but while the task runs another Bot on the same computer can read the file. If the secret is already saved, you get the path straight away with no card. This turn pauses until they answer.";

/**
 * Offered to a Bot that holds a computer, because the path it hands back is read by a shell command —
 * a Bot with no computer has nothing to read it with.
 */
const OFFERED: Readonly<Record<string, OfferRule>> = {
  request_secret: offeredComputer,
};

type Outcome = {
  ok?: boolean;
  status?: "saved" | "skipped" | "expired" | "unavailable";
  name?: string;
  path?: string;
  note?: string;
};

/** What `/ask` answers: a saved secret with its path, an opened card, or a refusal. */
type AskAnswer =
  | { status: "saved"; name: string; path: string }
  | { status: "pending"; request: PendingRequest }
  | { status: "unavailable"; name: string };

type PendingRequest = {
  id: string;
  name: string;
  title: string;
  status: string;
  expiresAt: string;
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
 * The open chat's half of `request_secret`.
 *
 * THE VALUE NEVER PASSES THROUGH HERE. The card's field posts straight to
 * `/api/secret-requests/:id/provide`, which encrypts and stores it; neither the tool call's arguments
 * nor its result carry it. What the model reads is the outcome and, when the secret is saved, the path
 * its command should read — never the secret.
 *
 * The card finds its request ON THE SERVER, by the tool call that asked, for the reason
 * `sign-in-tool.tsx` documents: the SDK registers the renderer once and does not re-register it when
 * the handler's state changes, so an id kept in state never reached the card.
 */
export function SecretTool() {
  const botOf = useBotOfCall();
  const queryClient = useQueryClient();
  useOfferedTo(OFFERED);
  useFrontendTool({
    name: "request_secret",
    description: DESCRIPTION,
    parameters: z.object({
      name: z
        .string()
        .describe(
          "The environment variable your command reads, such as STRIPE_API_KEY: A-Z, 0-9 and _, 2 to 64 characters.",
        ),
      title: z.string().describe("What it is for, in the person's language."),
      scope: z
        .enum(["person", "agent"])
        .optional()
        .describe(
          "person saves it for every Bot of theirs; agent delivers it only to this Bot, but another Bot on the same computer can read the file while the task runs. Defaults to person.",
        ),
      replace: z
        .boolean()
        .optional()
        .describe("Ask for a new value even when one is already saved."),
    }),
    handler: async (
      input: { name: string; title: string; scope?: string; replace?: boolean },
      { signal, toolCall, agent }: ToolCallContext = {},
    ) => {
      /*
       * THE ANSWER COMES FROM THE SERVER, in one of two shapes: a saved secret answers at once with a
       * path, and a missing one opens a request that pauses this turn. The browser draws the card; it
       * never holds the decision, and it never sees the value.
       */
      /*
       * NO KEY HERE, deliberately: `/ask` answers a shape of its own (`{status, request}` or
       * `{status, path}`), not the `{request: …}` envelope the other routes use. Unwrapping with a
       * key looked for `body.secret`, found nothing, and the card closed as "unavailable" while the
       * request sat open on the server.
       */
      const opened = await withStatus<AskAnswer>("/api/secret-requests/ask", {
        method: "POST",
        body: {
          botId: botOf(agent),
          name: input.name,
          title: input.title,
          scope: input.scope ?? "person",
          replace: input.replace === true,
          ...(toolCall?.id ? { toolCallId: toolCall.id } : {}),
        },
        signal,
      }).catch(() => null);
      if (!opened)
        return {
          ok: false,
          status: "unavailable",
          name: input.name,
          note: "The request could not be opened. Say so plainly; do not ask the person to paste it in chat.",
        };
      if (opened.status === "saved")
        return {
          ok: true,
          status: "saved",
          name: opened.name,
          path: opened.path,
          note: "Read it in your command and never print or copy it.",
        };
      if (opened.status === "unavailable")
        return {
          ok: false,
          status: "unavailable",
          name: opened.name,
          note: "The secret could not be prepared. Say so plainly.",
        };

      // The card may have looked before the request existed.
      void queryClient.invalidateQueries({ queryKey: ["secret-requests"] });
      const id = opened.request.id;
      const deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        if (signal?.aborted)
          return { ok: false, status: "skipped", name: input.name };
        const state = await readRequest(id, signal);
        if (state?.status === "saved")
          return {
            ok: true,
            status: "saved",
            name: state.name ?? input.name,
            ...(state.path ? { path: state.path } : {}),
            note: "Read it in your command and never print or copy it.",
          };
        if (state?.status === "skipped")
          return {
            ok: false,
            status: "skipped",
            name: input.name,
            note: "The person chose not to provide it. Carry on without it, or say briefly what you cannot do. Do not ask for it in chat.",
          };
        if (state?.status === "expired")
          return {
            ok: false,
            status: "expired",
            name: input.name,
            note: "Nobody answered in time. Ask again if you still need it.",
          };
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      return {
        ok: false,
        status: "expired",
        name: input.name,
        note: "Nobody answered in time. Ask again if you still need it.",
      };
    },
    render: ({ args, result, status }) => (
      <SecretCard
        name={typeof args?.name === "string" ? args.name : ""}
        running={status !== "complete"}
        outcome={parse(result)}
      />
    ),
  });
  return null;
}

/**
 * A JSON call that answers the body as it is.
 *
 * `client` with a key unwraps one field; these two routes have no single field to unwrap, and asking
 * for one is what made a working answer read as a missing one.
 */
async function withStatus<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T | null> {
  try {
    const response = await fetch(path, {
      method: options.method,
      credentials: "include",
      headers:
        options.body === undefined
          ? undefined
          : { "content-type": "application/json" },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function readRequest(
  id: string,
  signal?: AbortSignal,
): Promise<(Outcome & { path?: string }) | null> {
  // The same rule as `/ask`: this route answers the request itself, with no envelope to unwrap.
  return withStatus<Outcome & { path?: string }>(
    `/api/secret-requests/${encodeURIComponent(id)}`,
    { signal },
  );
}

function SecretCard({
  name,
  running,
  outcome,
}: {
  name: string;
  running: boolean;
  outcome: Outcome;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  /*
   * While the call waits there is no result to carry the id, so the open request is looked up on the
   * server. The signal is the name being known at all, not the tool call id: the SDK does not always
   * hand the renderer one, and a card that waits on it never asks.
   */
  const lookup = running && Boolean(name);
  const { data: requests } = useQuery({
    queryKey: ["secret-requests", "pending"],
    queryFn: () =>
      /*
       * The key unwraps the envelope: `client` returns the `requests` array itself, not the body it
       * arrived in. Reading `.requests` off it was an undefined the query then refused to cache, and
       * the card sat on "opening" with no field.
       */
      client<PendingRequest[]>("/api/secret-requests", "requests", {
        fallback: "Couldn't load the request.",
      }),
    enabled: lookup,
    refetchInterval: lookup ? POLL_MS : false,
  });
  const open = requests?.find((request) => request.name === name);

  const answer = async () => {
    if (!open || !draft.trim()) return;
    setSending(true);
    try {
      await client(
        `/api/secret-requests/${encodeURIComponent(open.id)}/provide`,
        {
          method: "POST",
          body: { value: draft },
          fallback: "The secret could not be saved.",
        },
      );
      setDraft("");
    } finally {
      setSending(false);
    }
  };
  const skip = async () => {
    if (!open) return;
    setSending(true);
    try {
      await client(`/api/secret-requests/${encodeURIComponent(open.id)}/skip`, {
        method: "POST",
        fallback: "The request could not be closed.",
      });
    } finally {
      setSending(false);
    }
  };

  const label = running
    ? open
      ? t("Waiting for you to save a secret")
      : t("Opening the private card")
    : outcome.status === "saved"
      ? t("Saved to the vault")
      : outcome.status === "skipped"
        ? t("Not saved")
        : outcome.status === "expired"
          ? t("Expired without an answer")
          : t("Secret not available");

  return (
    <div className="flex flex-col gap-2">
      <ToolLine
        detail={name}
        failed={!running && outcome.status !== "saved"}
        label={label}
        running={running}
      >
        {!running && outcome.note ? (
          <p className="text-muted-foreground text-sm">{outcome.note}</p>
        ) : undefined}
      </ToolLine>
      {/* Outside the line, so the one thing the person must do is not behind a disclosure. */}
      {running && open ? (
        <div className="rounded-xl border border-border p-3">
          <p className="mb-2 flex items-center gap-1.5 text-sm">
            <IconKey aria-hidden="true" className="size-4" />
            {open.title}
          </p>
          <p className="mb-3 text-muted-foreground text-xs">
            {t(
              "Goes to your vault, not into this conversation. Your agent reads it from a file and never sees the value.",
            )}
          </p>
          {/*
           * THE FIELD TAKES THE WHOLE WIDTH ON A PHONE. Side by side with two buttons it was about
           * a hundred pixels wide, which clipped the placeholder mid-word; a key is long and pasted,
           * so the field is the thing that needs the room.
           */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              aria-label={t("Secret value for {{name}}", { name })}
              autoComplete="new-password"
              className="h-9 min-w-0 flex-1"
              disabled={sending}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={name}
              spellCheck={false}
              type="password"
              value={draft}
            />
            <div className="flex items-center gap-2">
              <Button
                disabled={!draft.trim() || sending}
                onClick={() => void answer()}
                size="sm"
              >
                <IconLock />
                {sending ? t("Saving…") : t("Save to the vault")}
              </Button>
              <Button
                disabled={sending}
                onClick={() => void skip()}
                size="sm"
                variant="ghost"
              >
                {t("Not now")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
