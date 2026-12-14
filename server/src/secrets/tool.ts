import {
  type HeadlessTool,
  HeadlessToolSuspension,
} from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { currentApprovalContext } from "../approvals/types";
import {
  type AuditEventType,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { SecretScope, SecretStore } from "./store";
import { SECRET_NAME, SECRET_VALUE_MAX_BYTES } from "./store";

/**
 * The Bot's `request_secret`: ask for a key, get a path to it — never the value.
 *
 * THE TWO WAYS THIS ENDS, and the reason there are two:
 *
 *  - the name is already saved for this person (or for this Bot), and the request is satisfied at
 *    once, with no card at all. That is what makes a secret saved today usable tomorrow: the file
 *    from yesterday's run is gone, the secret is not, and the Bot asks for it by name again;
 *  - the name is not saved, and the turn pauses on a card until the person answers.
 *
 * WHAT THE MODEL GETS is `{status, name, path}` — the path being inside the container that runs its
 * commands, never a value and never a hint at one. The value is handed from this process to that
 * computer straight through the gateway, so it touches no message, no event and no log.
 *
 * `replace: true` is the agent saying "the one I have is no good any more": it always asks, and the
 * card says it is replacing what exists.
 */
export const SECRET_TOOL_DESCRIPTION =
  "Ask the person for a secret your command needs — an API key, a token, a password — that you do not have. They type it into a private card in this conversation; it is saved in their vault and you are given a file path to read it from, never the value itself. Use it in a command like API_KEY=\"$(cat '<path>')\" and never print, log or copy it anywhere. Keep it out of command-line arguments, which are visible to other processes: read the file into an environment variable, pipe it on stdin, or use a tool's file option such as `sshpass -f <path>`; do not run `set -x` around it. A person-wide secret is delivered to every Bot of theirs; a Bot-only secret is delivered to this Bot, but while the task runs another Bot on the same computer can read the file. If the secret is already saved, you get the path straight away with no card. This turn pauses until they answer.";

export function createSecretTool(options: {
  store: SecretStore;
  /** Writes the value on the computer that runs the command, and answers its path there. */
  /** Writes the value on this Bot's computer, and answers the path its command reads. */
  materialize: (input: {
    secretId: string;
    name: string;
    value: string;
    expiresAt: number;
  }) => Promise<{ path: string }>;
  /** Removes a file this turn materialised, when the turn is over. Best effort. */
  forget: (secretId: string) => Promise<unknown>;
  ownerUserId: string;
  botId: string;
  threadId: string | null;
  auditStore?: AuditStore;
}): HeadlessTool {
  const {
    store,
    materialize,
    forget,
    ownerUserId,
    botId,
    threadId,
    auditStore,
  } = options;
  /*
   * The ids this turn wrote. A saved secret reused through `request_secret` has no card and no
   * continuation to clean it later, so the turn itself is the owner of the file.
   */
  const materialized = new Set<string>();

  const audit = async (
    eventType: AuditEventType,
    payload: Record<string, unknown>,
  ) => {
    if (!auditStore) return;
    await recordAuditEvent(auditStore, {
      actorUserId: ownerUserId,
      eventType,
      targetType: "secret",
      ...(typeof payload.secretId === "string"
        ? { targetId: payload.secretId }
        : {}),
      // Never the value, and never the path: a path names a file while it exists.
      payload,
    });
  };

  return {
    definition: {
      name: "request_secret",
      description: SECRET_TOOL_DESCRIPTION,
      parameters: z.toJSONSchema(
        z.strictObject({
          name: z
            .string()
            .regex(SECRET_NAME)
            .describe(
              "The environment variable your command reads, such as STRIPE_API_KEY: A-Z, 0-9 and _, 2 to 64 characters.",
            ),
          title: z
            .string()
            .min(1)
            .max(120)
            .describe(
              "What it is for, in the person's language, such as Stripe API key for the report.",
            ),
          scope: z
            .enum(["person", "agent"])
            .default("person")
            .describe(
              "person saves it for all your person's Bots, which is the usual choice; agent delivers it only to this Bot, but another Bot on the same computer can read the file while the task runs.",
            ),
          replace: z
            .boolean()
            .optional()
            .describe(
              "Ask for a new value even when one is already saved, replacing it.",
            ),
        }),
      ),
    },
    /**
     * The turn is over: remove every file this tool wrote for it.
     *
     * Best effort, because the value is already saved and the sweep is the backstop; a failed removal
     * must not turn a finished turn into an error. The set is cleared first so a second cleanup (the
     * middleware's teardown races the turn's own exit) does not try again.
     */
    async cleanup() {
      const ids = [...materialized];
      materialized.clear();
      await Promise.allSettled(ids.map((id) => forget(id)));
    },
    async execute(input: {
      name: string;
      title: string;
      scope: SecretScope;
      replace?: boolean;
    }) {
      const name = input.name;
      /*
       * The rule is checked here as well as in the schema, and not for symmetry: the schema is what
       * the MODEL is offered, while this handler also runs for a call replayed from a stored
       * conversation or made by an internal caller. A name that is not a variable name would otherwise
       * reach the vault — and the database's own check would turn it into a 500 instead of a sentence.
       */
      if (!SECRET_NAME.test(name))
        return {
          ok: false,
          status: "unavailable",
          name,
          note: "That is not a name a command can read. It needs letters, digits and _, starting with a letter.",
        };

      /*
       * THE REUSE PATH. A saved secret answers without a card: the value is written for the run and
       * the path comes back at once. This is the whole answer to "how does the Bot use tomorrow a
       * secret saved today" — the file is per run, the secret is not.
       */
      if (!input.replace) {
        const usable = await store.materialize({
          ownerUserId,
          agentId: botId,
          name,
        });
        if (usable) {
          const expiresAt = Date.now() + 60 * 60 * 1000;
          const { path } = await materialize({
            secretId: usable.id,
            name: usable.name,
            value: usable.value,
            expiresAt,
          });
          materialized.add(usable.id);
          await audit("secret.used", {
            secretId: usable.id,
            name,
            scope: usable.scope,
            botId,
          });
          return {
            ok: true,
            status: "saved",
            name,
            path,
            note: "Read it in your command and never print or copy it.",
          };
        }
      }

      /*
       * THE CARD. The value the person types never comes through here: the card posts to
       * `/api/secret-requests/:id/provide`, which encrypts and stores it. This turn pauses, and the
       * resumption carries `{status, name, path}` — built when the answer arrives, by the caller that
       * has the person's value in hand.
       */
      if (!threadId)
        return {
          ok: false,
          status: "unavailable",
          name,
          reason:
            "There is no conversation to show the request in. Ask the person to save it in Settings.",
        };

      const continuation = currentApprovalContext();
      const request = await store.openRequest({
        ownerUserId,
        botId,
        threadId,
        name,
        title: input.title,
        scope: input.scope,
        toolCallId: continuation?.toolCallId ?? null,
        continuation: continuation
          ? (continuation as unknown as Record<string, unknown>)
          : null,
      });
      await audit("secret.requested", {
        requestId: request.id,
        name,
        scope: input.scope,
        botId,
      });

      throw new HeadlessToolSuspension(
        `Waiting for the person to save ${name} in a private card.`,
        {
          kind: "secret_request",
          botId,
          requestId: request.id,
          secretName: name,
        },
      );
    },
  };
}

/** The answer the resumption carries, built from the request and the path, never from the value. */
export function secretToolResult(input: {
  status: "saved" | "skipped" | "expired" | "unavailable";
  name: string;
  path?: string;
}): Record<string, unknown> {
  if (input.status === "saved" && input.path)
    return {
      ok: true,
      status: "saved",
      name: input.name,
      path: input.path,
      note: "Read it in your command and never print or copy it.",
    };
  if (input.status === "skipped")
    return {
      ok: false,
      status: "skipped",
      name: input.name,
      note: "The person chose not to provide it. Carry on without it, or say briefly what you cannot do. Do not ask for it in chat.",
    };
  if (input.status === "expired")
    return {
      ok: false,
      status: "expired",
      name: input.name,
      note: "Nobody answered in time. Ask again if you still need it.",
    };
  return {
    ok: false,
    status: "unavailable",
    name: input.name,
    note: "The secret could not be prepared. Say so plainly; do not ask the person to paste it in chat.",
  };
}

/** Kept for the caller that needs the gateway's own limit: a value larger than this is refused. */
export const SECRET_BYTES_LIMIT = SECRET_VALUE_MAX_BYTES;
