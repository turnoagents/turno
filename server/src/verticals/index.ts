import type { Database } from "../db/client";
import { builtInVerticals } from "./built-in";
import { createVerticalFollowupStore } from "./followups";
import type {
  VerticalApprovalInput,
  VerticalDefinition,
  VerticalFollowupStore,
  VerticalLeadsView,
  VerticalToolInput,
} from "./types";

export type Verticals = ReturnType<typeof createVerticals>;

/**
 * Every vertical this deployment knows, behind one interface. Adding the next one means adding a
 * definition to `definitions` and a `vertical.yaml` to its package; neither `server/src/index.ts`
 * nor the route knows a vertical by name.
 */
export function createVerticals(options: {
  /** Absent only when a test injects `followups`; production always passes the database. */
  database?: Database;
  packageDirectory: string;
  followups?: VerticalFollowupStore;
  definitions?: readonly VerticalDefinition[];
  now?: () => Date;
}) {
  const followups =
    options.followups ??
    (options.database
      ? createVerticalFollowupStore(options.database)
      : undefined);
  if (!followups)
    throw new Error(
      "A vertical registry needs a database or a follow-up store.",
    );
  const definitions = options.definitions ?? builtInVerticals();
  const now = options.now ?? (() => new Date());

  return {
    followups,

    /** The tools every vertical offers this Bot; a Bot of another vertical gets none from it. */
    toolsFor(input: Omit<VerticalToolInput, "packageDirectory" | "followups">) {
      return definitions.flatMap((definition) =>
        definition.tools({
          ...input,
          packageDirectory: options.packageDirectory,
          followups,
          now,
        }),
      );
    },

    /** Every package's tools, before a Bot is known; the MCP server's `tools/list`. */
    catalog(
      input: Omit<
        VerticalToolInput,
        "packageDirectory" | "followups" | "botId"
      >,
    ) {
      return definitions.flatMap((definition) =>
        definition.catalog({
          ...input,
          packageDirectory: options.packageDirectory,
          followups,
          now,
        }),
      );
    },

    /** Carry out one approved action by ref, or null when no vertical owns it. */
    async executeApproval(
      input: Omit<VerticalApprovalInput, "packageDirectory" | "followups">,
    ): Promise<{ text: string; isError: boolean } | null> {
      for (const definition of definitions) {
        const result = await definition.executeApproval({
          ...input,
          packageDirectory: options.packageDirectory,
          followups,
        });
        if (result) return result;
      }
      return null;
    },

    /** The leads view one vertical's screen reads, or null for an unknown vertical. */
    async read(
      verticalId: string,
      at: Date = now(),
    ): Promise<VerticalLeadsView | null> {
      const definition = definitions.find(
        (candidate) => candidate.id === verticalId,
      );
      if (!definition) return null;
      return definition.read({
        packageDirectory: options.packageDirectory,
        followups,
        now: at,
      });
    },
  };
}
