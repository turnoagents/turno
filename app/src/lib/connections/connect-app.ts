import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import i18n from "@/i18n";
import type { AppAccessRequest } from "@/lib/app-access/queries";
import { client } from "@/lib/client";
import {
  type AgentGrantSelection,
  capabilitiesForApp,
  useConnectWithAgents,
} from "@/lib/connections/use-connect-with-agents";
import {
  addCuratedServerMutationOptions,
  ConnectSetupRequiredError,
  connectAccountMutationOptions,
  invalidatePlugins,
  registerOAuthClientMutationOptions,
} from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

export { capabilitiesForApp, useConnectWithAgents };

/**
 * One press of a tile on the personal edition's Connections: add the app if it isn't added yet,
 * then, for an app reached as you, go to its consent screen.
 *
 * Signing in needs an OAuth client to consent against. An app that registers its own (Notion) has
 * one the moment it is added; one that needs a client typed in first (Google Drive) is sent to its
 * page, which is where that is done, already added so the page opens on that step.
 */
export function useConnectApp() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const add = useMutation(addCuratedServerMutationOptions(queryClient));
  const connect = useMutation(connectAccountMutationOptions("settings"));
  const register = useMutation(registerOAuthClientMutationOptions(queryClient));
  const requests = useQuery({
    queryKey: ["plugins", "app-access", "mine"],
    queryFn: () =>
      client("/api/plugins/access-requests/mine", "requests", {
        fallback: "Couldn't load your pending requests.",
      }) as Promise<AppAccessRequest[]>,
  });
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const freshServer = async (key: string) =>
    (
      await queryClient.fetchQuery({
        ...pluginsPageQueryOptions(),
        staleTime: 0,
      })
    ).servers.find((item) => item.id === key);

  async function run(
    key: string,
    action: "connect" | "add" | "setup",
    oauth?: { clientId: string; clientSecret: string },
    agentIds?: AgentGrantSelection,
  ) {
    setError(null);
    setPending(key);
    try {
      if (!(await freshServer(key))) await add.mutateAsync({ key });
      if (oauth) await register.mutateAsync({ serverId: key, ...oauth });
      if (action === "setup") {
        await navigate({ to: "/admin/plugins/$key", params: { key } });
        return;
      }
      if (action === "add") {
        await invalidatePlugins(queryClient);
        return;
      }
      const server = await freshServer(key);
      if (!server?.hasCredential && !server?.dynamicClient) {
        await navigate({ to: "/connections/$key", params: { key } });
        return;
      }
      const start = await connect.mutateAsync(
        agentIds !== undefined ? { serverId: key, agentIds } : key,
      );
      if (start && "authorizationUrl" in start) {
        window.location.href = start.authorizationUrl;
        return;
      }
      await queryClient.invalidateQueries({
        queryKey: connectionsQueryOptions().queryKey,
      });
    } catch (thrown) {
      setError(
        thrown instanceof ConnectSetupRequiredError
          ? i18n.t(
              "This app isn't set up yet. Finish its setup before connecting.",
            )
          : (thrown as Error).message,
      );
    } finally {
      setPending(null);
    }
  }

  /**
   * Get an app ready for the "Connect" window's own sign-in (Figma Conexões 5/5b): add it when it
   * isn't added yet. An app that still needs a client typed in is sent to its page, as `run` does,
   * and the window is told not to go on (false).
   */
  async function prepare(key: string): Promise<boolean> {
    setError(null);
    try {
      if (!(await freshServer(key))) await add.mutateAsync({ key });
      const server = await freshServer(key);
      if (!server?.hasCredential && !server?.dynamicClient) {
        await navigate({ to: "/connections/$key", params: { key } });
        return false;
      }
      return true;
    } catch (thrown) {
      setError((thrown as Error).message);
      return false;
    }
  }

  async function request(key: string) {
    setError(null);
    setPending(key);
    try {
      await client("/api/plugins/access-requests", {
        method: "POST",
        body: { app: key },
        fallback: "That request could not be sent.",
      });
      await requests.refetch();
    } catch (thrown) {
      setError((thrown as Error).message);
    } finally {
      setPending(null);
    }
  }
  return {
    run,
    prepare,
    request,
    requests: requests.data ?? [],
    pending,
    error,
  };
}
