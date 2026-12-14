import { contentDisposition } from "@openbot/shared/file-download";
import type { ConversationFilesPage } from "@openbot/shared/conversation-files";
import { and, desc, eq, exists, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  agents,
  attachments,
  channelMemberships,
  channels,
  users,
} from "../db/schema";
import { readAttachmentBytes } from "./attachment-storage";
import type { BlobStore } from "./blob-store";
import { kindOfStored } from "./kind";
import { buildPreview } from "./preview";

/**
 * The two routes a delivered file is read through: its bytes, and what the panel should draw.
 *
 * BOTH ARE SCOPED BY THE SAME RULE the existing attachment download uses, and by construction
 * rather than by a shared helper that could be called with the wrong arguments: the channel id in
 * the URL is part of the row's identity here, and membership is part of the same statement. A
 * person who is not in the channel gets 404 from both, which is also what somebody asking about an
 * attachment in a channel they cannot see gets — no distinction between "not yours" and "not there".
 *
 * THE CHANNEL IN THE PATH IS NOT DECORATION. `/api/attachments/:id` already exists and resolves the
 * channel from the row. These routes answer under the channel the file was delivered to, so a client
 * that is showing a conversation cannot accidentally read a file from another one by swapping an id:
 * the pair has to match.
 */

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidShaped(value: string): boolean {
  return UUID_SHAPE.test(value);
}

/** The row, when this actor is a member of this channel and the row is attached to it. */
function visibleFile(
  database: Database,
  actorId: string,
  channelId: string,
  id: string,
) {
  return and(
    eq(attachments.id, id),
    eq(attachments.channelId, channelId),
    // A delivered file is always attached; this also keeps a staged upload unreachable here.
    isNotNull(attachments.attachedAt),
    exists(
      database
        .select({ member: sql`1` })
        .from(channelMemberships)
        .innerJoin(channels, eq(channels.id, channelMemberships.channelId))
        .where(
          and(
            eq(channelMemberships.channelId, attachments.channelId),
            eq(channelMemberships.userId, actorId),
            isNull(channels.deletedAt),
          ),
        ),
    ),
  );
}

function noSuchFile(context: Context<{ Variables: AppVariables }>) {
  return context.json({ error: "That file is no longer available." }, 404);
}

/** The same answer for the conversation itself, so a non-member learns nothing about it. */
function noSuchChannel(context: Context<{ Variables: AppVariables }>) {
  return context.json(
    { error: "That conversation is no longer available." },
    404,
  );
}

/**
 * How many files one conversation's list carries.
 *
 * A page rather than the whole history: a busy conversation can hold thousands of uploads, each row
 * a name and four numbers, and a panel that fetched all of them would grow with the conversation for
 * a screen that shows a few at a time. When the list stops here the panel says so, so a capped list
 * never reads as the whole story.
 */
const MAX_CONVERSATION_FILES = 200;

export function createDeliveredFileRoutes(
  database: Database,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  storage: { store?: BlobStore } = {},
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();

  /*
   * The files of one conversation: what its people attached and what its Bots delivered.
   *
   * MEMBERSHIP IS ASKED FIRST, AND SEPARATELY, because an empty list and a conversation somebody is
   * not in must not read alike: a list that answered `[]` to a stranger would confirm the channel
   * exists and is quiet. The list select repeats the membership join anyway, so a membership removed
   * between the two statements empties the list rather than lending it out.
   *
   * STAGED UPLOADS ARE NOT HERE. A row with no `attached_at` was picked in a composer and never sent;
   * it is the uploader's business alone and the sweeper will reclaim it. `attached_at` is the one
   * meaning that column carries and this is a reader of it, not a writer.
   */
  routes.get("/:channelId/files", requireUser, async (context) => {
    const actor = context.var.actor;
    const channelId = context.req.param("channelId");

    const member = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
      .catch(() => null);
    if (!member) {
      console.error(
        `Could not check ${actor.id}'s membership of ${channelId} for its file list.`,
      );
      return context.json(
        { error: "Couldn't read these files. Try again." },
        503,
      );
    }
    if (member.length === 0) return noSuchChannel(context);

    const rows = await database
      .select({
        id: attachments.id,
        name: attachments.name,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
        sentAt: attachments.attachedAt,
        deliveredAgentId: attachments.deliveredAgentId,
        uploaderName: users.name,
        uploaderEmail: users.email,
        agentName: agents.name,
      })
      .from(attachments)
      .innerJoin(channels, eq(channels.id, attachments.channelId))
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      // Left joins: a person who has since been removed, or a Bot that has since been deleted, is a
      // file with no name to show rather than a file that vanishes from the list.
      .leftJoin(users, eq(users.id, attachments.uploadedBy))
      .leftJoin(agents, eq(agents.id, attachments.deliveredAgentId))
      .where(
        and(
          eq(attachments.channelId, channelId),
          isNull(channels.deletedAt),
          isNotNull(attachments.attachedAt),
        ),
      )
      .orderBy(desc(attachments.attachedAt), desc(attachments.id))
      .limit(MAX_CONVERSATION_FILES + 1)
      .catch(() => null);
    if (!rows) {
      console.error(
        `Could not read the files of ${channelId} for ${actor.id}.`,
      );
      return context.json(
        { error: "Couldn't read these files. Try again." },
        503,
      );
    }

    const page: ConversationFilesPage = {
      files: rows.slice(0, MAX_CONVERSATION_FILES).map((row) => ({
        id: row.id,
        name: row.name,
        size: row.sizeBytes,
        mimeType: row.mimeType,
        kind: kindOfStored(row.name, row.mimeType),
        sentAt: (row.sentAt as Date).toISOString(),
        sender: row.deliveredAgentId
          ? {
              kind: "agent" as const,
              // A Bot deleted after delivering keeps its file; the screen says "Bot" for the name
              // this list cannot resolve, in the reader's language.
              name: row.agentName ?? "",
            }
          : {
              kind: "person" as const,
              name: row.uploaderName ?? row.uploaderEmail ?? "",
            },
      })),
      truncated: rows.length > MAX_CONVERSATION_FILES,
    };
    return context.json(page, 200, { "Cache-Control": "private, no-cache" });
  });

  routes.get("/:channelId/files/:fileId", requireUser, async (context) => {
    const actor = context.var.actor;
    const channelId = context.req.param("channelId");
    const id = context.req.param("fileId");
    /*
     * ONLY THE FILE ID IS SHAPE-CHECKED. `attachments.id` is a Postgres `uuid`, so comparing arbitrary
     * path text against it raises `22P02` and would escape as a 500. A channel's id is ordinary text
     * in this product — `makeChannel` lets a client choose it — so checking it here would refuse
     * every real channel. The channel is compared as text, which cannot raise.
     */
    if (!isUuidShaped(id)) return noSuchFile(context);

    const rows = await database
      .select({
        name: attachments.name,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
        bytes: attachments.bytes,
        storage: attachments.storage,
        storageKey: attachments.storageKey,
      })
      .from(attachments)
      .where(visibleFile(database, actor.id, channelId, id))
      .catch(() => null);
    if (!rows) {
      console.error(`Could not read delivered file ${id} for ${actor.id}.`);
      return context.json(
        { error: "Couldn't read that file. Try again." },
        503,
      );
    }
    const row = rows[0];
    if (!row) return noSuchFile(context);

    const bytes = await readAttachmentBytes(storage.store, {
      storage: row.storage === "s3" ? "s3" : "postgres",
      storageKey: row.storageKey,
      bytes: row.bytes,
      sizeBytes: row.sizeBytes,
    }).catch((error: unknown) => {
      console.error(
        `Could not read delivered file ${id} for ${actor.id}.`,
        error,
      );
      return null;
    });
    if (!bytes) {
      return context.json(
        { error: "Couldn't read that file. Try again." },
        503,
      );
    }

    /*
     * ALWAYS AN ATTACHMENT, NEVER INLINE. The bytes are the file a Bot produced, which may be HTML,
     * SVG or JavaScript whatever its name says. `application/octet-stream` plus `nosniff` means a
     * browser downloads it instead of rendering it on this origin; `Content-Disposition` gives it
     * the name the person saw. The one route that ever renders a file is `/preview`, and it does so
     * through a sandboxed frame or a data structure, never by handing the browser these bytes.
     */
    return context.body(
      new Uint8Array(
        bytes.buffer as ArrayBuffer,
        bytes.byteOffset,
        bytes.byteLength,
      ),
      200,
      {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(row.sizeBytes),
        "Content-Disposition": contentDisposition(row.name),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-cache",
      },
    );
  });

  routes.get(
    "/:channelId/files/:fileId/preview",
    requireUser,
    async (context) => {
      const actor = context.var.actor;
      const channelId = context.req.param("channelId");
      const id = context.req.param("fileId");
      // Only the file id, for the reason the download route gives: a channel id is text here.
      if (!isUuidShaped(id)) return noSuchFile(context);

      const rows = await database
        .select({
          name: attachments.name,
          mimeType: attachments.mimeType,
          bytes: attachments.bytes,
          storage: attachments.storage,
          storageKey: attachments.storageKey,
          sizeBytes: attachments.sizeBytes,
        })
        .from(attachments)
        .where(visibleFile(database, actor.id, channelId, id))
        .catch(() => null);
      if (!rows) {
        console.error(`Could not read delivered file ${id} for ${actor.id}.`);
        return context.json(
          { error: "Couldn't read that file. Try again." },
          503,
        );
      }
      const row = rows[0];
      if (!row) return noSuchFile(context);

      const bytes = await readAttachmentBytes(storage.store, {
        storage: row.storage === "s3" ? "s3" : "postgres",
        storageKey: row.storageKey,
        bytes: row.bytes,
        sizeBytes: row.sizeBytes,
      }).catch((error: unknown) => {
        console.error(
          `Could not read delivered file ${id} for ${actor.id}.`,
          error,
        );
        return null;
      });
      if (!bytes) {
        return context.json(
          { error: "Couldn't read that file. Try again." },
          503,
        );
      }

      const preview = await buildPreview({
        id,
        name: row.name,
        mimeType: row.mimeType,
        bytes: new Uint8Array(bytes),
      });
      return context.json(preview, 200, {
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
      });
    },
  );

  return routes;
}
