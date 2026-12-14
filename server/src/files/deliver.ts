import { createHash } from "node:crypto";
import { MAX_OBJECT_BYTES } from "@openbot/shared/attachments";
import {
  type FilePreviewKind,
  MAX_SHARED_FILE_BYTES,
} from "@openbot/shared/delivered-file";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  attachmentObjectKey,
  deleteAttachmentObject,
  newAttachmentId,
  putAttachmentObject,
} from "./attachment-storage";
import type { BlobStore } from "./blob-store";
import { kindOfDelivered } from "./kind";
import { mimeTypeOf } from "./mime";

/**
 * Copying a Bot's file into the conversation, once, at the moment it is delivered.
 *
 * WHY A COPY AND NOT A PATH. The file a Bot delivered lives on a disk it controls — a workspace a
 * later run may overwrite, a temp folder that may be swept, a Hermes home that can be rebuilt. A
 * transcript that pointed at it would show a card that works today and a broken one tomorrow, and
 * worse, would give every later reader a route to a live path on the server. The bytes are copied
 * into the same table a person's own upload lands in, which is what makes the file permanent, owned
 * by a channel, and visible to exactly the people `visibleToActor` already decides for.
 *
 * ATTACHED AT BIRTH. `attached_at` is set here rather than left null: a delivered file belongs to a
 * sent message the moment it exists, so the staged sweeper must never reclaim it.
 */

export type DeliveredFile = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: FilePreviewKind;
};

export class FileDeliveryRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileDeliveryRefused";
  }
}

type WrittenRow = {
  id: string;
  name: string;
  /** Postgres returns the column names as written in RETURNING, which are snake_case here. */
  size_bytes: number;
  mime_type: string;
};

/**
 * Store one delivered file against a channel, as the Bot, and answer what the message part needs.
 *
 * THE MEMBERSHIP IS THE INSERT, not a check before it — the same rule the upload route follows and
 * for the same reason: a check and an insert are two statements with a whole file between them. The
 * row is selected from the channel-and-membership join, so a Bot whose person has been removed from
 * the channel cannot write into it, and no separate decision can go stale in between.
 */
export async function deliverFile(input: {
  database: Database;
  channelId: string;
  ownerUserId: string;
  name: string;
  bytes: Uint8Array;
  /**
   * The Bot answering the run, so the conversation's Files tab can say who sent the file.
   *
   * ABSENT IS A PERSON, and that is a fact rather than a default: every caller here is a run's own
   * delivery, so a delivered row always has this set. It is optional only because a caller with no
   * Bot identity to give — none exists today — should store the file rather than refuse it.
   */
  agentId?: string | null;
  /**
   * O armazenamento de objetos, quando a instalação tem um. É ele que libera o teto de 100 MB;
   * sem ele os 50 MB de sempre continuam valendo, porque os bytes vão para o corpo do Postgres.
   */
  store?: BlobStore;
}): Promise<DeliveredFile> {
  const { database, channelId, ownerUserId, name, bytes } = input;
  const agentId = input.agentId ?? null;
  const limit = input.store ? MAX_OBJECT_BYTES : MAX_SHARED_FILE_BYTES;
  if (bytes.byteLength > limit)
    throw new FileDeliveryRefused(
      `'${name}' is larger than the ${(limit / (1024 * 1024)).toFixed(0)}MB limit for a shared file.`,
    );

  const mimeType = mimeTypeOf({ name, bytes });
  const kind = kindOfDelivered(name, mimeType, bytes);
  // The Library's content key (#325): the same bytes delivered into two conversations are one
  // item there, whatever each conversation called the file.
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  /*
   * O objeto primeiro, pela mesma razão do upload: uma linha que aponta para um objeto que não
   * existe é pior que um objeto órfão. Se o INSERT for recusado (conversa fechada, membership
   * removida), o `deleted` abaixo limpa o objeto.
   */
  const id = newAttachmentId();
  const objectKey = input.store ? attachmentObjectKey(id) : null;
  if (input.store && objectKey) {
    try {
      await putAttachmentObject(input.store, id, bytes, mimeType);
    } catch (error) {
      console.error(
        `Could not store delivered file ${name} (${mimeType}).`,
        error,
      );
      throw new FileDeliveryRefused(
        "The file storage is not available, so the file was not shared.",
      );
    }
  }

  let written: WrittenRow[];
  try {
    written = (await database.execute(sql`
    with membership as (
      select channels.id
      from channels
      join channel_memberships
        on channel_memberships.channel_id = channels.id
        and channel_memberships.user_id = ${ownerUserId}::text
      where channels.id = ${channelId}::text
        and channels.deleted_at is null
    )
    insert into attachments (
      id, channel_id, uploaded_by, name, mime_type, size_bytes, bytes, storage,
      storage_key, attached_at, delivered_agent_id, sha256, kind
    )
    select
      ${id}::uuid,
      membership.id,
      ${ownerUserId}::text,
      ${name}::text,
      ${mimeType}::text,
      ${bytes.byteLength}::integer,
      ${input.store ? null : Buffer.from(bytes)}::bytea,
      ${input.store ? "s3" : "postgres"}::text,
      ${objectKey}::text,
      now(),
      ${agentId}::text,
      ${sha256}::text,
      ${kind}::text
    from membership
    returning id, name, mime_type, size_bytes
  `)) as unknown as WrittenRow[];
  } catch (error) {
    await deleteAttachmentObject(input.store, objectKey);
    throw error;
  }

  const row = written[0];
  if (!row) {
    await deleteAttachmentObject(input.store, objectKey);
    throw new FileDeliveryRefused(
      "This conversation is no longer open, so the file was not shared.",
    );
  }

  return {
    id: row.id,
    name: row.name,
    size: row.size_bytes,
    mimeType: row.mime_type,
    kind,
  };
}
