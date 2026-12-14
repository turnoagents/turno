import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { libraryFolders, libraryPlacements } from "../db/schema";
import { kindOfStored } from "../files/kind";

/**
 * The Library reads one item per content hash, from the attachments the person can see.
 *
 * IT IS A READ, NOT A SECOND STORE. Uploads and files a Bot delivered already live in `attachments`
 * with the same membership rule; the Library only groups them. The item id is
 * `sha256:<hex>` so two conversations carrying the same bytes are one card, and a row that has not
 * been backfilled yet stays its own `legacy:<uuid>` item rather than being merged on a guess.
 */

export type LibraryFilters = {
  q?: string;
  agentId?: string;
  conversationId?: string;
  projectId?: string;
  type?: string;
  from?: Date;
  to?: Date;
  /** A folder id, or "root" for files with no placement. */
  folderId?: string;
  sender?: "person" | "agent";
};

export type LibraryCursor = { at: string; key: string };

export type LibrarySourceRow = {
  id: string;
  channel_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  library_key: string;
  sha256: string | null;
  kind: string | null;
  attached_at: string | Date;
  delivered_agent_id: string | null;
  channel_title: string;
  project_id: string | null;
  project_name: string | null;
  uploader_name: string | null;
  uploader_email: string | null;
  agent_name: string | null;
};

export type LibraryListRow = LibrarySourceRow & {
  first_seen_at: string | Date;
  last_seen_at: string | Date;
  source_count: number;
  conversation_count: number;
};

export type LibraryItem = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  firstSeenAt: string;
  lastSeenAt: string;
  sourceCount: number;
  conversationCount: number;
  sender:
    | { kind: "agent"; name: string; agentId: string }
    | { kind: "person"; name: string };
  conversation: {
    id: string;
    title: string;
    projectId: string | null;
    projectName: string | null;
  };
  conversations: Array<{ id: string; title: string }>;
  folder: { id: string; name: string } | null;
  downloadUrl: string;
  previewUrl: string;
};

export type LibraryDetail = {
  file: LibraryItem;
  sources: Array<{
    attachmentId: string;
    channelId: string;
    channelTitle: string;
    projectId: string | null;
    projectName: string | null;
    name: string;
    mimeType: string;
    size: number;
    sentAt: string;
    sender:
      | { kind: "agent"; name: string; agentId: string }
      | { kind: "person"; name: string };
    downloadUrl: string;
    previewUrl: string;
  }>;
};

function iso(value: string | Date): string {
  return new Date(value).toISOString();
}

function keyList(keys: readonly string[]): SQL {
  return sql.join(
    keys.map((key) => sql`${key}`),
    sql`, `,
  );
}

function senderOf(row: LibrarySourceRow): LibraryItem["sender"] {
  if (row.delivered_agent_id) {
    return {
      kind: "agent",
      name: row.agent_name ?? "",
      agentId: row.delivered_agent_id,
    };
  }
  return {
    kind: "person",
    name: row.uploader_name ?? row.uploader_email ?? "",
  };
}

function conversationOf(row: LibrarySourceRow): LibraryItem["conversation"] {
  return {
    id: row.channel_id,
    title: row.channel_title,
    projectId: row.project_id,
    projectName: row.project_name,
  };
}

function fileOf(
  row: LibraryListRow,
  folder: { id: string; name: string } | null,
  conversations: Array<{ id: string; title: string }>,
): LibraryItem {
  return {
    id: row.library_key,
    name: row.name,
    mimeType: row.mime_type,
    size: row.size_bytes,
    kind: row.kind ?? kindOfStored(row.name, row.mime_type),
    firstSeenAt: iso(row.first_seen_at),
    lastSeenAt: iso(row.last_seen_at),
    sourceCount: row.source_count,
    conversationCount: row.conversation_count,
    sender: senderOf(row),
    conversation: conversationOf(row),
    conversations,
    folder,
    downloadUrl: `/api/attachments/${row.id}`,
    previewUrl: `/api/channels/${encodeURIComponent(row.channel_id)}/files/${row.id}/preview`,
  };
}

/** The one SELECT every Library read shares: membership, live channel, sent file, and filters. */
function visibleSql(
  actorId: string,
  filters: LibraryFilters,
  extra: SQL[] = [],
): SQL {
  const conditions: SQL[] = [sql`a.attached_at is not null`, ...extra];
  if (filters.q) {
    conditions.push(
      sql`openbot_unaccent(lower(a.name)) like '%' || openbot_unaccent(lower(${filters.q})) || '%'`,
    );
  }
  if (filters.agentId) {
    conditions.push(sql`(
      exists (
        select 1 from channel_agents ca
        where ca.channel_id = a.channel_id and ca.agent_id = ${filters.agentId}
      )
      or a.delivered_agent_id = ${filters.agentId}
    )`);
  }
  if (filters.conversationId) {
    conditions.push(sql`a.channel_id = ${filters.conversationId}`);
  }
  if (filters.projectId) {
    conditions.push(sql`c.project_id = ${filters.projectId}`);
  }
  if (filters.type) {
    conditions.push(sql`a.kind = ${filters.type}`);
  }
  if (filters.from) {
    conditions.push(sql`a.attached_at >= ${filters.from}`);
  }
  if (filters.to) {
    conditions.push(sql`a.attached_at <= ${filters.to}`);
  }
  if (filters.sender === "person") {
    conditions.push(sql`a.delivered_agent_id is null`);
  } else if (filters.sender === "agent") {
    conditions.push(sql`a.delivered_agent_id is not null`);
  }
  if (filters.folderId === "root") {
    conditions.push(sql`not exists (
      select 1 from library_placements lp
      where lp.owner_user_id = ${actorId} and lp.sha256 = a.sha256
    )`);
  } else if (filters.folderId) {
    conditions.push(sql`exists (
      select 1 from library_placements lp
      where lp.owner_user_id = ${actorId}
        and lp.sha256 = a.sha256
        and lp.folder_id = ${filters.folderId}::uuid
    )`);
  }

  return sql`
    select
      a.id,
      a.channel_id,
      a.name,
      a.mime_type,
      a.size_bytes,
      coalesce('sha256:' || a.sha256, 'legacy:' || a.id::text) as library_key,
      a.sha256,
      a.kind,
      a.attached_at,
      a.delivered_agent_id,
      coalesce(c.title, c.summary, c.name) as channel_title,
      c.project_id,
      p.name as project_name,
      u.name as uploader_name,
      u.email as uploader_email,
      ag.name as agent_name
    from attachments a
    join channels c
      on c.id = a.channel_id and c.deleted_at is null
    join channel_memberships m
      on m.channel_id = c.id and m.user_id = ${actorId}
    left join projects p on p.id = c.project_id
    left join users u on u.id = a.uploaded_by
    left join agents ag on ag.id = a.delivered_agent_id
    where ${sql.join(conditions, sql` and `)}
  `;
}

/** One page of content-deduped items, newest visible source first. */
export async function listLibrary(
  database: Database,
  actorId: string,
  filters: LibraryFilters,
  cursor: LibraryCursor | undefined,
  limit: number,
): Promise<{ rows: LibraryListRow[]; hasMore: boolean }> {
  const cursorCondition = cursor
    ? sql`and (
        last_seen_at < ${new Date(cursor.at)}
        or (last_seen_at = ${new Date(cursor.at)} and library_key > ${cursor.key})
      )`
    : sql``;
  const rows = (await database.execute<LibraryListRow>(sql`
    with visible as (${visibleSql(actorId, filters)}),
    grouped as (
      select
        library_key,
        max(attached_at) as last_seen_at,
        min(attached_at) as first_seen_at,
        count(*)::int as source_count,
        count(distinct channel_id)::int as conversation_count
      from visible
      group by library_key
    ),
    page as (
      select *
      from grouped
      where true ${cursorCondition}
      order by last_seen_at desc, library_key asc
      limit ${limit + 1}
    ),
    representative as (
      select distinct on (v.library_key) v.*
      from visible v
      join page p on p.library_key = v.library_key
      order by v.library_key, v.attached_at desc, v.id desc
    )
    select
      r.*,
      g.first_seen_at,
      g.last_seen_at,
      g.source_count,
      g.conversation_count
    from representative r
    join grouped g on g.library_key = r.library_key
    where r.library_key in (select library_key from page)
    order by g.last_seen_at desc, r.library_key asc
  `)) as unknown as LibraryListRow[];
  return { rows: [...rows].slice(0, limit), hasMore: rows.length > limit };
}

/** The conversations each page item came from, only the visible ones and only for this page. */
export async function conversationsForKeys(
  database: Database,
  actorId: string,
  filters: LibraryFilters,
  keys: readonly string[],
): Promise<Map<string, Array<{ id: string; title: string }>>> {
  const out = new Map<string, Array<{ id: string; title: string }>>();
  if (keys.length === 0) return out;
  const rows = (await database.execute<{
    library_key: string;
    channel_id: string;
    channel_title: string;
    last_seen_at: string | Date;
  }>(sql`
    with visible as (${visibleSql(actorId, filters)}),
    selected as (
      select * from visible where library_key in (${keyList(keys)})
    )
    select
      library_key,
      channel_id,
      channel_title,
      max(attached_at) as last_seen_at
    from selected
    group by library_key, channel_id, channel_title
    order by library_key, last_seen_at desc
  `)) as unknown as Array<{
    library_key: string;
    channel_id: string;
    channel_title: string;
    last_seen_at: string | Date;
  }>;
  for (const row of rows) {
    const list = out.get(row.library_key) ?? [];
    if (!list.some((entry) => entry.id === row.channel_id)) {
      list.push({ id: row.channel_id, title: row.channel_title });
    }
    out.set(row.library_key, list);
  }
  return out;
}

/** The folder each page item is in, for this person only. */
export async function foldersForHashes(
  database: Database,
  actorId: string,
  hashes: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  const out = new Map<string, { id: string; name: string }>();
  if (hashes.length === 0) return out;
  const rows = await database
    .select({
      sha256: libraryPlacements.sha256,
      id: libraryFolders.id,
      name: libraryFolders.name,
    })
    .from(libraryPlacements)
    .innerJoin(
      libraryFolders,
      and(
        eq(libraryFolders.id, libraryPlacements.folderId),
        eq(libraryFolders.ownerUserId, libraryPlacements.ownerUserId),
      ),
    )
    .where(
      and(
        eq(libraryPlacements.ownerUserId, actorId),
        inArray(libraryPlacements.sha256, [...hashes]),
      ),
    );
  for (const row of rows) out.set(row.sha256, { id: row.id, name: row.name });
  return out;
}

/** The files are already resolved; this turns rows into the answer the screen reads. */
export function itemsFromRows(
  rows: LibraryListRow[],
  conversations: Map<string, Array<{ id: string; title: string }>>,
  folders: Map<string, { id: string; name: string }>,
): LibraryItem[] {
  return rows.map((row) =>
    fileOf(
      row,
      row.sha256 ? (folders.get(row.sha256) ?? null) : null,
      (conversations.get(row.library_key) ?? []).slice(0, 3),
    ),
  );
}

/** One item and every visible conversation it appears in. */
export async function getLibraryFile(
  database: Database,
  actorId: string,
  id: string,
): Promise<LibraryDetail | null> {
  const extra: SQL[] = [];
  const hash = id.startsWith("sha256:") ? id.slice("sha256:".length) : null;
  const legacy = id.startsWith("legacy:") ? id.slice("legacy:".length) : null;
  if (hash) {
    if (!/^[0-9a-f]{64}$/i.test(hash)) return null;
    extra.push(sql`a.sha256 = ${hash.toLowerCase()}`);
  } else if (legacy) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        legacy,
      )
    )
      return null;
    extra.push(sql`a.id = ${legacy}::uuid`);
  } else {
    return null;
  }

  const rows = (await database.execute<LibrarySourceRow>(sql`
    ${visibleSql(actorId, {}, extra)}
    order by a.attached_at desc, a.id desc
  `)) as unknown as LibrarySourceRow[];
  if (rows.length === 0) return null;

  const conversations = new Map<string, Array<{ id: string; title: string }>>();
  for (const row of rows) {
    const list = conversations.get(row.library_key) ?? [];
    if (!list.some((entry) => entry.id === row.channel_id)) {
      list.push({ id: row.channel_id, title: row.channel_title });
    }
    conversations.set(row.library_key, list);
  }
  const folders = await foldersForHashes(
    database,
    actorId,
    rows[0]?.sha256 ? [rows[0].sha256] : [],
  );
  const first = rows[0];
  if (!first) return null;
  const oldest = rows[rows.length - 1] ?? first;
  const item: LibraryListRow = {
    ...first,
    first_seen_at: oldest.attached_at,
    last_seen_at: first.attached_at,
    source_count: rows.length,
    conversation_count: conversations.get(first.library_key)?.length ?? 1,
  };
  const file = fileOf(
    item,
    first.sha256 ? (folders.get(first.sha256) ?? null) : null,
    (conversations.get(first.library_key) ?? []).slice(0, 3),
  );
  return {
    file,
    sources: rows.map((row) => ({
      attachmentId: row.id,
      channelId: row.channel_id,
      channelTitle: row.channel_title,
      projectId: row.project_id,
      projectName: row.project_name,
      name: row.name,
      mimeType: row.mime_type,
      size: row.size_bytes,
      sentAt: iso(row.attached_at),
      sender: senderOf(row),
      downloadUrl: `/api/attachments/${row.id}`,
      previewUrl: `/api/channels/${encodeURIComponent(row.channel_id)}/files/${row.id}/preview`,
    })),
  };
}
