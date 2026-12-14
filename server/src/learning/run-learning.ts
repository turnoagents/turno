/**
 * What a Bot's runs teach its person, recorded as events, and the memory writes that must not race a
 * run.
 *
 * The bridge takes the profile lease before a run (agents/hermes-run-routes.ts). The lease's acquire
 * calls `onAcquired`, which gives the profile's memory entries their stable ids and keeps a fingerprint
 * of them. The release calls `onReleased` while the lease is still held: it compares the fingerprint
 * with what the profile holds now and records `memory.saved` for each entry that is new and
 * `memory.updated` for each one whose text changed, with the text it had when the run began.
 * Nothing else can write the profile in between, because the lease excludes it.
 *
 * Skills are different: the scan that holds an unapproved skill back runs when the run ends
 * (index.ts), and it reports the skills it newly held. Those become `skill.proposed` here. Approval
 * moves the skill into the profile and records `skill.created`, inheriting the proposal's turn so the
 * line appears where the skill was learned.
 *
 * A failed write to the event feed is logged and the run still ends: the person loses that event, not
 * the run. The dedupe key makes a retry safe.
 */
import { randomUUID } from "node:crypto";
import type {
  HermesLeaseBusy,
  HermesWriteLock,
} from "../agents/hermes-profile-leases";
import { scrubCommand } from "../telemetry/scrub";
import { listMemories, type MemoryFile } from "./hermes-memory";
import type { LearningStore, SnapshotMemory } from "./learning-store";
import { hashEntry, reconcileEntries } from "./memory-identity";

/** One memory entry as the profile holds it now, with its stable id. */
export type ProfileEntry = {
  id: string;
  file: MemoryFile;
  /** Position within its file. */
  position: number;
  text: string;
  hash: string;
  /** Minted just now: the entry had no stored id. */
  isNew: boolean;
  /** Its content repeats and it moved: no event is owed for it. */
  ambiguous: boolean;
  /** `file#position`, the id the routes used before stable ids. */
  legacyId: string;
};

export type MemoryWriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: "waiting_for_approval"; threadId?: string }
  | { ok: false; code: "agent_busy" };

export type RunLearning = {
  onAcquired(input: { botId: string; runId: string }): Promise<void>;
  onReleased(input: { botId: string; runId: string }): Promise<void>;
  /** `fresh` are the skills the run's scan newly held for approval. */
  recordSkillProposals(input: {
    botId: string;
    runId: string;
    threadId: string;
    fresh: Array<{ key: string; hash: string }>;
  }): Promise<void>;
  /** A skill was approved and now exists; the line inherits the proposal's conversation and turn. */
  recordSkillCreated(input: {
    botId: string;
    key: string;
    hash: string;
  }): Promise<void>;
  memories: {
    /** Runs `work` while nothing else may write the Bot's profile. Refused while a run holds it. */
    locked<T>(
      botId: string,
      work: (dir: string) => Promise<T>,
    ): Promise<MemoryWriteResult<T>>;
    /** The profile's entries with stable ids. `persist` saves new ids; off, nothing is written. */
    entries(
      botId: string,
      dir: string,
      persist: boolean,
    ): Promise<ProfileEntry[]>;
    /** After an edit: the entry at `position` keeps its id and takes the new content's hash. */
    carryEdit(
      botId: string,
      dir: string,
      file: MemoryFile,
      position: number,
      newHash: string,
    ): Promise<void>;
  };
};

export type RunLearningDeps = {
  store: LearningStore;
  leases: {
    lockForWrite(input: {
      botId: string;
    }): Promise<HermesWriteLock | HermesLeaseBusy>;
  };
  profileDirFor(botId: string): string;
  log(line: Record<string, unknown>): void;
};

const FILES: MemoryFile[] = ["MEMORY.md", "USER.md"];

export function createRunLearning(deps: RunLearningDeps): RunLearning {
  const { store } = deps;

  /** Reconciles every memory file of the profile. Persists only when asked. */
  async function entriesOf(
    botId: string,
    dir: string,
    persist: boolean,
  ): Promise<ProfileEntry[]> {
    const current = await listMemories(dir);
    const out: ProfileEntry[] = [];
    for (const file of FILES) {
      const texts = current.filter((entry) => entry.file === file);
      const hashes = texts.map((entry) => hashEntry(entry.text));
      const stored = await store.identityRows(botId, file);
      const reconciled = reconcileEntries(
        stored.map((row) => ({
          id: row.id,
          position: row.position,
          hash: row.hash,
        })),
        hashes,
        () => randomUUID(),
      );
      const placed = texts.flatMap((entry, position) => {
        const r = reconciled.entries[position];
        const hash = hashes[position];
        if (!r || hash === undefined) return [];
        return [{ entry, position, hash, r }];
      });
      for (const { entry, position, hash, r } of placed)
        out.push({
          id: r.id,
          file,
          position,
          text: entry.text,
          hash,
          isNew: r.isNew,
          ambiguous: r.ambiguous,
          legacyId: `${file}#${position}`,
        });
      if (persist)
        await store.replaceIdentityRows(
          botId,
          file,
          placed.map(({ position, hash, r }) => ({ id: r.id, position, hash })),
        );
    }
    return out;
  }

  return {
    async onAcquired({ botId, runId }) {
      try {
        const entries = await entriesOf(botId, deps.profileDirFor(botId), true);
        const memories: SnapshotMemory[] = entries.map((entry) => ({
          id: entry.id,
          file: entry.file,
          hash: entry.hash,
          position: entry.position,
          // The snapshot is kept for the diff an update shows; it must not become a second copy
          // of a credential the agent wrote into memory.
          text: redacted(entry.text),
        }));
        await store.saveSnapshotMemories(runId, memories);
      } catch (error) {
        deps.log({
          type: "learning.snapshot_failed",
          runId,
          reason: reason(error),
        });
      }
    },

    async onReleased({ botId, runId }) {
      try {
        const snapshot = await store.snapshotOf(runId);
        if (!snapshot || snapshot.botId !== botId || !snapshot.memories) return;
        const entries = await entriesOf(botId, deps.profileDirFor(botId), true);
        const before = new Map(
          snapshot.memories.map((memory) => [memory.id, memory]),
        );
        /*
         * A run that rewrites a memory gives it a new content hash, so the reconciliation mints a new
         * id and the old one is dropped. The person still sees the same entry at the same position;
         * that is an update, not a second memory. Only a dropped id at the same file and position is
         * read that way, so an insertion that merely shifts the others stays a save.
         */
        const currentIds = new Set(entries.map((entry) => entry.id));
        const droppedBySlot = new Map<string, SnapshotMemory>();
        for (const memory of snapshot.memories)
          if (!currentIds.has(memory.id))
            droppedBySlot.set(`${memory.file}:${memory.position}`, memory);
        const events = [];
        for (const entry of entries) {
          const previous = before.get(entry.id);
          if (previous && previous.hash === entry.hash) continue;
          if (entry.ambiguous) {
            deps.log({
              type: "learning.memory_ambiguous",
              runId,
              memoryId: entry.id,
            });
            continue;
          }
          const text = redacted(entry.text);
          const replaced = previous
            ? undefined
            : droppedBySlot.get(`${entry.file}:${entry.position}`);
          const prior = previous ?? replaced;
          /*
           * A snapshot from before this version has no text, so it cannot show a diff. Recording a
           * save instead of an update with an empty previous is the honest answer; the next run has
           * the text and updates normally.
           */
          if (prior?.text !== undefined) {
            events.push({
              eventId: randomUUID(),
              threadId: snapshot.threadId,
              runId,
              botId,
              afterMessageId: snapshot.messageId,
              type: "memory.updated" as const,
              version: 1,
              dedupeKey: `memory:${entry.id}:${entry.hash}`,
              payload: {
                memoryId: entry.id,
                previous: redacted(prior.text),
                text,
              },
            });
            continue;
          }
          events.push({
            eventId: randomUUID(),
            threadId: snapshot.threadId,
            runId,
            botId,
            afterMessageId: snapshot.messageId,
            type: "memory.saved" as const,
            version: 1,
            dedupeKey: `memory:${entry.id}:${entry.hash}`,
            payload: {
              memoryId: entry.id,
              file: entry.file,
              position: entry.position,
              text,
              change: "saved",
            },
          });
        }
        await store.recordEvents(events);
      } catch (error) {
        deps.log({
          type: "learning.events_failed",
          runId,
          reason: reason(error),
        });
      }
    },

    async recordSkillProposals({ botId, runId, threadId, fresh }) {
      if (fresh.length === 0) return;
      try {
        const snapshot = await store.snapshotOf(runId);
        await store.recordEvents(
          fresh.map((skill) => ({
            eventId: randomUUID(),
            threadId,
            runId,
            botId,
            afterMessageId: snapshot?.messageId ?? null,
            type: "skill.proposed" as const,
            version: 1,
            dedupeKey: `skill:${skill.key}:${skill.hash}`,
            payload: { key: skill.key, hash: skill.hash },
          })),
        );
      } catch (error) {
        deps.log({
          type: "learning.skill_events_failed",
          runId,
          reason: reason(error),
        });
      }
    },

    async recordSkillCreated({ botId, key, hash }) {
      try {
        const proposal = await store.findEvent({
          botId,
          type: "skill.proposed",
          dedupeKey: `skill:${key}:${hash}`,
        });
        if (!proposal) return;
        await store.recordEvents([
          {
            eventId: randomUUID(),
            threadId: proposal.threadId,
            runId: proposal.runId,
            botId,
            afterMessageId: proposal.afterMessageId,
            type: "skill.created" as const,
            version: 1,
            dedupeKey: `skill-created:${key}:${hash}`,
            payload: {
              skillId: key,
              name: key.split("/").at(-1) || key,
            },
          },
        ]);
      } catch (error) {
        deps.log({
          type: "learning.skill_created_failed",
          botId,
          key,
          reason: reason(error),
        });
      }
    },

    memories: {
      async locked<T>(botId: string, work: (dir: string) => Promise<T>) {
        const lock = await deps.leases.lockForWrite({ botId });
        if (!lock.ok)
          return lock.waitingForApproval
            ? {
                ok: false as const,
                code: "waiting_for_approval" as const,
                threadId: lock.holderThreadId,
              }
            : { ok: false as const, code: "agent_busy" as const };
        try {
          return {
            ok: true as const,
            value: await work(deps.profileDirFor(botId)),
          };
        } finally {
          await lock.release();
        }
      },

      entries(botId, dir, persist) {
        return entriesOf(botId, dir, persist);
      },

      async carryEdit(botId, _dir, file, position, newHash) {
        const rows = await store.identityRows(botId, file);
        await store.replaceIdentityRows(
          botId,
          file,
          rows.map((row) =>
            row.position === position ? { ...row, hash: newHash } : row,
          ),
        );
      },
    },
  };
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The importers' secret swap: no event text carries a credential. */
function redacted(value: string): string {
  return scrubCommand(value).replaceAll("[REDACTED]", "[removido]");
}
