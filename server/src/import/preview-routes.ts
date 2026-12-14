/**
 * The import screen's two routes: `POST /api/imports/preview` and `POST /api/imports/apply`.
 *
 * THE PACKAGE IS STAGED, NOT UPLOADED. The person's computer (or the VPS script) leaves a
 * `turno.bundle` under `<TURNO_IMPORT_STAGING_DIR>/<id>/` and sends only `{ source: { kind:
 * "staged", id } }`. A path never comes from the client; `staging.ts` validates the id against the
 * folder and resolves it with `realpath`.
 *
 * THE PREVIEW IS A SUMMARY, NOT THE PLAN. The live data has ~120 thousand messages; returning one
 * item per message made a ~26 MB answer the screen never used. The preview returns the counts, the
 * secret count, the window and at most 200 excluded conversations, paged by `after`.
 *
 * APPLY IS ADMIN-ONLY. It re-plans from the same staged package, drops the conversations the person
 * unchecked (`exclude`, the ids of the excluded list), and writes in one transaction. A second
 * apply updates or leaves the same rows; it never duplicates.
 */

import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { BundleError, type ImportBundle } from "./bundle";
import { acquireImportLock, releaseImportLock } from "./lock";
import { applyBundle } from "./plan";
import { type ImportPreview, previewBundle } from "./preview";
import {
  deleteStagedBundle,
  importMaxBytes,
  importStagingDir,
  readStagedBundle,
} from "./staging";

/** The body is only the source and the optional exclude list; the package is on disk. */
const BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const EXCLUDED_PAGE = 200;
const MAX_EXCLUDE = 10_000;
const MAX_EXCLUDE_ID = 200;

type ImportSource = { kind: "staged"; id: string };

type Summary = {
  counts: {
    agents: number;
    skills: number;
    routines: number;
    memories: number;
    conversations: number;
    messages: number;
  };
  secretsRemoved: number;
  window: { days: number; since: string | null };
  excludedConversations: Array<{
    id: string;
    title: string;
    agentName: string | null;
    messages: number;
    reason: string;
  }>;
  excludedTotal: number;
  nextAfter: number | null;
  /** Models/backups the package named that Turno cannot offer; the screen asks to reconnect or choose. */
  warnings: Array<{
    key: string;
    label: string;
    code: string;
    message: string;
  }>;
};

function sourceOf(body: unknown): ImportSource | null {
  if (!body || typeof body !== "object") return null;
  const source = (body as { source?: unknown }).source;
  if (!source || typeof source !== "object") return null;
  const { kind, id } = source as { kind?: unknown; id?: unknown };
  if (kind !== "staged" || typeof id !== "string" || id.length === 0)
    return null;
  return { kind, id };
}

function excludeOf(value: unknown): Set<string> | null {
  if (value === undefined) return new Set();
  if (!Array.isArray(value) || value.length > MAX_EXCLUDE) return null;
  const out = new Set<string>();
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      entry.length === 0 ||
      entry.length > MAX_EXCLUDE_ID
    )
      return null;
    out.add(entry);
  }
  return out;
}

function afterOf(value: string | undefined): number | null {
  const raw = value ?? "0";
  if (!/^\d+$/.test(raw)) return null;
  const after = Number(raw);
  return Number.isSafeInteger(after) ? after : null;
}

function countOf(plan: ImportPreview, type: string): number {
  return plan.byType.find((row) => row.type === type)?.found ?? 0;
}

/**
 * The screen-facing shape. `counts` are what the package has for the non-history types and what
 * the window keeps for conversations and messages; the excluded list explains the difference.
 */
function summaryOf(plan: ImportPreview, after: number): Summary {
  const total = plan.history.excluded.conversations;
  const page = plan.history.excludedConversations
    .slice(after, after + EXCLUDED_PAGE)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      agentName: entry.agentName,
      messages: entry.messages,
      reason: entry.code,
    }));
  return {
    counts: {
      agents: countOf(plan, "agent"),
      skills: countOf(plan, "skill"),
      routines: countOf(plan, "routine"),
      memories: countOf(plan, "memory"),
      conversations: plan.history.included.conversations,
      messages: plan.history.included.messages,
    },
    secretsRemoved: plan.secretsRemoved,
    window: { days: plan.history.days, since: plan.history.cutoff },
    excludedConversations: page,
    excludedTotal: total,
    nextAfter: after + page.length < total ? after + page.length : null,
    warnings: plan.skipped
      .filter(
        (entry) =>
          entry.code === "model_not_in_catalog" ||
          entry.code === "backup_model_not_in_catalog",
      )
      .map((entry) => ({
        key: entry.key,
        label: entry.label,
        code: entry.code,
        message: entry.reason,
      })),
  };
}

function loadFailure(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
) {
  if (error instanceof BundleError) {
    const status =
      error.code === "source_unavailable"
        ? 409
        : error.code === "too_large"
          ? 413
          : 400;
    return context.json(
      { code: `import.${error.code}`, message: error.message },
      status,
    );
  }
  return context.json(
    { code: "import.invalid", message: "Não foi possível ler o pacote." },
    400,
  );
}

export function createImportRoutes(deps: {
  database: Database;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** Tests inject a temp folder; production reads `TURNO_IMPORT_STAGING_DIR`. */
  stagingDir?: string;
  /** Tests inject a small ceiling; production reads `TURNO_IMPORT_MAX_BYTES`. */
  stagingMaxBytes?: number;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.use("*", deps.requireUser);
  routes.use(
    "*",
    bodyLimit({
      maxSize: BODY_LIMIT_BYTES,
      onError: (context) =>
        context.json(
          {
            code: "import.too_large",
            maxBytes: BODY_LIMIT_BYTES,
            message: "O pedido é grande demais para a importação.",
          },
          413,
        ),
    }),
  );
  routes.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });

  const stagingDir = () => deps.stagingDir ?? importStagingDir();
  const load = (source: ImportSource) =>
    readStagedBundle(
      source.id,
      stagingDir(),
      deps.stagingMaxBytes ?? importMaxBytes(),
    );

  routes.post("/preview", async (context) => {
    if (context.var.actor.role !== "admin")
      return context.json(
        {
          code: "import.forbidden",
          message: "Só um administrador pode simular a importação.",
        },
        403,
      );
    const body = await context.req.json().catch(() => undefined);
    const source = sourceOf(body);
    if (!source)
      return context.json(
        {
          code: "import.invalid_source",
          message:
            'Envie { source: { kind: "staged", id } } com o id da importação.',
        },
        400,
      );
    const after = afterOf(context.req.query("after"));
    if (after === null)
      return context.json(
        { code: "import.invalid", message: "after precisa ser um número." },
        400,
      );

    let bundle: ImportBundle;
    try {
      bundle = await load(source);
    } catch (error) {
      return loadFailure(context, error);
    }
    const preview = await previewBundle(
      deps.database,
      context.var.actor,
      bundle,
    );
    return context.json(summaryOf(preview.plan, after));
  });

  routes.post("/apply", async (context) => {
    const body = await context.req.json().catch(() => undefined);
    const source = sourceOf(body);
    if (!source)
      return context.json(
        {
          code: "import.invalid_source",
          message:
            'Envie { source: { kind: "staged", id } } com o id da importação.',
        },
        400,
      );
    if (context.var.actor.role !== "admin")
      return context.json(
        {
          code: "import.forbidden",
          message: "Só um administrador pode importar.",
        },
        403,
      );
    const exclude = excludeOf((body as { exclude?: unknown }).exclude);
    if (!exclude)
      return context.json(
        {
          code: "import.invalid",
          message: "exclude precisa ser uma lista de ids de conversa.",
        },
        400,
      );
    if (!(await acquireImportLock(deps.database, context.var.actor.id)))
      return context.json(
        {
          code: "import.in_progress",
          message: "Já existe uma importação sua em andamento.",
        },
        409,
      );

    try {
      const bundle = await load(source);
      const kept = {
        ...bundle,
        channels: bundle.channels.filter(
          (channel) => !exclude.has(channel.key),
        ),
      };
      const preview = await previewBundle(
        deps.database,
        context.var.actor,
        kept,
      );
      if (!preview.plan.items.some((item) => item.action !== "skip"))
        return context.json(
          {
            code: "import.nothing_to_import",
            message: "Não há nada para importar neste pacote.",
          },
          422,
        );
      const applied = await applyBundle(
        deps.database,
        context.var.actor,
        preview.bundle,
        preview.plan,
      );
      let packageRemoved = false;
      try {
        packageRemoved = await deleteStagedBundle(source.id, stagingDir());
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "import.staged_delete_failed",
            id: source.id,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      const summary = summaryOf(preview.plan, 0);
      return context.json({
        applied: true,
        counts: summary.counts,
        created: applied.created,
        updated: applied.updated,
        unchanged: applied.unchanged,
        secretsRemoved: preview.plan.secretsRemoved,
        window: summary.window,
        packageRemoved,
      });
    } catch (error) {
      if (error instanceof BundleError) return loadFailure(context, error);
      return context.json(
        {
          code: "import.partial",
          message:
            "A importação parou. O que já entrou está salvo; repetir continua sem duplicar.",
        },
        500,
      );
    } finally {
      await releaseImportLock(deps.database, context.var.actor.id);
    }
  });

  return routes;
}
