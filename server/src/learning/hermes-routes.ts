/**
 * The person's view of what a Bot learned through its Hermes profile: the skills it suggests (held
 * until approved) and the memories it keeps (shown, editable, deletable).
 *
 * Every route first asks the agent profile store whether the caller may reach this Bot, the same
 * question the roster asks. A Bot the caller may not reach answers 404, and no profile path is read.
 *
 * Memories have stable ids (learning/memory-identity.ts). When the memory layer is wired, an edit or a
 * delete takes the Bot's profile lock, refuses while a run holds it, and checks the hash the person saw
 * (`expectedHash`): a memory that changed since is a 409, not a silent write to the wrong entry.
 */
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentActor, AgentProfile } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import {
  deleteMemory,
  editMemory,
  listMemories,
  MemoryError,
} from "./hermes-memory";
import {
  approveSkill,
  listSkillSuggestions,
  rejectSkill,
  SkillError,
} from "./hermes-skills";
import { hashEntry } from "./memory-identity";
import type {
  MemoryWriteResult,
  ProfileEntry,
  RunLearning,
} from "./run-learning";

type C = Context<{ Variables: AppVariables }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The memory the person named is not in the profile any more. */
class MemoryMissing extends Error {}
/** The memory changed since the person read it. */
class MemoryChanged extends Error {}

export function createHermesLearningRoutes(options: {
  profiles: {
    get(actor: AgentActor, agentId: string): Promise<AgentProfile | null>;
  };
  /** The profile folder one Bot's Hermes writes to. */
  profileDirFor(agentId: string): string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /**
   * Stable memory ids and the profile lock. Absent, memories behave as they did before: the id is
   * `file#index` and no run is checked. The app always wires it.
   */
  memories?: RunLearning["memories"];
  /**
   * Records the `skill.created` line after an approval. Absent, approval still moves the skill; only
   * the chat event is missing, the same degraded shape as a failed feed write.
   */
  skills?: Pick<RunLearning, "recordSkillCreated">;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /** The profile folder, if the caller may reach the Bot; otherwise the route has answered. */
  const reachable = async (context: C): Promise<string | Response> => {
    const agentId = context.req.param("agentId") ?? "";
    if (!agentId.trim())
      return context.json({ error: "A Bot id is required." }, 400);
    const agent = await options.profiles.get(context.var.actor, agentId);
    if (!agent) return context.json({ error: "Couldn't find that Bot." }, 404);
    return options.profileDirFor(agentId);
  };

  const answer = (context: C, error: unknown) => {
    if (error instanceof SkillError || error instanceof MemoryError)
      return context.json({ error: error.message }, 400);
    if (error instanceof MemoryMissing)
      return context.json(
        { error: error.message, code: "memory_missing" },
        404,
      );
    if (error instanceof MemoryChanged)
      return context.json(
        { error: error.message, code: "memory_changed" },
        409,
      );
    throw error;
  };

  /** A memory write refused by the run that holds the profile. */
  const busy = (
    context: C,
    result: Extract<MemoryWriteResult<unknown>, { ok: false }>,
  ) =>
    result.code === "waiting_for_approval"
      ? context.json(
          {
            error:
              "The agent is waiting for your approval in another conversation.",
            code: "waiting_for_approval",
            threadId: result.threadId,
          },
          409,
        )
      : context.json(
          {
            error: "The agent is working. Try again in a moment.",
            code: "agent_busy",
          },
          409,
        );

  /** The entry the person named, by its stable id; checks the hash they saw when one is given. */
  const resolve = async (
    memories: NonNullable<typeof options.memories>,
    agentId: string,
    dir: string,
    id: string,
    expectedHash: string | undefined,
  ): Promise<ProfileEntry> => {
    const entries = await memories.entries(agentId, dir, true);
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) throw new MemoryMissing("That memory entry no longer exists.");
    if (expectedHash !== undefined && expectedHash !== entry.hash)
      throw new MemoryChanged(
        "That memory changed since you read it. Reload and try again.",
      );
    return entry;
  };

  routes.get(
    "/:agentId/skills/suggestions",
    options.requireUser,
    async (context) => {
      const dir = await reachable(context);
      if (dir instanceof Response) return dir;
      return context.json({ suggestions: await listSkillSuggestions(dir) });
    },
  );

  /** Approving puts the skill back where the Bot loads it, if it is still what was shown. */
  routes.post(
    "/:agentId/skills/approve",
    options.requireUser,
    async (context) => {
      const dir = await reachable(context);
      if (dir instanceof Response) return dir;
      const body = (await context.req.json().catch(() => null)) as {
        key?: unknown;
        hash?: unknown;
      } | null;
      if (typeof body?.key !== "string" || typeof body.hash !== "string")
        return context.json(
          { error: "A skill key and the shown hash are required." },
          400,
        );
      try {
        await approveSkill(dir, body.key, body.hash);
      } catch (error) {
        return answer(context, error);
      }
      await options.skills?.recordSkillCreated({
        botId: context.req.param("agentId") ?? "",
        key: body.key,
        hash: body.hash,
      });
      return context.json({ approved: body.key });
    },
  );

  routes.post(
    "/:agentId/skills/reject",
    options.requireUser,
    async (context) => {
      const dir = await reachable(context);
      if (dir instanceof Response) return dir;
      const body = (await context.req.json().catch(() => null)) as {
        key?: unknown;
      } | null;
      if (typeof body?.key !== "string")
        return context.json({ error: "A skill key is required." }, 400);
      try {
        await rejectSkill(dir, body.key);
      } catch (error) {
        return answer(context, error);
      }
      return context.json({ rejected: body.key });
    },
  );

  routes.get("/:agentId/memories", options.requireUser, async (context) => {
    const dir = await reachable(context);
    if (dir instanceof Response) return dir;
    const agentId = context.req.param("agentId") ?? "";
    const memories = options.memories;
    if (!memories) return context.json({ memories: await listMemories(dir) });
    // Reading may give new entries their ids, which is a write: take the lock when it is free. While
    // a run holds the profile, the ids are shown but not kept, and the next free read keeps them.
    const locked = await memories.locked(agentId, (profileDir) =>
      memories.entries(agentId, profileDir, true),
    );
    const entries = locked.ok
      ? locked.value
      : await memories.entries(agentId, dir, false);
    return context.json({
      memories: entries.map((entry) => ({
        id: entry.id,
        file: entry.file,
        text: entry.text,
        hash: entry.hash,
        legacyId: entry.legacyId,
      })),
    });
  });

  routes.post(
    "/:agentId/memories/edit",
    options.requireUser,
    async (context) => {
      const dir = await reachable(context);
      if (dir instanceof Response) return dir;
      const body = (await context.req.json().catch(() => null)) as {
        id?: unknown;
        text?: unknown;
        expectedHash?: unknown;
      } | null;
      if (typeof body?.id !== "string" || typeof body.text !== "string")
        return context.json(
          { error: "A memory id and its text are required." },
          400,
        );
      const expectedHash =
        typeof body.expectedHash === "string" ? body.expectedHash : undefined;
      const memories = options.memories;
      if (!memories) {
        try {
          return context.json({
            memory: await editMemory(dir, body.id, body.text),
          });
        } catch (error) {
          return answer(context, error);
        }
      }
      const agentId = context.req.param("agentId") ?? "";
      const text = body.text;
      const id = body.id;
      try {
        const locked = await memories.locked(agentId, async (profileDir) => {
          const stable = UUID.test(id);
          const target = stable
            ? await resolve(memories, agentId, profileDir, id, expectedHash)
            : undefined;
          const edited = await editMemory(
            profileDir,
            target?.legacyId ?? id,
            text,
          );
          if (target)
            await memories.carryEdit(
              agentId,
              profileDir,
              target.file,
              target.position,
              hashEntry(edited.text),
            );
          await memories.entries(agentId, profileDir, true);
          return {
            id: target?.id ?? edited.id,
            file: edited.file,
            text: edited.text,
          };
        });
        if (!locked.ok) return busy(context, locked);
        return context.json({ memory: locked.value });
      } catch (error) {
        return answer(context, error);
      }
    },
  );

  routes.post(
    "/:agentId/memories/delete",
    options.requireUser,
    async (context) => {
      const dir = await reachable(context);
      if (dir instanceof Response) return dir;
      const body = (await context.req.json().catch(() => null)) as {
        id?: unknown;
        expectedHash?: unknown;
      } | null;
      if (typeof body?.id !== "string")
        return context.json({ error: "A memory id is required." }, 400);
      const expectedHash =
        typeof body.expectedHash === "string" ? body.expectedHash : undefined;
      const memories = options.memories;
      if (!memories) {
        try {
          await deleteMemory(dir, body.id);
        } catch (error) {
          return answer(context, error);
        }
        return context.json({ deleted: body.id });
      }
      const agentId = context.req.param("agentId") ?? "";
      const id = body.id;
      try {
        const locked = await memories.locked(agentId, async (profileDir) => {
          const stable = UUID.test(id);
          const target = stable
            ? await resolve(memories, agentId, profileDir, id, expectedHash)
            : undefined;
          await deleteMemory(profileDir, target?.legacyId ?? id);
          await memories.entries(agentId, profileDir, true);
          return { deleted: target?.id ?? id };
        });
        if (!locked.ok) return busy(context, locked);
        return context.json(locked.value);
      } catch (error) {
        return answer(context, error);
      }
    },
  );

  return routes;
}
