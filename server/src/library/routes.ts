import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { parsePageLimit } from "../paging";
import {
  createFolder,
  deleteFolder,
  LibraryFolderError,
  listFolders,
  moveFile,
  updateFolder,
} from "./folders";
import {
  conversationsForKeys,
  foldersForHashes,
  getLibraryFile,
  itemsFromRows,
  type LibraryCursor,
  type LibraryFilters,
  listLibrary,
} from "./query";

/**
 * The Library API (#325).
 *
 * One list over the sent attachments the person can already see, deduped by content. It never reads
 * `attachments.bytes`, never changes a conversation and never lends a file across membership: the
 * download and preview links it returns go through the existing attachment routes, which repeat the
 * same check.
 */

type RouteContext = Context<{ Variables: AppVariables }>;

class LibraryError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 404 | 409 | 503,
    message: string,
  ) {
    super(message);
    this.name = "LibraryError";
  }
}

const TYPES = new Set([
  "pdf",
  "image",
  "document",
  "spreadsheet",
  "presentation",
  "audio",
  "video",
  "markdown",
  "code",
  "html",
  "none",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

function fail(c: RouteContext, error: LibraryError) {
  return c.json(
    { error: { code: error.code, message: error.message } },
    error.status,
  );
}

async function readJson(c: RouteContext): Promise<Record<string, unknown>> {
  try {
    const value = (await c.req.json()) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new LibraryError(
        "library.invalid_body",
        400,
        "A JSON object is required.",
      );
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof LibraryError) throw error;
    throw new LibraryError(
      "library.invalid_body",
      400,
      "A JSON object is required.",
    );
  }
}

function textQuery(
  c: RouteContext,
  name: string,
  max: number,
): string | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (value.length === 0) return undefined;
  if (value.length > max) {
    throw new LibraryError(
      "library.invalid_filter",
      400,
      `The ${name} filter is too long.`,
    );
  }
  return value;
}

function uuidQuery(
  c: RouteContext,
  name: string,
  allowRoot = false,
): string | undefined {
  const value = textQuery(c, name, 80);
  if (value === undefined) return undefined;
  if (allowRoot && value === "root") return value;
  if (!UUID.test(value)) {
    throw new LibraryError(
      "library.invalid_filter",
      400,
      `The ${name} filter is not an id.`,
    );
  }
  return value;
}

function dateQuery(c: RouteContext, name: string): Date | undefined {
  const value = textQuery(c, name, 40);
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new LibraryError(
      "library.invalid_filter",
      400,
      `The ${name} filter is not a date.`,
    );
  }
  return date;
}

function parseType(c: RouteContext): string | undefined {
  const value = textQuery(c, "type", 40);
  if (value === undefined) return undefined;
  if (!TYPES.has(value)) {
    throw new LibraryError(
      "library.invalid_filter",
      400,
      "That file type is not known.",
    );
  }
  return value;
}

function parseSender(c: RouteContext): "person" | "agent" | undefined {
  const value = textQuery(c, "sender", 16);
  if (value === undefined || value === "any") return undefined;
  if (value !== "person" && value !== "agent") {
    throw new LibraryError(
      "library.invalid_filter",
      400,
      "sender must be person or agent.",
    );
  }
  return value;
}

function parseCursor(c: RouteContext): LibraryCursor | undefined {
  const raw = c.req.query("cursor");
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as { v?: unknown; at?: unknown; key?: unknown };
    if (
      parsed.v !== 1 ||
      typeof parsed.at !== "string" ||
      Number.isNaN(Date.parse(parsed.at)) ||
      typeof parsed.key !== "string" ||
      !/^(sha256:[0-9a-f]{64}|legacy:[0-9a-f-]{36})$/i.test(parsed.key)
    ) {
      throw new Error("bad cursor");
    }
    return { at: parsed.at, key: parsed.key };
  } catch {
    throw new LibraryError(
      "library.invalid_cursor",
      400,
      "That page cursor is not valid.",
    );
  }
}

function encodeCursor(row: {
  last_seen_at: string | Date;
  library_key: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      at: new Date(row.last_seen_at).toISOString(),
      key: row.library_key,
    }),
    "utf8",
  ).toString("base64url");
}

function parseFileId(id: string): { hash: string } | { legacy: string } | null {
  if (id.startsWith("sha256:") && SHA256.test(id.slice(7)))
    return { hash: id.slice(7).toLowerCase() };
  if (id.startsWith("legacy:") && UUID.test(id.slice(7)))
    return { legacy: id.slice(7) };
  return null;
}

export function createLibraryRoutes(deps: {
  database: Database;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", deps.requireUser);

  const route =
    (handler: (c: RouteContext) => Promise<Response>) =>
    async (c: RouteContext) => {
      try {
        return await handler(c);
      } catch (error) {
        if (error instanceof LibraryError) return fail(c, error);
        if (error instanceof LibraryFolderError) {
          return c.json(
            { error: { code: error.code, message: error.message } },
            error.status,
          );
        }
        // The log names the type only; a file name or a conversation title is somebody's data.
        console.error(
          JSON.stringify({
            type: "library-route-failed",
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        return c.json(
          {
            error: {
              code: "library.internal",
              message: "That did not work.",
            },
          },
          503,
        );
      }
    };

  app.get(
    "/",
    route(async (c) => {
      const parsed = parsePageLimit(c.req.query("limit") ?? null, 200);
      if (!parsed.ok)
        throw new LibraryError("library.invalid_filter", 400, parsed.error);
      const limit = parsed.limit ?? 50;
      const from = dateQuery(c, "from");
      const to = dateQuery(c, "to");
      if (from && to && from.getTime() > to.getTime()) {
        throw new LibraryError(
          "library.invalid_filter",
          400,
          "The period starts after it ends.",
        );
      }
      const filters: LibraryFilters = {
        q: textQuery(c, "q", 255),
        agentId: textQuery(c, "agentId", 200),
        conversationId: textQuery(c, "conversationId", 200),
        projectId: textQuery(c, "projectId", 200),
        type: parseType(c),
        from,
        to,
        folderId: uuidQuery(c, "folderId", true),
        sender: parseSender(c),
      };
      const cursor = parseCursor(c);
      const page = await listLibrary(
        deps.database,
        c.var.actor.id,
        filters,
        cursor,
        limit,
      );
      const keys = page.rows.map((row) => row.library_key);
      const hashes = [
        ...new Set(
          page.rows.flatMap((row) => (row.sha256 ? [row.sha256] : [])),
        ),
      ];
      const conversations = await conversationsForKeys(
        deps.database,
        c.var.actor.id,
        filters,
        keys,
      );
      const folders = await foldersForHashes(
        deps.database,
        c.var.actor.id,
        hashes,
      );
      const files = itemsFromRows(page.rows, conversations, folders);
      const last = page.rows.at(-1);
      return c.json({
        files,
        nextCursor: page.hasMore && last ? encodeCursor(last) : null,
      });
    }),
  );

  app.get(
    "/files/:id",
    route(async (c) => {
      const id = c.req.param("id") ?? "";
      if (!parseFileId(id))
        throw new LibraryError(
          "library.file_not_found",
          404,
          "That file does not exist.",
        );
      const detail = await getLibraryFile(deps.database, c.var.actor.id, id);
      if (!detail)
        throw new LibraryError(
          "library.file_not_found",
          404,
          "That file does not exist.",
        );
      return c.json(detail);
    }),
  );

  app.get(
    "/folders",
    route(async (c) =>
      c.json({ folders: await listFolders(deps.database, c.var.actor.id) }),
    ),
  );

  app.post(
    "/folders",
    route(async (c) => {
      const body = await readJson(c);
      const folder = await createFolder(deps.database, c.var.actor.id, {
        name: body.name,
        parentId: body.parentId,
      });
      return c.json({ folder }, 201);
    }),
  );

  app.patch(
    "/folders/:id",
    route(async (c) => {
      const id = c.req.param("id") ?? "";
      if (!UUID.test(id))
        throw new LibraryError(
          "library.folder_not_found",
          404,
          "That folder does not exist.",
        );
      const body = await readJson(c);
      const folder = await updateFolder(deps.database, c.var.actor.id, id, {
        name: body.name,
        parentId: body.parentId,
      });
      return c.json({ folder });
    }),
  );

  app.delete(
    "/folders/:id",
    route(async (c) => {
      const id = c.req.param("id") ?? "";
      if (!UUID.test(id))
        throw new LibraryError(
          "library.folder_not_found",
          404,
          "That folder does not exist.",
        );
      await deleteFolder(deps.database, c.var.actor.id, id);
      return c.body(null, 204);
    }),
  );

  app.put(
    "/files/:id/folder",
    route(async (c) => {
      const body = await readJson(c);
      const folderId = body.folderId;
      if (folderId !== null && typeof folderId !== "string") {
        throw new LibraryError(
          "library.invalid_body",
          400,
          "folderId must be a folder id or null.",
        );
      }
      if (typeof folderId === "string" && !UUID.test(folderId)) {
        throw new LibraryError(
          "library.invalid_body",
          400,
          "folderId must be a folder id or null.",
        );
      }
      const id = c.req.param("id") ?? "";
      const parsed = parseFileId(id);
      if (!parsed)
        throw new LibraryError(
          "library.file_not_found",
          404,
          "That file does not exist.",
        );
      if ("legacy" in parsed) {
        throw new LibraryError(
          "library.file_not_ready",
          409,
          "This file is still waiting for its content index.",
        );
      }
      const detail = await getLibraryFile(deps.database, c.var.actor.id, id);
      if (!detail)
        throw new LibraryError(
          "library.file_not_found",
          404,
          "That file does not exist.",
        );
      const folder = await moveFile(
        deps.database,
        c.var.actor.id,
        parsed.hash,
        typeof folderId === "string" ? folderId : null,
      );
      return c.json({ folder });
    }),
  );

  return app;
}
