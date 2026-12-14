import { sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { kindOfStored } from "../files/kind";
import {
  broadTsQueryText,
  strictTsQueryText,
  tokenizeWords,
} from "../memory/search";

/**
 * Unified global search endpoint (`GET /api/search?q=...&limit=...`, #837).
 *
 * Searches four actor-scoped categories in parallel in one round-trip:
 * - Conversations (including conversations beyond the sidebar's first pages)
 * - Delivered / Library files (deduped by content hash, matching `/api/library`)
 * - Routines (owned by the signed-in person)
 * - Memories (bilingual FTS + unaccented substring fallback, #747)
 *
 * Security invariants:
 * - Every query is strictly scoped to `c.var.actor.id` inside SQL.
 * - Every user input is parameterized via Drizzle `sql` (never interpolated).
 * - Substring matching uses `strpos(lower(openbot_unaccent(...)), lower(openbot_unaccent($1))) > 0`
 *   so `%`, `_`, quotes, and SQL metacharacters are treated literally.
 * - Empty `q` returns empty lists without touching the database.
 */

const MAX_QUERY_CHARS = 200;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 20;

type ChannelRow = {
  id: string;
  name: string;
  summary: string | null;
  opening: string | null;
  agent_ids: string[] | string | null;
  last_message_at: string | Date | null;
  created_at: string | Date;
};

type FileRow = {
  library_key: string;
  name: string;
  kind: string | null;
  mime_type: string;
  size_bytes: number;
  channel_id: string;
  channel_title: string;
  delivered_agent_id: string | null;
  agent_name: string | null;
  last_seen_at: string | Date;
};

type RoutineRow = {
  id: string;
  title: string | null;
  instruction: string;
  agent_id: string;
  agent_name: string | null;
  enabled: boolean;
  channel_id: string;
  updated_at: string | Date;
};

type MemoryRow = {
  id: string;
  content: string;
  formed_by_agent_id: string | null;
  agent_name: string | null;
  provenance: string;
  enabled: boolean;
  updated_at: string | Date;
};

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

function parsePgTextArray(value: string[] | string | null): string[] {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value !== "string" || value.length < 2) return [];
  const inner = value.slice(1, -1);
  if (!inner) return [];
  return inner
    .split(",")
    .map((entry) => entry.replace(/^"|"$/g, "").trim())
    .filter(Boolean);
}

async function searchChannels(
  database: Database,
  actorId: string,
  q: string,
  limit: number,
) {
  const rows = (await database.execute<ChannelRow>(sql`
    select
      c.id,
      c.name,
      coalesce(c.title, c.summary) as summary,
      c.opening,
      coalesce(
        (
          select array_agg(ca.agent_id order by ca.created_at asc)
          from channel_agents ca
          where ca.channel_id = c.id
        ),
        '{}'::text[]
      ) as agent_ids,
      c.last_message_at,
      c.created_at
    from channels c
    join channel_memberships m
      on m.channel_id = c.id and m.user_id = ${actorId}
    where c.deleted_at is null
      and not exists (
        select 1
        from routine_runs rr
        where rr.execution_channel_id = c.id
      )
      and (
        strpos(lower(openbot_unaccent(coalesce(c.title, ''))), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(coalesce(c.summary, ''))), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(c.name)), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(coalesce(c.opening, ''))), lower(openbot_unaccent(${q}))) > 0
        or exists (
          select 1
          from channel_agents ca
          join agents ag on ag.id = ca.agent_id
          where ca.channel_id = c.id
            and strpos(lower(openbot_unaccent(ag.name)), lower(openbot_unaccent(${q}))) > 0
        )
      )
    order by coalesce(c.last_message_at, c.created_at) desc, c.id asc
    limit ${limit}
  `)) as unknown as ChannelRow[];

  return [...rows].map((row) => ({
    id: row.id,
    name: row.name,
    summary: row.summary,
    opening: row.opening,
    agentIds: parsePgTextArray(row.agent_ids),
    lastMessageAt: iso(row.last_message_at),
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  }));
}

async function searchFiles(
  database: Database,
  actorId: string,
  q: string,
  limit: number,
) {
  const rows = (await database.execute<FileRow>(sql`
    with visible as (
      select
        coalesce('sha256:' || a.sha256, 'legacy:' || a.id::text) as library_key,
        a.id,
        a.name,
        a.kind,
        a.mime_type,
        a.size_bytes,
        a.channel_id,
        coalesce(c.title, c.summary, c.name) as channel_title,
        a.delivered_agent_id,
        ag.name as agent_name,
        a.attached_at
      from attachments a
      join channels c
        on c.id = a.channel_id and c.deleted_at is null
      join channel_memberships m
        on m.channel_id = c.id and m.user_id = ${actorId}
      left join agents ag on ag.id = a.delivered_agent_id
      where a.attached_at is not null
        and (
          strpos(lower(openbot_unaccent(a.name)), lower(openbot_unaccent(${q}))) > 0
          or strpos(lower(openbot_unaccent(coalesce(a.kind, ''))), lower(openbot_unaccent(${q}))) > 0
          or strpos(lower(openbot_unaccent(a.mime_type)), lower(openbot_unaccent(${q}))) > 0
          or strpos(lower(openbot_unaccent(coalesce(c.title, c.summary, c.name))), lower(openbot_unaccent(${q}))) > 0
        )
    ),
    grouped as (
      select
        library_key,
        max(attached_at) as last_seen_at
      from visible
      group by library_key
    ),
    representative as (
      select distinct on (v.library_key) v.*
      from visible v
      order by v.library_key, v.attached_at desc, v.id desc
    )
    select
      r.library_key,
      r.name,
      r.kind,
      r.mime_type,
      r.size_bytes,
      r.channel_id,
      r.channel_title,
      r.delivered_agent_id,
      r.agent_name,
      g.last_seen_at
    from representative r
    join grouped g on g.library_key = r.library_key
    order by g.last_seen_at desc, r.library_key asc
    limit ${limit}
  `)) as unknown as FileRow[];

  return [...rows].map((row) => ({
    id: row.library_key,
    name: row.name,
    kind: row.kind ?? kindOfStored(row.name, row.mime_type),
    mimeType: row.mime_type,
    size: row.size_bytes,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    agentId: row.delivered_agent_id,
    agentName: row.agent_name,
    lastSeenAt: iso(row.last_seen_at) ?? new Date(0).toISOString(),
  }));
}

async function searchRoutines(
  database: Database,
  actorId: string,
  q: string,
  limit: number,
) {
  const rows = (await database.execute<RoutineRow>(sql`
    select
      r.id,
      r.title,
      r.instruction,
      r.agent_id,
      ag.name as agent_name,
      r.enabled,
      r.channel_id,
      r.updated_at
    from routines r
    left join agents ag on ag.id = r.agent_id
    where r.owner_user_id = ${actorId}
      and (
        strpos(lower(openbot_unaccent(coalesce(r.title, ''))), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(r.instruction)), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(coalesce(ag.name, ''))), lower(openbot_unaccent(${q}))) > 0
      )
    order by r.enabled desc, r.updated_at desc, r.id asc
    limit ${limit}
  `)) as unknown as RoutineRow[];

  return [...rows].map((row) => ({
    id: row.id,
    title: row.title,
    instruction: row.instruction,
    agentId: row.agent_id,
    agentName: row.agent_name,
    enabled: row.enabled,
    channelId: row.channel_id,
    updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
  }));
}

async function searchMemories(
  database: Database,
  actorId: string,
  q: string,
  limit: number,
) {
  const hasWords = tokenizeWords(q).length > 0;
  const strictTerm = hasWords ? strictTsQueryText(q) : "";
  const broadTerm = hasWords ? broadTsQueryText(q) : "";

  const strictQuery = strictTerm
    ? sql`(
        websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${strictTerm})) ||
        websearch_to_tsquery('english'::regconfig, openbot_unaccent(${strictTerm}))
      )`
    : undefined;
  const broadQuery = broadTerm
    ? sql`(
        websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${broadTerm})) ||
        websearch_to_tsquery('english'::regconfig, openbot_unaccent(${broadTerm}))
      )`
    : undefined;
  const ftsQuery =
    strictQuery && broadQuery
      ? sql`(${strictQuery} || ${broadQuery})`
      : undefined;
  const orderClause =
    strictQuery && broadQuery
      ? sql`(
          coalesce(ts_rank_cd(pm.tsv, ${strictQuery}), 0) * 2 +
          coalesce(ts_rank_cd(pm.tsv, ${broadQuery}), 0)
        ) desc, pm.updated_at desc, pm.id asc`
      : sql`pm.updated_at desc, pm.id asc`;

  const matchCondition = ftsQuery
    ? sql`(
        pm.tsv @@ ${ftsQuery}
        or strpos(lower(openbot_unaccent(pm.content)), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(coalesce(ag.name, ''))), lower(openbot_unaccent(${q}))) > 0
      )`
    : sql`(
        strpos(lower(openbot_unaccent(pm.content)), lower(openbot_unaccent(${q}))) > 0
        or strpos(lower(openbot_unaccent(coalesce(ag.name, ''))), lower(openbot_unaccent(${q}))) > 0
      )`;

  const rows = (await database.execute<MemoryRow>(sql`
    select
      pm.id,
      pm.content,
      pm.formed_by_agent_id,
      ag.name as agent_name,
      pm.provenance,
      pm.enabled,
      pm.updated_at
    from personal_memories pm
    left join agents ag on ag.id = pm.formed_by_agent_id
    where pm.owner_user_id = ${actorId}
      and pm.deleted_at is null
      and pm.superseded_at is null
      and ${matchCondition}
    order by ${orderClause}
    limit ${limit}
  `)) as unknown as MemoryRow[];

  return [...rows].map((row) => ({
    id: row.id,
    content: row.content,
    agentId: row.formed_by_agent_id,
    agentName: row.agent_name,
    provenance: row.provenance,
    enabled: row.enabled,
    updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
  }));
}

export function createGlobalSearchRoutes(deps: {
  database: Database;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);

  routes.get("/", async (c) => {
    const rawQuery = (c.req.query("q") ?? "").replaceAll("\u0000", " ").trim();
    if (rawQuery.length > MAX_QUERY_CHARS) {
      return c.json(
        { error: `q must be at most ${MAX_QUERY_CHARS} characters` },
        400,
      );
    }

    const rawLimit = c.req.query("limit");
    let limit = DEFAULT_LIMIT;
    if (rawLimit !== undefined) {
      const trimmed = rawLimit.trim();
      if (!/^\d+$/.test(trimmed)) {
        return c.json({ error: "limit must be a positive integer" }, 400);
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return c.json({ error: "limit must be a positive integer" }, 400);
      }
      limit = Math.min(parsed, MAX_LIMIT);
    }

    if (!rawQuery) {
      return c.json({
        channels: [],
        files: [],
        routines: [],
        memories: [],
      });
    }

    const actorId = c.var.actor.id;
    const [channels, files, routines, memories] = await Promise.all([
      searchChannels(deps.database, actorId, rawQuery, limit),
      searchFiles(deps.database, actorId, rawQuery, limit),
      searchRoutines(deps.database, actorId, rawQuery, limit),
      searchMemories(deps.database, actorId, rawQuery, limit),
    ]);

    return c.json({
      channels,
      files,
      routines,
      memories,
    });
  });

  return routes;
}
