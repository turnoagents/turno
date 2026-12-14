import { Hono, type MiddlewareHandler } from "hono";
import type { BotAccessCheck } from "../agents/profile-policy";
import {
  type AuditEventType,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { AppVariables } from "../auth/guards";
import { SECRET_NAME, SECRET_VALUE_MAX_BYTES, type SecretStore } from "./store";

/**
 * The person's secrets: the card's answer, the list, and the change/remove pair.
 *
 * THE VALUE ARRIVES AND DOES NOT COME BACK. Every route here answers with names, scope and state;
 * the plaintext enters at `POST /:id/provide`, is encrypted in the same request, and the only caller
 * that ever sees it again is the one that materialises it for a command (see the design note).
 *
 * WHO ANSWERS. Only the person whose request it is. The owner comes from the session, never the
 * body, so another person's request id is indistinguishable from a missing one: both answer 404. An
 * administrator does not answer on somebody's behalf — the same rule the private sign-in form
 * follows, and the reason the OpenMausBot reference carries a stricter check for shared instances.
 *
 * THE ERROR HANDLER NEVER RELAYS AN UNEXPECTED MESSAGE. A body on these routes holds a secret, and an
 * error this module did not write (a driver's, say) can quote the statement it was running.
 */
export function createSecretRoutes(
  store: SecretStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  canUseBot: BotAccessCheck,
  /** Writes the value on the Bot's computer and answers the path there (computerMaterializer). */
  materialize: (input: {
    ownerUserId: string;
    botId: string;
    secretId: string;
    name: string;
    value: string;
    expiresAt: number;
  }) => Promise<{ path: string }>,
  onResolved?: (requestId: string) => Promise<unknown> | undefined,
  /** The trail: who asked, what was saved and what was used. Never the value, never the path. */
  auditStore?: AuditStore,
  /** A value was saved or revoked: the redactor must not keep trusting its old value list. */
  onChanged?: (ownerUserId: string) => void,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  /*
   * The events are written HERE rather than in the tool, because the card is answered by whichever
   * surface the person is on and the tool may not be the one that opened it. What the trail records is
   * the fact, at the point it happens.
   */
  const record = async (
    eventType: AuditEventType,
    targetId: string | null,
    payload: Record<string, unknown>,
  ) => {
    if (!auditStore) return;
    await recordAuditEvent(auditStore, {
      eventType,
      targetType: "secret",
      ...(targetId ? { targetId } : {}),
      payload,
    }).catch(() => undefined);
  };
  routes.onError((error, context) => {
    console.error(
      JSON.stringify({ type: "secret-route-error", name: error.name }),
    );
    return context.json({ error: "The secret could not be saved." }, 500);
  });

  /** JSON only, so a form on another local page cannot post into these routes. */
  const jsonBody = async (request: Request) => {
    const type = (request.headers.get("content-type") ?? "")
      .split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (type !== "application/json") return null;
    const body = (await request.json().catch(() => null)) as unknown;
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  };

  const view = (row: {
    id: string;
    name: string;
    title: string;
    scope: "person" | "agent";
    status: string;
    createdAt: Date;
    expiresAt: Date;
  }) => ({
    id: row.id,
    name: row.name,
    title: row.title,
    scope: row.scope,
    status: row.status,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  });

  /*
   * The open card for a conversation. `threadId` is required: a request belongs to a conversation,
   * and the cartão is drawn there; a caller without one gets the list of nothing.
   */
  routes.get("/", async (context) => {
    /*
     * Without a `threadId`, every pending request of this owner: the card looks its request up by the
     * tool call that asked, and a companion screen (a second device, a reloaded tab) may not know the
     * conversation. Scoping is the owner's, which is the boundary that matters; a thread narrows it
     * further when the caller names one.
     */
    const threadId = context.req.query("threadId");
    return context.json({
      requests: (
        await store.pendingFor(context.var.actor.id, threadId ?? null)
      ).map(view),
    });
  });

  /*
   * A Bot a person may act on. Every route that names a Bot asks: a card opened by a conversation this
   * person cannot reach is not theirs to answer, and an id they may not use answers as a missing one.
   */
  const botAllowed = async (actor: AppVariables["actor"], botId: string) =>
    canUseBot(actor, botId);

  /**
   * What the chat asks for: a saved secret answers with its path, a missing one opens the card.
   *
   * THE WHOLE DECISION LIVES HERE, and the browser only draws the result. A Bot with the secret
   * already saved gets `{status:"saved", path}` and no card at all; one without it gets a request id
   * and the turn pauses. The value, when the person answers, never travels through this route.
   */
  routes.post("/ask", async (context) => {
    const body = await jsonBody(context.req.raw);
    if (!body) return context.json({ error: "invalid_request" }, 400);
    const botId = typeof body.botId === "string" ? body.botId : "";
    const name = typeof body.name === "string" ? body.name : "";
    const title =
      typeof body.title === "string" ? body.title.slice(0, 120) : "";
    const scope = body.scope === "agent" ? "agent" : "person";
    const replace = body.replace === true;
    if (!botId || !SECRET_NAME.test(name) || !title)
      return context.json({ error: "invalid_request" }, 400);
    if (!(await botAllowed(context.var.actor, botId)))
      return context.json({ error: "not_found" }, 404);

    // The reuse path: no card, and the caller gets the path its command reads.
    if (
      !replace &&
      (await store.exists({
        ownerUserId: context.var.actor.id,
        agentId: botId,
        name,
      }))
    ) {
      const usable = await store.materialize({
        ownerUserId: context.var.actor.id,
        agentId: botId,
        name,
      });
      if (!usable) return context.json({ status: "unavailable", name });
      try {
        const { path } = await materialize({
          ownerUserId: context.var.actor.id,
          botId,
          secretId: usable.id,
          name: usable.name,
          value: usable.value,
          expiresAt: Date.now() + 60 * 60_000,
        });
        await record("secret.used", usable.id, {
          name,
          scope: usable.scope,
          botId,
        });
        return context.json({ status: "saved", name, path });
      } catch {
        return context.json({ status: "unavailable", name });
      }
    }

    const request = await store.openRequest({
      ownerUserId: context.var.actor.id,
      botId,
      threadId: typeof body.threadId === "string" ? body.threadId : null,
      name,
      title,
      scope,
      toolCallId: typeof body.toolCallId === "string" ? body.toolCallId : null,
      continuation: null,
    });
    await record("secret.requested", null, {
      requestId: request.id,
      name,
      scope,
      botId,
    });
    return context.json({
      status: "pending",
      request: view(request as never),
    });
  });

  /**
   * Where one request stands, for the card that is polling it.
   *
   * While it is open, that answer is the request. Once it is `saved`, it also carries the path the
   * file was written to — never the value — so the chat can hand the model what its command reads
   * without a resumed turn.
   */
  routes.get("/:id", async (context) => {
    const request = await store.getRequest(
      context.var.actor.id,
      context.req.param("id"),
    );
    if (!request) return context.json({ error: "not_found" }, 404);
    context.header("Cache-Control", "no-store");
    return context.json({
      ...view(request),
      ...(request.status === "saved"
        ? { path: (await store.pathFor(request.id)) ?? undefined }
        : {}),
    });
  });

  /** The answer: the only route a plaintext enters, and the only one that writes a value. */
  routes.post("/:id/provide", async (context) => {
    const body = await jsonBody(context.req.raw);
    if (!body) return context.json({ error: "invalid_request" }, 400);
    const value = typeof body.value === "string" ? body.value : "";
    if (
      !value ||
      Buffer.byteLength(value, "utf8") > SECRET_VALUE_MAX_BYTES ||
      value.includes("\u0000")
    )
      return context.json({ error: "invalid_secret" }, 400);

    const request = await store.getRequest(
      context.var.actor.id,
      context.req.param("id"),
    );
    if (request?.status !== "pending")
      return context.json({ error: "not_found" }, 404);
    if (!(await botAllowed(context.var.actor, request.botId)))
      return context.json({ error: "not_found" }, 404);
    if (request.expiresAt.getTime() < Date.now()) {
      await store.resolve(request.id, "expired", null);
      await onResolved?.(request.id);
      return context.json({ error: "expired" }, 410);
    }

    const saved = await store.save({
      ownerUserId: request.ownerUserId,
      // The request names the scope: "only this Bot" stores the agent; "everyone" stores null.
      agentId: request.scope === "agent" ? request.botId : null,
      name: request.name,
      title: request.title,
      value,
    });
    onChanged?.(request.ownerUserId);
    await store.resolve(request.id, "saved", saved.id);
    /*
     * THE FILE IS WRITTEN HERE, from the answer itself, and not only when a turn resumes. The card is
     * answered by whichever surface the person is on, and that surface may have opened the request
     * (with no continuation to resume); the value is saved either way, and the run that asked for it
     * gets the path when it polls. Doing it here is what makes the two paths — resumed turn, and
     * polling chat — reach the same file.
     */
    let path: string | undefined;
    try {
      const usable = await store.materialize({
        ownerUserId: request.ownerUserId,
        agentId: request.botId,
        name: request.name,
      });
      if (usable)
        ({ path } = await materialize({
          ownerUserId: request.ownerUserId,
          botId: request.botId,
          secretId: usable.id,
          name: usable.name,
          value: usable.value,
          expiresAt: Date.now() + 60 * 60_000,
        }));
      if (path) await store.setPath(request.id, path);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "secret-materialize-failed",
          requestId: request.id,
          name: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
    /*
     * The turn is resumed AFTER the answer is stored, and a failure here is reported rather than
     * swallowed: the secret is saved either way, and a resumption that did not happen is the one thing
     * the person would otherwise never learn.
     */
    try {
      await onResolved?.(request.id);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "secret-resume-failed",
          requestId: request.id,
          name: error instanceof Error ? error.name : "unknown",
          message: error instanceof Error ? error.message.slice(0, 300) : "",
        }),
      );
    }
    await record("secret.saved", saved.id, {
      requestId: request.id,
      name: request.name,
      scope: request.scope,
      botId: request.botId,
    });
    context.header("Cache-Control", "no-store");
    // The card learns where the file is, so the polling chat can answer with it without a resume.
    return context.json({
      request: { ...view(request), status: "saved" },
      path,
    });
  });

  /** "Not now": the turn resumes and carries on without it. */
  routes.post("/:id/skip", async (context) => {
    const request = await store.getRequest(
      context.var.actor.id,
      context.req.param("id"),
    );
    if (request?.status !== "pending")
      return context.json({ error: "not_found" }, 404);
    if (!(await botAllowed(context.var.actor, request.botId)))
      return context.json({ error: "not_found" }, 404);
    await store.resolve(request.id, "skipped", null);
    await onResolved?.(request.id);
    return context.json({ request: { ...view(request), status: "skipped" } });
  });

  /*
   * THE VAULT'S OWN ROUTES LIVE ON THEIR OWN ROUTER, because they are mounted at a different prefix:
   * the cards at `/api/secret-requests`, the saved secrets at `/api/secrets`. One Hono instance cannot
   * be mounted twice — the second mount would register every path again under the wrong prefix.
   */
  const list = new Hono<{ Variables: AppVariables }>();
  list.use("*", requireUser);

  /** The list in Settings: name, title, scope and dates. Never a value, never a path. */
  list.get("/", async (context) => {
    context.header("Cache-Control", "no-store");
    return context.json({ secrets: await store.list(context.var.actor.id) });
  });

  /** Replace the value of one saved secret, from the list's "Trocar". */
  list.put("/:id", async (context) => {
    const body = await jsonBody(context.req.raw);
    if (!body) return context.json({ error: "invalid_request" }, 400);
    const value = typeof body.value === "string" ? body.value : "";
    if (
      !value ||
      Buffer.byteLength(value, "utf8") > SECRET_VALUE_MAX_BYTES ||
      value.includes("\u0000")
    )
      return context.json({ error: "invalid_secret" }, 400);
    const listed = await store.list(context.var.actor.id);
    const target = listed.find((item) => item.id === context.req.param("id"));
    // The lookup is the owner's own list, so somebody else's id is a 404 rather than a 403.
    if (!target) return context.json({ error: "not_found" }, 404);
    const saved = await store.save({
      ownerUserId: context.var.actor.id,
      agentId: target.agentId,
      name: target.name,
      title: target.title,
      value,
    });
    onChanged?.(context.var.actor.id);
    return context.json({ secret: saved });
  });

  /** Remove: the row is revoked, so the name stops answering and history keeps what happened. */
  list.delete("/:id", async (context) => {
    const id = context.req.param("id");
    const removed = await store.revoke(context.var.actor.id, id);
    if (removed) {
      onChanged?.(context.var.actor.id);
      await record("secret.revoked", id, {});
    }
    return removed
      ? context.json({ deleted: true })
      : context.json({ error: "not_found" }, 404);
  });

  return { requests: routes, vault: list };
}

/** Whether a name is one the vault accepts. Shared with the tool, so the two cannot disagree. */
export const validSecretName = (name: string) => SECRET_NAME.test(name);
