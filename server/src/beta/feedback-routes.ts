/**
 * The beta feedback form: a person writes, optionally attaches a screenshot, and sends it.
 *
 * WHAT IS STORED. The text, the in-app page, and an optional screenshot as bytes in this same
 * database — the choice the conversation attachments already make, so one dump restores the
 * deployment. The media type is sniffed from the bytes, never trusted from the browser. Only an
 * administrator can list the rows or fetch a screenshot; nothing is sent to a third party.
 *
 * THE LIMITS. 4,000 characters of text, 500 of page, 5 MB of screenshot, and five submissions per
 * person per hour. The frequency limit is checked before the insert; the same person sending a
 * sixth gets a 429 with the window in `Retry-After`.
 */

import { and, eq, gte, lt, or, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { sniffMimeType } from "../channels/attachment-mime";
import type { Database } from "../db/client";
import { feedback, users } from "../db/schema";

export const MAX_FEEDBACK_TEXT = 4_000;
export const MAX_FEEDBACK_PAGE = 500;
export const MAX_FEEDBACK_SCREENSHOT_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_RATE_LIMIT = 5;
export const FEEDBACK_RATE_WINDOW_MS = 60 * 60 * 1000;
const ACCEPTED_SCREENSHOT_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `createdAt|id`, so two rows at the same instant still page in a stable order. */
function cursorOf(
  value: string | undefined,
): { createdAt: string; id: string } | null | undefined {
  if (!value) return undefined;
  const parts = value.split("|");
  if (parts.length !== 2) return null;
  const [createdAt, id] = parts;
  if (
    !createdAt ||
    !id ||
    !UUID_SHAPE.test(id) ||
    Number.isNaN(Date.parse(createdAt))
  )
    return null;
  return { createdAt, id };
}

export type FeedbackSubmission = {
  id: string;
  createdAt: string;
};

export type FeedbackListRow = {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  text: string;
  page: string;
  hasScreenshot: boolean;
  createdAt: string;
};

type FeedbackWriter = Pick<Database, "insert">;

export type FeedbackStore = {
  submit(
    input: {
      userId: string;
      text: string;
      page: string;
      screenshot?: {
        bytes: Uint8Array;
        name: string;
        mimeType: string;
        sizeBytes: number;
      };
    },
    rate?: { since: Date; max: number },
  ): Promise<
    | { ok: true; submission: FeedbackSubmission }
    | { ok: false; retryAfterSeconds: number }
  >;
  list(input: {
    after?: { createdAt: string; id: string };
    limit: number;
  }): Promise<{ feedback: FeedbackListRow[]; nextCursor: string | null }>;
  screenshot(id: string): Promise<{
    bytes: Uint8Array;
    mimeType: string;
    name: string;
  } | null>;
};

export function createFeedbackStore(database: Database): FeedbackStore {
  return {
    async submit(input, rate) {
      const save = async (tx: FeedbackWriter) => {
        const [row] = await tx
          .insert(feedback)
          .values({
            userId: input.userId,
            text: input.text,
            page: input.page,
            ...(input.screenshot
              ? {
                  screenshot: Buffer.from(input.screenshot.bytes),
                  screenshotName: input.screenshot.name,
                  screenshotMimeType: input.screenshot.mimeType,
                  screenshotSizeBytes: input.screenshot.sizeBytes,
                }
              : {}),
          })
          .returning({ id: feedback.id, createdAt: feedback.createdAt });
        if (!row) throw new Error("Feedback could not be saved.");
        return {
          ok: true as const,
          submission: { id: row.id, createdAt: row.createdAt.toISOString() },
        };
      };

      if (!rate) return save(database);

      /*
       * ONE TRANSACTION, ONE ADVISORY LOCK PER PERSON. Counting and then inserting in two separate
       * statements let two concurrent submissions both read four and both become the fifth and
       * sixth. The lock serialises the pair; the count and the insert are now one decision.
       */
      return database.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${input.userId}))`,
        );
        const [window] = await tx
          .select({
            count: sql<number>`count(*)::int`,
            oldest: sql<Date | null>`min(${feedback.createdAt})`,
          })
          .from(feedback)
          .where(
            and(
              eq(feedback.userId, input.userId),
              gte(feedback.createdAt, rate.since),
            ),
          );
        if ((window?.count ?? 0) >= rate.max) {
          const oldest = window?.oldest
            ? new Date(window.oldest).getTime()
            : Date.now();
          return {
            ok: false as const,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((oldest + FEEDBACK_RATE_WINDOW_MS - Date.now()) / 1000),
            ),
          };
        }
        return save(tx);
      });
    },

    async list({ after, limit }) {
      const cursorDate = after ? new Date(after.createdAt) : undefined;
      const rows = await database
        .select({
          id: feedback.id,
          userId: feedback.userId,
          email: users.email,
          name: users.name,
          text: feedback.text,
          page: feedback.page,
          screenshotMimeType: feedback.screenshotMimeType,
          createdAt: feedback.createdAt,
        })
        .from(feedback)
        .innerJoin(users, eq(users.id, feedback.userId))
        .where(
          after && cursorDate
            ? or(
                lt(feedback.createdAt, cursorDate),
                and(
                  eq(feedback.createdAt, cursorDate),
                  sql`${feedback.id} < ${after.id}::uuid`,
                ),
              )
            : undefined,
        )
        .orderBy(sql`${feedback.createdAt} desc`, sql`${feedback.id} desc`)
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        feedback: page.map((row) => ({
          id: row.id,
          userId: row.userId,
          email: row.email,
          name: row.name,
          text: row.text,
          page: row.page,
          hasScreenshot: row.screenshotMimeType !== null,
          createdAt: row.createdAt.toISOString(),
        })),
        nextCursor:
          rows.length > limit && last
            ? `${last.createdAt.toISOString()}|${last.id}`
            : null,
      };
    },

    async screenshot(id) {
      if (!UUID_SHAPE.test(id)) return null;
      const [row] = await database
        .select({
          screenshot: feedback.screenshot,
          mimeType: feedback.screenshotMimeType,
          name: feedback.screenshotName,
        })
        .from(feedback)
        .where(eq(feedback.id, id))
        .limit(1);
      if (!row?.screenshot || !row.mimeType) return null;
      return {
        bytes: new Uint8Array(row.screenshot),
        mimeType: row.mimeType,
        name: row.name ?? "screenshot",
      };
    },
  };
}

export function createFeedbackRoutes(options: {
  store: FeedbackStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", options.requireUser);
  routes.use(
    "*",
    bodyLimit({
      maxSize: MAX_FEEDBACK_SCREENSHOT_BYTES + 1024 * 1024,
      onError: (context) =>
        context.json(
          {
            code: "feedback.screenshot_too_large",
            error: "A captura passa de 5 MB.",
          },
          413,
        ),
    }),
  );
  routes.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });

  routes.post("/", async (context) => {
    const type = context.req.header("content-type") ?? "";
    let text: unknown;
    let page: unknown;
    let file: File | null = null;
    if (type.toLowerCase().includes("multipart/form-data")) {
      const form = await context.req.formData().catch(() => null);
      if (!form)
        return context.json(
          {
            code: "feedback.invalid",
            error: "Não foi possível ler o formulário.",
          },
          400,
        );
      text = form.get("text");
      page = form.get("page");
      const candidate = form.get("screenshot");
      if (candidate instanceof File && candidate.size > 0) file = candidate;
    } else {
      const body = (await context.req.json().catch(() => null)) as {
        text?: unknown;
        page?: unknown;
      } | null;
      text = body?.text;
      page = body?.page;
    }

    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > MAX_FEEDBACK_TEXT
    )
      return context.json(
        {
          code: "feedback.invalid_text",
          error: `Escreva até ${MAX_FEEDBACK_TEXT} caracteres.`,
        },
        400,
      );
    if (
      typeof page !== "string" ||
      !page.trim() ||
      page.length > MAX_FEEDBACK_PAGE
    )
      return context.json(
        {
          code: "feedback.invalid_page",
          error: "A página atual é obrigatória.",
        },
        400,
      );

    let screenshot:
      | {
          bytes: Uint8Array;
          name: string;
          mimeType: string;
          sizeBytes: number;
        }
      | undefined;
    if (file) {
      if (file.size > MAX_FEEDBACK_SCREENSHOT_BYTES)
        return context.json(
          {
            code: "feedback.screenshot_too_large",
            error: "A captura passa de 5 MB.",
          },
          413,
        );
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mimeType = sniffMimeType(bytes, file.type);
      if (!ACCEPTED_SCREENSHOT_MIME.has(mimeType))
        return context.json(
          {
            code: "feedback.unsupported_screenshot",
            error: "Envie a captura como PNG, JPEG ou WebP.",
          },
          415,
        );
      screenshot = {
        bytes,
        name: (file.name || "screenshot").slice(0, 200),
        mimeType,
        sizeBytes: bytes.length,
      };
    }

    const userId = context.var.actor.id;
    const since = new Date(Date.now() - FEEDBACK_RATE_WINDOW_MS);
    const result = await options.store.submit(
      {
        userId,
        text: text.trim(),
        page: page.trim(),
        ...(screenshot ? { screenshot } : {}),
      },
      { since, max: FEEDBACK_RATE_LIMIT },
    );
    if (!result.ok)
      return context.json(
        {
          code: "feedback.rate_limited",
          error: "Você já enviou vários feedbacks. Tente daqui a pouco.",
          retryAfterSeconds: result.retryAfterSeconds,
        },
        429,
        { "Retry-After": String(result.retryAfterSeconds) },
      );
    return context.json({ feedback: result.submission }, 201);
  });

  routes.get("/", async (context) => {
    if (context.var.actor.role !== "admin")
      return context.json(
        {
          code: "feedback.forbidden",
          error: "Só administradores leem feedback.",
        },
        403,
      );
    const limitText = context.req.query("limit") ?? "50";
    const limit = Number(limitText);
    if (!/^\d+$/.test(limitText) || limit < 1 || limit > 100)
      return context.json(
        { code: "feedback.invalid", error: "limit deve ficar entre 1 e 100." },
        400,
      );
    const after = cursorOf(context.req.query("after"));
    if (after === null)
      return context.json(
        { code: "feedback.invalid", error: "after precisa ser um cursor." },
        400,
      );
    return context.json(await options.store.list({ after, limit }));
  });

  routes.get("/:id/screenshot", async (context) => {
    if (context.var.actor.role !== "admin")
      return context.json(
        {
          code: "feedback.forbidden",
          error: "Só administradores leem feedback.",
        },
        403,
      );
    const row = await options.store.screenshot(context.req.param("id") ?? "");
    if (!row)
      return context.json(
        { code: "feedback.not_found", error: "Captura não encontrada." },
        404,
      );
    /*
     * A FIXED NAME, NOT THE ONE THE PERSON UPLOADED. The upload's name is untrusted: a CR/LF in
     * it made `Headers` reject the whole response and turned a read into a 500. The extension is
     * the one the bytes proved, and the id is the row's own UUID, so no byte of the original name
     * reaches a header.
     */
    const id = context.req.param("id") ?? "";
    const extension =
      row.mimeType === "image/png"
        ? "png"
        : row.mimeType === "image/jpeg"
          ? "jpg"
          : "webp";
    return new Response(row.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": row.mimeType,
        "Content-Disposition": `inline; filename="feedback-${id}.${extension}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  });

  return routes;
}
