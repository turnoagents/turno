import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { libraryFolders, libraryPlacements } from "../db/schema";

/**
 * The Library's folders: personal, nested, and never a second copy of a file.
 *
 * A folder is an arrangement over a content hash. It cannot lend a file to somebody who is not in
 * the conversation: every listing still joins `channel_memberships`, and deleting a folder only
 * removes placements, never bytes.
 */

export const MAX_FOLDER_NAME = 80;
export const MAX_FOLDER_DEPTH = 4;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class LibraryFolderError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "LibraryFolderError";
  }
}

type FolderRow = {
  id: string;
  name: string;
  parent_id: string | null;
};

export type LibraryFolder = {
  id: string;
  name: string;
  parentId: string | null;
  fileCount: number;
};

function uniqueViolation(error: unknown): boolean {
  type Driver = { code?: unknown; errno?: unknown };
  return [
    error as Driver | null | undefined,
    (error as { cause?: Driver } | null | undefined)?.cause,
  ].some(
    (candidate) => candidate?.errno === "23505" || candidate?.code === "23505",
  );
}

function parentOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LibraryFolderError(
      "library.invalid_body",
      400,
      "The parent must be a folder id or null.",
    );
  }
  return value.trim();
}

function nameOf(value: unknown): string {
  if (typeof value !== "string") {
    throw new LibraryFolderError(
      "library.invalid_body",
      400,
      "A folder name is required.",
    );
  }
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_FOLDER_NAME) {
    throw new LibraryFolderError(
      "library.invalid_body",
      400,
      `A folder name must be between 1 and ${MAX_FOLDER_NAME} characters.`,
    );
  }
  return name;
}

async function rowFor(
  database: Database,
  actorId: string,
  id: string,
): Promise<FolderRow> {
  const [row] = await database
    .select({
      id: libraryFolders.id,
      name: libraryFolders.name,
      parentId: libraryFolders.parentId,
    })
    .from(libraryFolders)
    .where(
      and(eq(libraryFolders.id, id), eq(libraryFolders.ownerUserId, actorId)),
    )
    .limit(1);
  if (!row) {
    throw new LibraryFolderError(
      "library.folder_not_found",
      404,
      "That folder does not exist.",
    );
  }
  return { id: row.id, name: row.name, parent_id: row.parentId };
}

/** The depth of a folder from the root, one for a root folder. The caller owns it. */
async function depthOf(
  database: Database,
  actorId: string,
  id: string,
): Promise<number> {
  let depth = 1;
  let current: string | null = id;
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current)) {
      throw new LibraryFolderError(
        "library.folder_cycle",
        409,
        "That folder is inside itself.",
      );
    }
    seen.add(current);
    if (++depth > MAX_FOLDER_DEPTH + 1) {
      throw new LibraryFolderError(
        "library.folder_depth",
        409,
        `Folders can be ${MAX_FOLDER_DEPTH} levels deep.`,
      );
    }
    const [row] = await database
      .select({ parentId: libraryFolders.parentId })
      .from(libraryFolders)
      .where(
        and(
          eq(libraryFolders.id, current),
          eq(libraryFolders.ownerUserId, actorId),
        ),
      )
      .limit(1);
    if (!row) {
      throw new LibraryFolderError(
        "library.folder_not_found",
        404,
        "That folder does not exist.",
      );
    }
    current = row.parentId;
  }
  // The loop starts at 1 and increments before reading the parent; subtract the sentinel step.
  return depth - 1;
}

/** The height of a folder's own subtree, zero for a leaf. */
async function subtreeHeight(
  database: Database,
  actorId: string,
  id: string,
): Promise<number> {
  const rows = (await database.execute<{ depth: number }>(sql`
    with recursive descendants as (
      select id, 0 as depth
      from library_folders
      where id = ${id}::uuid and owner_user_id = ${actorId}
      union all
      select child.id, descendants.depth + 1
      from library_folders child
      join descendants on child.parent_id = descendants.id
      where child.owner_user_id = ${actorId}
    )
    select coalesce(max(depth), 0)::int as depth
    from descendants
  `)) as unknown as Array<{ depth: number }>;
  return rows[0]?.depth ?? 0;
}

async function assertParent(
  database: Database,
  actorId: string,
  parentId: string | null,
  movingId?: string,
): Promise<number> {
  if (!parentId) return 0;
  if (!UUID.test(parentId)) {
    throw new LibraryFolderError(
      "library.invalid_body",
      400,
      "That parent is not a folder id.",
    );
  }
  await rowFor(database, actorId, parentId);
  if (movingId === parentId) {
    throw new LibraryFolderError(
      "library.folder_cycle",
      409,
      "That folder is inside itself.",
    );
  }
  const parentDepth = await depthOf(database, actorId, parentId);
  if (movingId) {
    const [rows] = (await database.execute<{ inside: boolean }>(sql`
      with recursive descendants as (
        select id from library_folders
        where id = ${movingId}::uuid and owner_user_id = ${actorId}
        union all
        select child.id
        from library_folders child
        join descendants on child.parent_id = descendants.id
        where child.owner_user_id = ${actorId}
      )
      select exists (select 1 from descendants where id = ${parentId}::uuid) as inside
    `)) as unknown as Array<{ inside: boolean }>;
    if (rows?.inside) {
      throw new LibraryFolderError(
        "library.folder_cycle",
        409,
        "That folder is inside itself.",
      );
    }
  }
  return parentDepth;
}

async function fileCountForFolder(
  database: Database,
  actorId: string,
  folderId: string,
): Promise<number> {
  const rows = (await database.execute<{ count: number }>(sql`
    select count(*)::int as count
    from library_placements p
    where p.owner_user_id = ${actorId}
      and p.folder_id = ${folderId}::uuid
      and exists (
        select 1
        from attachments a
        join channels c
          on c.id = a.channel_id and c.deleted_at is null
        join channel_memberships m
          on m.channel_id = c.id and m.user_id = ${actorId}
        where a.sha256 = p.sha256 and a.attached_at is not null
      )
  `)) as unknown as Array<{ count: number }>;
  return rows[0]?.count ?? 0;
}

export async function listFolders(
  database: Database,
  actorId: string,
): Promise<LibraryFolder[]> {
  const rows = (await database.execute<{
    id: string;
    name: string;
    parent_id: string | null;
    file_count: number;
  }>(sql`
    select
      f.id,
      f.name,
      f.parent_id,
      (
        select count(*)::int
        from library_placements p
        where p.owner_user_id = f.owner_user_id
          and p.folder_id = f.id
          and exists (
            select 1
            from attachments a
            join channels c
              on c.id = a.channel_id and c.deleted_at is null
            join channel_memberships m
              on m.channel_id = c.id and m.user_id = ${actorId}
            where a.sha256 = p.sha256 and a.attached_at is not null
          )
      ) as file_count
    from library_folders f
    where f.owner_user_id = ${actorId}
    order by f.created_at, lower(f.name), f.id
  `)) as unknown as Array<{
    id: string;
    name: string;
    parent_id: string | null;
    file_count: number;
  }>;
  return [...rows].map((row) => ({
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    fileCount: row.file_count,
  }));
}

export async function createFolder(
  database: Database,
  actorId: string,
  input: { name: unknown; parentId?: unknown },
): Promise<LibraryFolder> {
  const name = nameOf(input.name);
  const parentId = parentOf(input.parentId);
  const parentDepth = await assertParent(database, actorId, parentId);
  if (parentDepth + 1 > MAX_FOLDER_DEPTH) {
    throw new LibraryFolderError(
      "library.folder_depth",
      409,
      `Folders can be ${MAX_FOLDER_DEPTH} levels deep.`,
    );
  }
  try {
    const [row] = await database
      .insert(libraryFolders)
      .values({ ownerUserId: actorId, name, parentId })
      .returning();
    if (!row)
      throw new LibraryFolderError(
        "library.folder_create_failed",
        409,
        "That folder could not be created.",
      );
    return { id: row.id, name: row.name, parentId: row.parentId, fileCount: 0 };
  } catch (error) {
    if (uniqueViolation(error)) {
      throw new LibraryFolderError(
        "library.folder_name_taken",
        409,
        "A folder with that name already exists here.",
      );
    }
    throw error;
  }
}

export async function updateFolder(
  database: Database,
  actorId: string,
  id: string,
  input: { name?: unknown; parentId?: unknown },
): Promise<LibraryFolder> {
  const current = await rowFor(database, actorId, id);
  const name = input.name === undefined ? current.name : nameOf(input.name);
  const nextParent =
    input.parentId === undefined ? current.parent_id : parentOf(input.parentId);
  const parentDepth = await assertParent(database, actorId, nextParent, id);
  const height = await subtreeHeight(database, actorId, id);
  if (parentDepth + 1 + height > MAX_FOLDER_DEPTH) {
    throw new LibraryFolderError(
      "library.folder_depth",
      409,
      `Folders can be ${MAX_FOLDER_DEPTH} levels deep.`,
    );
  }
  try {
    const [row] = await database
      .update(libraryFolders)
      .set({ name, parentId: nextParent, updatedAt: new Date() })
      .where(
        and(eq(libraryFolders.id, id), eq(libraryFolders.ownerUserId, actorId)),
      )
      .returning();
    if (!row)
      throw new LibraryFolderError(
        "library.folder_not_found",
        404,
        "That folder does not exist.",
      );
    return {
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      fileCount: await fileCountForFolder(database, actorId, row.id),
    };
  } catch (error) {
    if (uniqueViolation(error)) {
      throw new LibraryFolderError(
        "library.folder_name_taken",
        409,
        "A folder with that name already exists here.",
      );
    }
    throw error;
  }
}

/** Deleting a folder is deleting the arrangement: its files return to the root. */
export async function deleteFolder(
  database: Database,
  actorId: string,
  id: string,
): Promise<void> {
  await rowFor(database, actorId, id);
  await database
    .delete(libraryFolders)
    .where(
      and(eq(libraryFolders.id, id), eq(libraryFolders.ownerUserId, actorId)),
    );
}

/** File a visible content hash under a folder, or remove the placement when the folder is null. */
export async function moveFile(
  database: Database,
  actorId: string,
  sha256: string,
  folderId: string | null,
): Promise<{ id: string; name: string } | null> {
  if (folderId === null) {
    await database
      .delete(libraryPlacements)
      .where(
        and(
          eq(libraryPlacements.ownerUserId, actorId),
          eq(libraryPlacements.sha256, sha256),
        ),
      );
    return null;
  }
  const folder = await rowFor(database, actorId, folderId);
  await database
    .insert(libraryPlacements)
    .values({ ownerUserId: actorId, sha256, folderId })
    .onConflictDoUpdate({
      target: [libraryPlacements.ownerUserId, libraryPlacements.sha256],
      set: { folderId, placedAt: new Date() },
    });
  return { id: folder.id, name: folder.name };
}
