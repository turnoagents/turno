import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import {
  dropBotFromListCache,
  inBackground,
  patchBotInCache,
  putBotInCache,
  putNewBotInCache,
  removeBotFromListsCache,
} from "@/lib/in-background";
import {
  type AgentProfile,
  type AgentVisibility,
  agentApiPath,
  agentKeys,
} from "./queries";

export type AgentInput = {
  name: string;
  title: string;
  roleDescription: string;
  visibility: AgentVisibility;
  /** Where this coworker runs. Empty means the Bot in the box. */
  endpoint?: string;
  /** Write-only auth value; omitted when the user leaves the key field empty. */
  auth?: { header: string; value: string };
  /**
   * A computer of its own. Omitted leaves it as it is, so an edit to anything else never moves a
   * Bot between computers; only the Isolated control sends it.
   */
  isolated?: boolean;
  /**
   * The framework picked for an agent somebody runs themselves, by its id in the harness list, so
   * the Bot is told what runs it whatever its subtitle says. Only New Bot sends it.
   */
  harness?: string;
  /**
   * The face a person chose (`turno:<color>:<look>`). Sent only where the deployment announces
   * `agentAvatar`; omitted leaves the Bot's seed as it is.
   */
  avatarSeed?: string;
};

/** The sentence for every write here, since they all fail the same way to a reader. */
const FALLBACK = "Couldn't save that change to the agent.";

/** Every Bot read again, for what the server derived that its answer to a write did not say. */
function invalidateAgents(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: agentKeys.all });
}

export function createAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: AgentInput): Promise<AgentProfile> =>
      client("/api/agents", "agent", {
        method: "POST",
        body: input,
        fallback: FALLBACK,
      }),
    onSuccess: (bot) => {
      putNewBotInCache(queryClient, bot);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

export function updateAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      agentId: string;
      input: AgentInput;
    }): Promise<AgentProfile> =>
      client(agentApiPath(variables.agentId), "agent", {
        method: "PATCH",
        body: variables.input,
        fallback: FALLBACK,
      }),
    // A conversation is called by its Bot's name, so a rename shows in the sidebar and the header.
    onSuccess: (bot) => {
      putBotInCache(queryClient, bot);
      inBackground(
        invalidateAgents(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/** The model and thinking effort one Bot runs on, independent of any conversation. */
export type AgentModel = {
  provider: string;
  model: string;
  accountId?: string | null;
  effort?: string | null;
};

/** The queue and policy a Bot follows when its main model cannot answer. */
export type AgentFallback = {
  policy: "ask" | "auto";
  order: {
    provider: string;
    model: string;
    accountId?: string | null;
    /** The effort that model thinks at, one the catalogue lists for it. Null: its own default. */
    reasoningEffort?: string | null;
  }[];
};

export type AgentRoutingInput = {
  agentId: string;
  model?: AgentModel | null;
  fallback?: AgentFallback | null;
};

/**
 * Save the Bot's own model or backup queue (`PATCH /api/agents/:id`). The server contract is landing
 * with the Nexus change; until then the request carries the same body and a missing route reads as a
 * failed save, never as a silent change.
 */
export function updateAgentRoutingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      agentId,
      ...body
    }: AgentRoutingInput): Promise<AgentProfile> =>
      client(agentApiPath(agentId), "agent", {
        method: "PATCH",
        body,
        fallback: FALLBACK,
      }),
    /*
     * THE AGENT'S MODEL SHOWS AT THE CLICK (#372). A Claude plan's chip reads the agent's own record, so
     * the record takes the new routing before the save answers; a refused save puts the earlier one back.
     */
    onMutate: async ({ agentId, ...body }: AgentRoutingInput) => {
      const key = agentKeys.detail(agentId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<AgentProfile>(key);
      if (previous)
        queryClient.setQueryData<AgentProfile>(key, {
          ...previous,
          ...("model" in body ? { model: body.model ?? null } : {}),
          ...("fallback" in body ? { fallback: body.fallback ?? null } : {}),
        });
      return { key, previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(context.key, context.previous);
    },
    onSuccess: (bot) => {
      if (bot) putBotInCache(queryClient, bot);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

export function duplicateAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (agentId: string): Promise<AgentProfile> =>
      client(`${agentApiPath(agentId)}/duplicate`, "agent", {
        method: "POST",
        fallback: FALLBACK,
      }),
    onSuccess: (bot) => {
      putNewBotInCache(queryClient, bot);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

export function setAgentHiddenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; hidden: boolean }) => {
      await client(
        `${agentApiPath(variables.agentId)}/${variables.hidden ? "hide" : "unhide"}`,
        { method: "POST", fallback: FALLBACK },
      );
    },
    // Off the list it was on: hiding a Bot leads back to the roster, which must not still show it.
    onSuccess: (_done, { agentId, hidden }) => {
      patchBotInCache(queryClient, agentId, { hidden });
      dropBotFromListCache(queryClient, agentId, !hidden);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

export function setAgentPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; pinned: boolean }) => {
      await client(
        `${agentApiPath(variables.agentId)}/${variables.pinned ? "pin" : "unpin"}`,
        { method: "POST", fallback: FALLBACK },
      );
    },
    onSuccess: (_done, { agentId, pinned }) => {
      patchBotInCache(queryClient, agentId, { pinned });
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/** Every Bot delete, so what reads a Bot can tell it is being deleted from this browser. */
export const deleteAgentMutationKey = [...agentKeys.all, "delete"] as const;

/**
 * Delete a Bot. What was read of it (the Bot itself, its handoffs) stops existing with it, so it is
 * removed rather than read again: a read would ask for a Bot that is gone and answer 404, which the
 * Bot's page, still up while the list of Bots is read again, used to do on its way back to Bots.
 * Every other Bot read is refreshed.
 */
export function deleteAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: deleteAgentMutationKey,
    mutationFn: async (agentId: string) => {
      await client(agentApiPath(agentId), {
        method: "DELETE",
        fallback: FALLBACK,
      });
    },
    onSuccess: async (_result, agentId) => {
      // Each of one Bot's reads is keyed ["agents", <read>, <Bot id>].
      const ofThisBot = {
        queryKey: agentKeys.all,
        predicate: (query: { queryKey: readonly unknown[] }) =>
          query.queryKey[2] === agentId,
      };
      // A read of it already on its way is dropped too, not left to land in the cache.
      await queryClient.cancelQueries(ofThisBot);
      queryClient.removeQueries(ofThisBot);
      // Off every list at once, so the roster a delete leads back to no longer shows it.
      removeBotFromListsCache(queryClient, agentId);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: agentKeys.all,
          predicate: (query) => query.queryKey[2] !== agentId,
        }),
      );
    },
  });
}

/**
 * Issue this coworker a credential for calling tools back, and hand it over once.
 *
 * The token is in this response and nowhere else, ever again, so the caller has to show it to the
 * person immediately. Calling this on a coworker that already has one rotates it, which is how a
 * leaked token is retired.
 */
export function issueCallbackTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (agentId: string): Promise<string> =>
      client(`${agentApiPath(agentId)}/callback-token`, "token", {
        method: "POST",
        fallback: FALLBACK,
      }),
    onSuccess: (_token, agentId) => {
      patchBotInCache(queryClient, agentId, { hasCallbackToken: true });
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/** Take the credential away. The coworker may still talk; it may not reach anything outside a chat. */
export function revokeCallbackTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string) => {
      await client(`${agentApiPath(agentId)}/callback-token`, {
        method: "DELETE",
        fallback: FALLBACK,
      });
    },
    onSuccess: (_done, agentId) => {
      patchBotInCache(queryClient, agentId, { hasCallbackToken: false });
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/**
 * Whether one Bot may hand work to another.
 *
 * The same `plugin_grants` write every other grant makes, with `kind: "bot"`, so the audit row and
 * the refusals are the ones already in place: an administrator only, never a Bot on itself, and
 * never onto a Bot that does not exist.
 *
 * DIRECTIONAL, and the two ids are easy to swap: `agentId` is the Bot doing the asking and `ref` is
 * the Bot it may reach. Granted the other way round it reads as working and hands over nothing.
 */
export function setHandoffGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      /** The Bot doing the asking. */
      agentId: string;
      /** The Bot it may reach. */
      ref: string;
      granted: boolean;
    }) => {
      if (variables.granted) {
        await client("/api/plugins/grants", {
          method: "POST",
          body: { kind: "bot", ref: variables.ref, agentId: variables.agentId },
          fallback: FALLBACK,
        });
        return;
      }
      await client(
        `/api/plugins/grants?kind=bot&ref=${encodeURIComponent(variables.ref)}&agentId=${encodeURIComponent(variables.agentId)}`,
        { method: "DELETE", fallback: FALLBACK },
      );
    },
    onSuccess: () => invalidateAgents(queryClient),
  });
}
