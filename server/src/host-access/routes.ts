import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { type Context, Hono } from "hono";
import { sameToken } from "../agents/callback-token";
import type { BotAccessCheck } from "../agents/profile-policy";
import { type AuditStore, PERSON_INITIATOR, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { LONG_POLL_HEADER, longPollWaitMs } from "../long-poll";
import { type HostAccessBroker, HostAccessRefusedError } from "./broker";
import {
  DESKTOP_TOKEN_TTL_MS,
  mintDesktopToken,
  validDesktopId,
  verifyDesktopToken,
} from "./desktop-token";
import { isGithubRemoteUrl } from "./destructive";
import { resolveHostPath } from "./paths";
import { type FolderGrantPolicy, folderGrantRefusal } from "./policy";
import type { HostAccessRegistry } from "./registry";
import {
  asHostAccessDesktopResult,
  asHostAccessFeatures,
  asHostAccessHeldGrants,
  HOST_ACCESS_DESKTOP_LEASE_MS,
  type HostAccessRouteStatus,
} from "./schema";

/**
 * Said when a folder is asked for and no desktop can answer. Refused at once: queued, the request
 * waited for the operation's ten minutes and then failed with the broker's expiry message.
 */
export const NO_DESKTOP_HOST =
  "Only Turno Desktop can open folders on this computer. This Turno isn't running in it.";
export const DESKTOP_HOST_OFFLINE =
  "The desktop app is offline. Open it, then choose the folder again.";

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization") ?? "";
  const [scheme, token] = value.split(/\s+/, 2);
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

function desktopAuthorized(request: Request, token: string) {
  const given = bearerToken(request);
  return !!given && given.length === token.length && sameToken(given, token);
}

/**
 * The desktop's `read_file` answer, split into the header it always writes and the text (#664).
 *
 * The host tool's own answer is a string with `[file: N lines, B bytes]` or
 * `[lines S-E of N]` in front. The preview wants the metadata for the line numbers and the read
 * range, and the screen does not need to parse the desktop's wording.
 */
type HostPreview = {
  status: "ok";
  text: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  bytes?: number;
  truncated?: boolean;
};

const FILE_HEADER = /^\[file: (\d+) lines, (\d+) bytes\]\n/;
const RANGE_HEADER = /^\[lines (\d+)-(\d+) of (\d+)\]\n/;

function readPreview(result: unknown): HostPreview {
  let text = "";
  if (typeof result === "string") text = result;
  else if (
    result !== null &&
    typeof result === "object" &&
    typeof (result as { output?: unknown }).output === "string"
  )
    text = (result as { output: string }).output;
  else text = JSON.stringify(result ?? "");

  const range = RANGE_HEADER.exec(text);
  if (range) {
    const startLine = Number(range[1]);
    const endLine = Number(range[2]);
    const totalLines = Number(range[3]);
    return {
      status: "ok",
      text: text.slice(range[0].length),
      startLine,
      endLine,
      totalLines,
    };
  }
  const file = FILE_HEADER.exec(text);
  if (file) {
    const body = text.slice(file[0].length);
    return {
      status: "ok",
      text: body,
      totalLines: Number(file[1]),
      bytes: Number(file[2]),
      truncated: body.includes("[... truncated:"),
    };
  }
  return { status: "ok", text };
}

/** A grant the #665 server may report as suspended; absent until that lands. */
function suspended(grant: unknown): boolean {
  return (
    typeof grant === "object" &&
    grant !== null &&
    (grant as { suspended?: unknown }).suspended === true
  );
}

/**
 * A person giving a Bot a folder, taking one away, or stopping folder access, on the trail with the
 * Bot (`bot`, which Activity's Bot column and its Bot filter read) and the folder by the name the
 * Computer page shows it under. Never the folder's path, which the desktop keeps to itself.
 */
async function audit(
  auditStore: AuditStore | undefined,
  input: {
    actorUserId: string;
    targetId?: string;
    change: string;
    bot?: string;
    folder?: string;
    folders?: string[];
  },
) {
  if (!auditStore) return;
  const { actorUserId, targetId, ...payload } = input;
  await recordAuditEvent(auditStore, {
    eventType: "configuration.changed",
    targetType: "host_access",
    ...(targetId ? { targetId } : {}),
    actorUserId,
    payload,
  });
}

export function createHostAccessRoutes(options: {
  broker: HostAccessBroker;
  desktopToken?: string;
  /**
   * The signing key for a member's desktop token (#551). Absent, only the installation token works,
   * which is the personal/local case; a company server passes its key so `desktop/session` exists.
   */
  desktopSessionSecret?: string;
  /** The durable record the admin reads. Absent in a deployment/screen that has no registry. */
  registry?: HostAccessRegistry;
  /**
   * The person's live TurnoGit token, the same refreshed read the computer's `gh` uses (#570).
   * Absent, the token door answers "not connected" and a command runs as it did before.
   */
  githubTokenFor?: (userId: string) => Promise<{ accessToken: string }>;
  /** Whether this member may give a new folder; absent reads open (personal and tests). */
  folderGrantPolicy?: (actorId: string) => Promise<FolderGrantPolicy>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  canUseBot: BotAccessCheck;
  /**
   * The person behind an `actorId`, as the People store knows them, or null (#426 review).
   *
   * THE DESKTOP'S TOKEN IS THE INSTALLATION'S, not a person's: what it presents on the restore route
   * is a claim, and this server has to place it. A grant names the person who approved a folder, so
   * restoring one for somebody who no longer exists, or who was removed, would reopen a folder for
   * an identity this deployment does not have any more.
   */
  personOf?: (userId: string) => Promise<{
    role: "admin" | "user";
    revoked: boolean;
  } | null>;
  auditStore?: AuditStore;
  botName?: (
    botId: string,
    actor: AppVariables["actor"],
  ) => Promise<string | null>;
  /**
   * A desktop reopened: end the host approvals that were still waiting before it started (#577).
   * The grant ids are the folders that desktop holds, so only their cards are touched; a member's
   * token also scopes the rows to that member. Absent, nothing is expired.
   */
  expireApprovals?: (
    grantIds: readonly string[],
    before: Date,
    actorId?: string,
  ) => Promise<number>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const { broker, requireUser, canUseBot, auditStore } = options;

  const requireDesktop: MiddlewareHandler = async (context, next) => {
    /*
     * TWO KINDS OF WORKER. The installation token is the desktop that runs this server (personal,
     * or a self-hosted one); a member token is a desktop that signed in to a company server and is
     * bound to one person. A member token wins only when the installation token is not the one
     * offered, so a local worker keeps working unchanged.
     */
    if (
      options.desktopToken &&
      desktopAuthorized(context.req.raw, options.desktopToken)
    ) {
      await next();
      return;
    }
    const given = bearerToken(context.req.raw);
    const claims =
      given && options.desktopSessionSecret
        ? verifyDesktopToken(given, options.desktopSessionSecret)
        : null;
    if (claims) {
      context.set("desktopActor", claims.actorId);
      context.set("desktopId", claims.desktopId);
      await next();
      return;
    }
    if (!options.desktopToken && !options.desktopSessionSecret)
      return context.json(
        { error: "Desktop host access is not configured." },
        503,
      );
    return context.json(
      { error: "Desktop host access authentication failed." },
      401,
    );
  };

  /*
   * Mint the short-lived token a member's desktop worker uses. The webview already has the person's
   * session; the worker gets a token bound to that person and to a desktop id, never the
   * installation's shared secret. The desktop keeps it in its vault.
   */
  routes.post("/desktop/session", requireUser, async (context) => {
    const secret = options.desktopSessionSecret;
    if (!secret)
      return context.json(
        { error: "Member desktop sessions are not configured." },
        503,
      );
    const body = (await context.req.json().catch(() => null)) as {
      desktopId?: unknown;
    } | null;
    const offered = body?.desktopId;
    if (offered !== undefined && !validDesktopId(offered))
      return context.json({ error: "desktopId is not valid." }, 400);
    const actor = context.var.actor;
    const desktopId = offered ?? randomUUID();
    const minted = mintDesktopToken({
      actorId: actor.id,
      desktopId,
      secret,
      ttlMs: DESKTOP_TOKEN_TTL_MS,
    });
    return context.json({
      token: minted.token,
      actorId: actor.id,
      desktopId,
      expiresAt: minted.expiresAt,
    });
  });

  /*
   * THE DESKTOP SAYS IT REOPENED (#577).
   *
   * A folder approval survives a restart; an approval that was waiting in it does not. The card the
   * person never answered belongs to a turn that is gone, and the beta.12 real run showed what
   * happens when it survives: a beta.11 card appeared after the update and let an old turn act on a
   * folder with no live grant. The desktop sends when it started and the folders it holds (including
   * ones whose path vanished), and the server ends their pending cards with the sentence the Bot
   * reads if it asks again. The operations those cards were for end too (#601): the native box went
   * with the desktop, so the run waiting on it would say "Working…" for the rest of its ten minutes.
   */
  routes.post("/desktop/opened", requireDesktop, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      startedAt?: unknown;
      grantIds?: unknown;
      features?: unknown;
    } | null;
    const startedAt = body?.startedAt;
    const grantIds = body?.grantIds;
    const features = asHostAccessFeatures(body?.features ?? []);
    if (
      typeof startedAt !== "number" ||
      !Number.isFinite(startedAt) ||
      startedAt <= 0 ||
      !Array.isArray(grantIds) ||
      grantIds.length > 500 ||
      !grantIds.every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 200,
      )
    )
      return context.json(
        { error: "Send when this desktop started and the folders it holds." },
        400,
      );
    if (features === null)
      return context.json({ error: "features is not a valid list." }, 400);
    const expired = options.expireApprovals
      ? await options.expireApprovals(
          grantIds as string[],
          new Date(startedAt),
          context.var.desktopActor,
        )
      : 0;
    /*
     * THE OPERATIONS WAITING FOR THE BOX THAT WENT WITH THE OLD DESKTOP (#601). Read by the run
     * that asked for them, so it ends with the sentence instead of holding the thread until the
     * operation's ten minutes run out. After the approval store, because a gate row is the card
     * the person sees and the operation is what the run waits on: both end, and the one the run
     * is blocked on goes last.
     */
    const ended = broker.openedDesktop({
      startedAt,
      grantIds: grantIds as string[],
      ...(context.var.desktopActor !== undefined
        ? { actorId: context.var.desktopActor }
        : {}),
    });
    return context.json({ expired, ended });
  });

  /*
   * THE FOLDERS THIS SERVER STILL HOLDS, WITH THEIR PATHS (#577).
   *
   * The registry keeps the permission and never the path; the broker's memory is the only place a
   * path lives while the server runs. A desktop that lost its own list — the beta.12 upgrade did,
   * before the list was saved — asks here and adopts what this server still holds, so the person
   * does not have to approve the same folders again. Once the server has restarted there is no path
   * to give, and the desktop's own saved list is the only source.
   */
  routes.get("/desktop/grants", requireDesktop, (context) => {
    const actor = context.var.desktopActor;
    const grants = broker
      .allGrants()
      .filter((grant) => !grant.revoked)
      .filter((grant) => actor === undefined || grant.actorId === actor)
      .map((grant) => ({
        grantId: grant.id,
        botId: grant.botId,
        actorId: grant.actorId,
        displayName: grant.displayName,
        ...(grant.root ? { root: grant.root } : {}),
      }));
    return context.json({ grants });
  });

  /*
   * The poll carries the desktop's `features` on every call (#636/#639/#641): the server may have
   * restarted and lost the /desktop/opened announcement, and the desktop does not reopen. The query
   * form keeps GET; a desktop that prefers a body may POST the same field.
   */
  const poll = async (
    context: Context<{ Variables: AppVariables }>,
    bodyFeatures?: unknown,
  ) => {
    const fromQuery = context.req.query("features");
    // Absent on both means an older desktop: keep whatever /desktop/opened announced.
    const raw =
      bodyFeatures ??
      (fromQuery
        ? fromQuery
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean)
        : undefined);
    const features = raw === undefined ? undefined : asHostAccessFeatures(raw);
    if (features === null)
      return context.json({ error: "features is not a valid list." }, 400);
    const empty = () => ({
      operations: [],
      leaseMs: HOST_ACCESS_DESKTOP_LEASE_MS,
      features: features ?? broker.featuresFor(context.var.desktopActor),
    });
    const waitMs = longPollWaitMs(context.req.query("wait"));
    if (waitMs === null || waitMs === 0) {
      const next = broker.nextDesktopOperation(
        context.var.desktopActor,
        features,
      );
      return context.json(next ?? empty());
    }
    /*
     * HOLD THE ASK (#2663). The native client asks for `?wait=25`; without this the server answered
     * at once and the client had to ask again every second, waking the engine's VM each time. The
     * answer leaves here the moment an operation is queued for this desktop, at the end of the
     * wait, or when the client hangs up. The header says the ask was held, so the client asks
     * again at once instead of backing off from an older server.
     */
    const signal = context.req.raw.signal;
    const deadline = Date.now() + waitMs;
    for (;;) {
      /*
       * BEFORE LEASING (#2663 review, Pixel): a Stop can arrive in the same turn an operation is
       * queued. Leasing it to this poll would leave it held for the 15 s lease and then fail it,
       * though the desktop that stopped is not there to run it. The check is first because
       * `nextDesktopOperation` leases what it answers; an abandoned poll must not take it.
       */
      if (signal.aborted) break;
      const next = broker.nextDesktopOperation(
        context.var.desktopActor,
        features,
      );
      if (next) {
        context.header(LONG_POLL_HEADER, "25");
        return context.json(next);
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      /*
       * Wake at least every five seconds, well inside the server's 15 s desktop lease: asking the
       * queue again renews it, so a held poll never makes this desktop look gone and end the folders
       * it holds.
       */
      await broker.waitForDesktopChange(Math.min(left, 5_000), signal);
    }
    context.header(LONG_POLL_HEADER, "25");
    return context.json(empty());
  };
  routes.get("/desktop/next", requireDesktop, (context) => poll(context));
  routes.post("/desktop/next", requireDesktop, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      features?: unknown;
    } | null;
    return poll(context, body?.features);
  });

  /*
   * THE FOLDERS THE DESKTOP HELD WHILE THIS SERVER WAS RESTARTING (#426).
   *
   * Desktop calls this before anything else once the server answers again, with the grants it kept
   * through the outage. The answer is the ids this server took back; Desktop ends the rest on its
   * side. A restart is not a Stop, and this is what puts a person back where they were without
   * keeping grants anywhere but where they belong — with the desktop that holds them.
   *
   * No audit row per grant: nothing was granted now, and the trail already has the row from when
   * each folder was approved. A restoration that returns a folder to use is audited when it is used.
   */
  routes.post("/desktop/restore", requireDesktop, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      grants?: unknown;
      dropped?: unknown;
    } | null;
    const held = asHostAccessHeldGrants(body);
    if (!held)
      return context.json(
        { error: "Send the folder grants this desktop held." },
        400,
      );
    /*
     * THE FOLDERS THAT NO LONGER EXIST ON THIS COMPUTER (#577). The desktop names them instead of
     * handing them back, and both sides end them: the broker stops serving the grant, and the
     * registry records it as not restored, so Settings does not show a folder that is gone.
     */
    const dropped = Array.isArray(body?.dropped)
      ? body.dropped.filter(
          (entry): entry is { grantId: string; actorId: string } => {
            if (!entry || typeof entry !== "object") return false;
            const { grantId, actorId } = entry as Record<string, unknown>;
            return (
              typeof grantId === "string" &&
              grantId.length > 0 &&
              typeof actorId === "string" &&
              actorId.length > 0
            );
          },
        )
      : [];
    for (const gone of dropped) {
      if (
        context.var.desktopActor !== undefined &&
        gone.actorId !== context.var.desktopActor
      )
        continue;
      broker.revokeGrantAsAdmin(gone.grantId);
      await options.registry?.revoke(
        gone.grantId,
        gone.actorId,
        "not_restored",
      );
    }
    /*
     * THE SERVER CHECKS WHAT IT IS TOLD (#426 review).
     *
     * The host token belongs to the installation, not to a person, so every actor and Bot in this
     * body is a claim. A restored grant reopens a folder for one person and one Bot, and three
     * things have to hold before that is real: the person exists in this deployment and has not
     * been removed, they may use that Bot, and the Bot has not been deleted. Everything else stays
     * ended — the desktop is told by omission and ends its own copy.
     *
     * `canUseBot` already covers a deleted Bot and a Bot belonging to somebody else; `personOf`
     * covers the identity, which the Bot check alone would let through for an administrator.
     */
    // FAIL CLOSED WITHOUT THE PEOPLE STORE: with no way to check whose each grant is, the desktop's
    // claim is not taken and the desktop ends every folder it held. A real server always has it.
    const personOf = options.personOf;
    if (!personOf) return context.json({ restored: [] });
    const desktopActor = context.var.desktopActor;
    const accepted: typeof held = [];
    for (const grant of held) {
      /*
       * A member token says which desktop this is; a grant for somebody else is not this worker's
       * to restore. The installation token (personal/local) has no actor and keeps the old path.
       */
      if (desktopActor !== undefined && grant.actorId !== desktopActor)
        continue;
      if (options.registry && (await options.registry.isRevoked(grant.grantId)))
        continue;
      const person = await personOf(grant.actorId);
      if (!person || person.revoked) {
        await options.registry?.revoke(
          grant.grantId,
          grant.actorId,
          "member_removed",
        );
        continue;
      }
      const actor = {
        id: grant.actorId,
        role: person.role,
      } as AppVariables["actor"];
      if (!(await canUseBot(actor, grant.botId))) {
        await options.registry?.revoke(
          grant.grantId,
          grant.actorId,
          "bot_deleted",
        );
        continue;
      }
      accepted.push(grant);
    }
    const restored = broker.restoreHeldGrants(accepted);
    if (options.registry) {
      const byId = new Map(accepted.map((grant) => [grant.grantId, grant]));
      for (const id of restored) {
        const grant = byId.get(id);
        if (!grant) continue;
        await options.registry.record({
          id: grant.grantId,
          ownerUserId: grant.actorId,
          memberName: grant.actorId,
          botId: grant.botId,
          botName:
            (await options.botName?.(grant.botId, {
              id: grant.actorId,
              role: (await personOf(grant.actorId))?.role ?? "user",
            } as AppVariables["actor"])) ?? grant.botId,
          displayName: grant.displayName,
          writable: false,
        });
      }
      /*
       * THE DESKTOP THAT CAME BACK IS THE TRUTH FOR ITS FOLDERS (#577). Any live row of an actor
       * this desktop speaks for that it did not hand back ended while it was away (a revoke from
       * another tab, a Stop, or a path the server lost across a restart). It is marked
       * `not_restored`, never silently kept: before this, the personal installation token never
       * reconciled, and two beta.12 rows stayed "live" with no desktop holding them.
       */
      const owners = new Set(accepted.map((grant) => grant.actorId));
      if (desktopActor !== undefined) owners.add(desktopActor);
      if (owners.size === 0) {
        /*
         * The installation token has no member and the desktop handed back nothing (#620): with
         * no accepted grants there is no owner to reconcile, so reconcile the whole installation.
         * Any live row this desktop did not hand back ends as `not_restored`.
         */
        await options.registry.reconcileRestored(null, restored);
      } else {
        for (const owner of owners)
          await options.registry.reconcileRestored(owner, restored);
      }
    }
    return context.json({ restored });
  });

  routes.post("/desktop/result", requireDesktop, async (context) => {
    const parsed = asHostAccessDesktopResult(
      await context.req.json().catch(() => null),
    );
    if (!parsed)
      return context.json(
        { error: "Send a valid desktop operation result." },
        400,
      );
    try {
      broker.resolveDesktopOperation(parsed, context.var.desktopActor);
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "That operation could not be answered.",
        },
        403,
      );
    }
    return context.json({ ok: true });
  });

  /*
   * THE PERSON'S GITHUB, FOR ONE APPROVED COMMAND (#570).
   *
   * The Mac's folder sandbox is a container with no link to the person's GitHub. The desktop asks
   * here, naming the operation the person just approved, and writes the answer into a private file
   * that the command's own shell reads into `GH_TOKEN` for that command only. Nothing is written
   * to the folder or logged.
   *
   * WHAT MAKES IT ONE OPERATION'S TOKEN. Only an operation still in the broker's map answers, and
   * an operation is put there after the approval gate passed; `desktopOperationFor` also refuses a
   * settled or expired one, a non-command, and another member's. A member's desktop token carries
   * its actor, so one member's worker cannot name another's run. The installation token is the
   * personal/local case, where there is one person and one computer.
   *
   * The answer is plain text because the desktop writes it straight into a 0600 file, exactly as
   * the computer's wrapper does with the token it receives. A refusal is a short code, never a
   * token-shaped sentence: the desktop composes the person's language from it.
   */
  routes.get(
    "/desktop/operations/:operationId/github-token",
    requireDesktop,
    async (context) => {
      const operation = broker.desktopOperationFor(
        context.req.param("operationId"),
        context.var.desktopActor,
      );
      /*
       * `attached` is the server's own verdict for this command, produced when it was enqueued:
       * `gh`/`git` for github.com and no other network program. `remote` is a git command naming a
       * remote the server cannot see; the desktop resolves it in the approved folder and presents
       * the host, and only github.com may receive the token. A `separate` command is exactly the
       * one whose token would walk out through the other program, so the door refuses it too.
       */
      const remoteHost = context.req.query("remoteHost") ?? "";
      const allowed =
        operation?.kind === "run_command" &&
        (operation.githubAccess === "attached" ||
          (operation.githubAccess === "remote" &&
            remoteHost === "github.com" &&
            isGithubRemoteUrl(`https://${remoteHost}/`)));
      if (!allowed)
        return context.text("github_not_connected", 404, {
          "cache-control": "no-store",
        });

      const tokenFor = options.githubTokenFor;
      let token: { accessToken: string } | null = null;
      if (tokenFor) {
        try {
          token = await tokenFor(operation.actorId);
        } catch {
          token = null;
        }
      }
      if (!token?.accessToken)
        return context.text("github_not_connected", 404, {
          "cache-control": "no-store",
        });

      // Who, which Bot and which approved operation; never the value. The same event the
      // computer's per-run door records, so one filter sees both paths.
      if (auditStore)
        await recordAuditEvent(auditStore, {
          eventType: "github.token.issued",
          targetType: "agent",
          targetId: operation.botId,
          actorUserId: operation.actorId,
          initiator: { kind: "deployment" },
          payload: { operationId: context.req.param("operationId") },
        });

      return new Response(token.accessToken, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    },
  );

  routes.get("/", requireUser, async (context) => {
    const actor = context.var.actor;
    const policy = options.folderGrantPolicy
      ? await options.folderGrantPolicy(actor.id)
      : { allowed: true, reason: null };
    const status = broker.statusFor(actor.id);
    return context.json({
      ...status,
      // A company worker is per member; the local/personal worker is the installation's.
      connected: options.desktopSessionSecret
        ? broker.connectedForActor(actor.id)
        : status.connected,
      desktop: !!options.desktopToken || !!options.desktopSessionSecret,
      policy: {
        canGrantFolders: policy.allowed,
        reason: policy.reason,
        writesAlwaysAsk: true,
      },
    } satisfies HostAccessRouteStatus);
  });

  /*
   * THE PERSON'S OWN READ (#664). The app's file preview is the person looking at a file the agent
   * already read or changed, not the agent acting: no approval card, no dependence on Manual/Auto/
   * Full. The grant is checked here with the same `resolveHostPath` the host tool uses, the desktop
   * checks it again, and the audit names the person as the author. Only `read_file` can take this
   * path.
   */
  routes.post("/preview", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      botId?: unknown;
      grantId?: unknown;
      path?: unknown;
      startLine?: unknown;
      lineCount?: unknown;
    } | null;
    const botId = typeof body?.botId === "string" ? body.botId.trim() : "";
    const path = typeof body?.path === "string" ? body.path.trim() : "";
    const grantId =
      typeof body?.grantId === "string" ? body.grantId.trim() : "";
    if (!botId || !path)
      return context.json(
        { status: "not_granted", error: "botId and path are required." },
        400,
      );
    const startLine =
      body?.startLine === undefined ? undefined : Number(body.startLine);
    const lineCount =
      body?.lineCount === undefined ? undefined : Number(body.lineCount);
    if (
      (startLine !== undefined &&
        (!Number.isInteger(startLine) || startLine < 1)) ||
      (lineCount !== undefined &&
        (!Number.isInteger(lineCount) || lineCount < 1 || lineCount > 2000))
    )
      return context.json(
        { status: "not_granted", error: "The line range is not valid." },
        400,
      );

    const actor = context.var.actor;
    if (!(await canUseBot(actor, botId)))
      return context.json(
        { status: "not_granted", error: "That Bot is not available to you." },
        404,
      );

    const status = broker.statusFor(actor.id);
    const grants = status.grants.filter((grant) => grant.botId === botId);
    if (grantId && suspended(grants.find((grant) => grant.id === grantId)))
      return context.json(
        {
          status: "not_granted",
          error: "This folder is no longer shared with this agent.",
        },
        403,
      );
    let resolved: ReturnType<typeof resolveHostPath>;
    try {
      resolved = resolveHostPath({
        grants,
        path,
        ...(grantId ? { grantId } : {}),
        required: true,
      });
    } catch (error) {
      return context.json(
        {
          status: "not_granted",
          error:
            error instanceof Error
              ? error.message
              : "That path is not in a folder this agent can use.",
        },
        error instanceof HostAccessRefusedError ? 403 : 500,
      );
    }
    const grant = grants.find((candidate) => candidate.id === resolved.grantId);
    if (!grant || grant.revoked || suspended(grant))
      return context.json(
        {
          status: "not_granted",
          error: "This folder is no longer shared with this agent.",
        },
        403,
      );
    if (!status.connected)
      return context.json(
        { status: "unavailable", error: DESKTOP_HOST_OFFLINE },
        503,
      );

    const record = async (outcome: "allowed" | "refused", reason?: string) => {
      if (!auditStore) return;
      await recordAuditEvent(auditStore, {
        eventType:
          outcome === "allowed"
            ? "computer.action_allowed"
            : "computer.action_refused",
        targetType: "host_access",
        targetId: resolved.grantId,
        actorUserId: actor.id,
        initiator: PERSON_INITIATOR,
        payload: {
          action: "host/read_file",
          bot: botId,
          actor: actor.id,
          grant: resolved.grantId,
          folder: grant.displayName,
          file: resolved.relativePath,
          preview: true,
          ...(reason ? { reason: reason.slice(0, 240) } : {}),
        },
      });
    };

    try {
      const result = await broker.callHost(
        {
          kind: "read_file",
          botId,
          actorId: actor.id,
          grantId: resolved.grantId,
          relativePath: resolved.relativePath,
          ...(startLine !== undefined ? { startLine } : {}),
          ...(lineCount !== undefined ? { lineCount } : {}),
          personRead: true,
        },
        {},
      );
      await record("allowed");
      return context.json({
        ...readPreview(result),
        grantId: resolved.grantId,
        relativePath: resolved.relativePath,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The file could not be read.";
      await record("refused", message);
      if (/not a file|no such file|not found|does not exist/i.test(message))
        return context.json(
          {
            status: "not_found",
            error: message,
            relativePath: resolved.relativePath,
          },
          404,
        );
      if (/utf-8/i.test(message))
        return context.json({ status: "binary", error: message }, 200);
      if (error instanceof HostAccessRefusedError)
        return context.json(
          {
            status: "not_granted",
            error: message,
            relativePath: resolved.relativePath,
          },
          403,
        );
      return context.json({ status: "unavailable", error: message }, 503);
    }
  });

  routes.post("/grants", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      botId?: unknown;
    } | null;
    // Whitespace-only is truthy and would pass to `canUseBot` (404) and the broker naming
    // nothing. Trimmed non-empty here, so malformed reads as malformed.
    const botId = typeof body?.botId === "string" ? body.botId.trim() : "";
    if (!botId) {
      return context.json({ error: "botId is required." }, 400);
    }
    const actor = context.var.actor;
    if (!(await canUseBot(actor, botId))) {
      return context.json({ error: "That Bot is not available to you." }, 404);
    }
    if (!options.desktopToken && !options.desktopSessionSecret)
      return context.json({ error: NO_DESKTOP_HOST }, 409);
    const connected = options.desktopSessionSecret
      ? broker.connectedForActor(actor.id)
      : broker.statusFor(actor.id).connected;
    if (!connected) return context.json({ error: DESKTOP_HOST_OFFLINE }, 409);
    const policy = options.folderGrantPolicy
      ? await options.folderGrantPolicy(actor.id)
      : { allowed: true, reason: null };
    if (!policy.allowed)
      return context.json(
        { error: folderGrantRefusal(policy.reason ?? "unavailable") },
        403,
      );
    try {
      const botName = (await options.botName?.(botId, actor)) ?? botId;
      const grant = await broker.requestFolderGrant({
        botId,
        botName,
        actorId: actor.id,
      });
      /*
       * The admin may have turned the switch off while the person was choosing. The grant the
       * desktop just returned is ended and never recorded: a company rule that changed mid-chooser
       * is still the rule when the answer arrives.
       */
      const after = options.folderGrantPolicy
        ? await options.folderGrantPolicy(actor.id)
        : { allowed: true, reason: null };
      if (!after.allowed) {
        broker.revokeGrant(grant.id, actor.id);
        return context.json(
          { error: folderGrantRefusal(after.reason ?? "unavailable") },
          403,
        );
      }
      await options.registry?.record({
        id: grant.id,
        ownerUserId: actor.id,
        memberName: actor.name?.trim() || actor.email,
        botId,
        botName,
        displayName: grant.displayName,
        writable: false,
      });
      await audit(auditStore, {
        actorUserId: actor.id,
        targetId: grant.id,
        change: "host_folder_granted",
        bot: botId,
        folder: grant.displayName,
      });
      return context.json({ grant });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The folder was not granted.";
      return context.json(
        { error: message },
        error instanceof HostAccessRefusedError ? 409 : 500,
      );
    }
  });

  routes.delete("/grants/:id", requireUser, async (context) => {
    const actor = context.var.actor;
    // The catch below maps every error to 404, so a malformed id would read as "not found"
    // instead of malformed. Checked here, before the broker or audit row.
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A grant id is required." }, 400);
    }
    try {
      const grant = broker.revokeGrant(id, actor.id);
      await options.registry?.revoke(id, actor.id);
      await audit(auditStore, {
        actorUserId: actor.id,
        targetId: id,
        change: "host_folder_revoked",
        bot: grant.botId,
        folder: grant.displayName,
      });
      return context.json({ ok: true });
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "The folder grant could not be revoked.",
        },
        404,
      );
    }
  });

  routes.post("/stop", requireUser, async (context) => {
    const actor = context.var.actor;
    // The folders this ends, read before the broker marks them ended.
    const open = broker
      .statusFor(actor.id)
      .grants.filter((grant) => !grant.revoked);
    broker.stop(actor.id);
    await options.registry?.stop(actor.id, actor.id);
    const bots = new Set(open.map((grant) => grant.botId));
    await audit(auditStore, {
      actorUserId: actor.id,
      change: "host_access_stopped",
      ...(bots.size === 1 ? { bot: [...bots][0] } : {}),
      folders: open.map((grant) => grant.displayName),
    });
    return context.json({ ok: true });
  });

  return routes;
}
