import { ActorRefusal } from "./actor-refusal";
import { DEV_ACTOR } from "./auth/dev-actor";
import type { OpenBotRole } from "./auth/roles";
import type { InstallConfig, SingleUserAccess } from "./config";
import type { IdentifyActor, IdentifyUser } from "./copilot";
import { installRefusal } from "./install-token";
import {
  RECORDER_BEARER_PREFIX,
  type RecorderResolver,
} from "./recorder/guard";
import { isTrajectoryConnectPath } from "./recorder/trajectory-gate";
import { requestSurface, trustedRemoteActor } from "./remote/surface";

type RequestActor = { id: string; name: string; role: OpenBotRole };

type SessionLike = {
  user: {
    id: string;
    email?: string | null;
    name?: string | null;
    role?: OpenBotRole | null;
  };
};

/**
 * The authorization projection's answer for an unauthenticated request: a person who owns nothing
 * rather than an error, so the runtime can still describe itself, `/info` reports the licence and
 * the public roster, which is what a deployment check reads to tell "the licence is invalid" apart
 * from "chat is silently broken". It grants nothing: this actor matches no private profile and is
 * not an administrator, and a run still fails in `identifyUser`, which has no anonymous case
 * because a thread must belong to somebody.
 */
const ANONYMOUS_ACTOR = { id: "", role: "user" } as const;

/** The name the runtime is given: never blank, because its `resolveUser` refuses a blank name. */
export function actorName(user: {
  id: string;
  name?: string | null;
  email?: string | null;
}): string {
  return user.name?.trim() || user.email || user.id;
}

/**
 * Who is asking, for a CopilotKit request.
 *
 * One resolver, because a run has two questions to answer about the same person: whose threads and
 * memory these are, and which coworkers they may run. Answering them from different places is how
 * one person ends up running another's private coworker, or reading their thread.
 */
export function createRequestActor(deps: {
  singleUser: boolean;
  /** The single-user decision, so this resolver applies the install gate itself. */
  singleUserAccess?: SingleUserAccess;
  /** The app's installation secret; absent on a host development server. */
  install?: InstallConfig;
  resolveRecorder?: RecorderResolver;
  /**
   * The person an app's `oba_` access token belongs to, on the two paths the contract lets such a
   * token reach: the chat runtime and the relayed gateway socket. Absent leaves the app-token
   * branch closed, as on a deployment with no app sign-in at all.
   */
  resolveOAuth?: (request: Request) => Promise<RequestActor | null>;
  getSession(headers: Headers): Promise<SessionLike | null | undefined>;
  rolesForUser(userId: string): Promise<OpenBotRole[]>;
}): {
  resolveRequestActor(request: Request): Promise<RequestActor>;
  identifyUser: IdentifyUser;
  identifyActor: IdentifyActor;
} {
  async function resolveRequestActor(request: Request): Promise<RequestActor> {
    /*
     * The remote surface (#302): the bridge gate on 3002 already proved the person and the device
     * and signed the actor into the request. A remote request without that actor is refused; it
     * never falls through to the local administrator or the cookie session.
     */
    const remote = trustedRemoteActor(request);
    if (remote)
      return {
        id: remote.id,
        name: remote.name ?? remote.email ?? remote.id,
        role: remote.role,
      };
    if (requestSurface(request) === "remote")
      throw new ActorRefusal(
        401,
        "Pair this phone with your computer, and approve it there, before using Turno.",
      );
    /*
     * An app's access token, before the cookie: a request that carries one is asking to be that
     * person, and the provider decides whether the token's scopes let it reach this path. The
     * relayed gateway socket arrives here too, because a WebSocket upgrade never passes through
     * Hono's middleware.
     */
    if (
      deps.resolveOAuth &&
      /^Bearer\s+oba_/i.test(request.headers.get("authorization") ?? "")
    ) {
      const actor = await deps.resolveOAuth(request);
      if (!actor)
        throw new ActorRefusal(
          401,
          "A CopilotKit run requires a signed-in user.",
        );
      return actor;
    }
    // A Recorder token is answered only on the capture pass, in every auth mode: it can never run a Bot.
    if (
      request.headers.get("authorization")?.startsWith(RECORDER_BEARER_PREFIX)
    ) {
      if (
        deps.resolveRecorder &&
        isTrajectoryConnectPath(new URL(request.url).pathname)
      ) {
        const resolution = await deps.resolveRecorder(request);
        if (resolution && "actor" in resolution) {
          const { actor } = resolution;
          return { id: actor.id, name: actorName(actor), role: actor.role };
        }
      }
      throw new ActorRefusal(
        401,
        "A CopilotKit run requires a signed-in user.",
      );
    }
    if (deps.singleUser) {
      /*
       * THE SAME GATE, HERE TOO (#425 review). This resolver is called by the runtime and by the
       * WebSocket upgrades, some of them after the Hono middleware and some without it; leaving
       * the DEV_ACTOR fallback open here would keep an unauthenticated loopback request an
       * administrator if a future caller forgot the door in front. The header or cookie is the
       * app; no credential is a refusal, not an actor.
       */
      const refused = installRefusal(
        deps.singleUserAccess,
        deps.install,
        request,
      );
      if (refused) throw new ActorRefusal(403, refused);
      return { id: DEV_ACTOR.id, name: DEV_ACTOR.email, role: DEV_ACTOR.role };
    }
    const session = await deps.getSession(request.headers);
    const user = session?.user;
    if (!user) {
      throw new ActorRefusal(
        401,
        "A CopilotKit run requires a signed-in user.",
      );
    }
    const roles = user.role ? [user.role] : await deps.rolesForUser(user.id);
    if (!roles.includes("admin") && !roles.includes("user")) {
      throw new ActorRefusal(
        403,
        "A CopilotKit run requires an authorized user.",
      );
    }
    return {
      id: user.id,
      name: actorName(user),
      role: roles.includes("admin") ? "admin" : "user",
    };
  }

  /** The Intelligence projection of {@link resolveRequestActor}: threads are scoped to this person. */
  const identifyUser: IdentifyUser = async (request) => {
    const { id, name } = await resolveRequestActor(request);
    return { id, name };
  };

  const identifyActor: IdentifyActor = async (request) => {
    try {
      const { id, role } = await resolveRequestActor(request);
      return { id, role };
    } catch {
      return ANONYMOUS_ACTOR;
    }
  };

  return { resolveRequestActor, identifyUser, identifyActor };
}
