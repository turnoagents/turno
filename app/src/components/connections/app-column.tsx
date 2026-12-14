import { IconChevronRight, IconRefresh, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  CustomServerAudience,
  CustomServerDelete,
} from "@/components/connections/custom-server-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { client } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import {
  disconnectOwnConnectionMutationOptions,
  grantPlugin,
  invalidatePlugins,
} from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  type PluginServer,
  type PluginTool,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

/*
 * Quadro 2 do Figma (Conexões › app na coluna): an app that is connected opens beside the list
 * instead of on a page of its own. The header (mark, name, close) is the DetailPanel's; this is the
 * body: where the account stands, who may use it as you, its tools, and the account itself.
 *
 * THE SWITCH GRANTS READS ONLY, the same one-press rule the per-agent page already keeps
 * (`readOnlyRefs`): a change made through an app (send, delete, edit) is still switched on action by
 * action on the full page. Off withdraws every grant the agent holds on this app, writes included.
 * The server records and may refuse each grant; a refusal is said on the row. A Shared app (one
 * account for the whole team) never switches here: its grant carries an approval, so the row goes
 * to the page that asks for it.
 */
export function AppColumn({
  serverKey,
  title,
  onReconnect,
  reconnecting = false,
  onClose,
}: {
  serverKey: string;
  title: string;
  onReconnect: () => void;
  reconnecting?: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const paths = useManagePaths();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const isAdmin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const [tab, setTab] = useState<"agents" | "tools">("agents");
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);

  const server: PluginServer | undefined = plugins.data?.servers.find(
    (one) => one.id === serverKey,
  );
  const held = personalConnections(connections.data?.connections ?? []).find(
    (row) => row.serverId === serverKey,
  );
  const shared = server?.accountMode === "shared";
  const revoked = held?.revoked === true;
  const tools = server?.tools ?? [];
  /* Figma 479:483355: a server added by its address says who it is for and can be deleted here. */
  const custom = server?.provenance === "custom";
  const customHost = (() => {
    try {
      return server ? new URL(server.url).host : "";
    } catch {
      return "";
    }
  })();

  const disconnect = useMutation({
    ...disconnectOwnConnectionMutationOptions(queryClient),
    onSuccess: () => onClose(),
  });

  const holdsAny = (agentId: string) =>
    tools.some((tool) => tool.grantedTo.includes(agentId));

  /* One write per grant, in order, one refetch at the end; a refusal stops the rest and is shown. */
  const toggle = async (agentId: string, on: boolean) => {
    if (busy) return;
    setBusy(agentId);
    setRowError(null);
    try {
      if (on) {
        for (const tool of tools) {
          if (tool.effect !== "read" || tool.grantedTo.includes(agentId))
            continue;
          await grantPlugin({ agentId, kind: "mcp", ref: tool.ref });
        }
      } else {
        for (const tool of tools) {
          if (!tool.grantedTo.includes(agentId)) continue;
          await client(
            `/api/plugins/grants?kind=mcp&ref=${encodeURIComponent(tool.ref)}&agentId=${encodeURIComponent(agentId)}`,
            { method: "DELETE", fallback: "Couldn't change that agent." },
          );
        }
      }
    } catch (thrown) {
      setRowError({ id: agentId, text: (thrown as Error).message });
    } finally {
      await invalidatePlugins(queryClient);
      setBusy(null);
    }
  };

  if (plugins.isPending || connections.isPending) return null;
  if (!server) {
    return (
      <p className="px-5 py-6 text-(--text-muted) text-[13px]" role="alert">
        {t("Couldn't load this app. Reload the page.")}
      </p>
    );
  }

  const since = held
    ? new Date(held.connectedAt).toLocaleDateString(i18n.language, {
        day: "numeric",
        month: "short",
      })
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="app-column">
      <div className="flex items-center gap-2 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            aria-hidden="true"
            className={
              revoked
                ? "size-2 shrink-0 rounded-full bg-(--text-danger)"
                : "size-2 shrink-0 rounded-full bg-emerald-500"
            }
          />
          <div className="min-w-0">
            <p className="truncate font-medium text-(--text-strong) text-[13px]">
              {revoked
                ? t("The access stopped")
                : since
                  ? t("Connected since {{date}}", { date: since })
                  : shared
                    ? t("Connected for the whole team")
                    : t("Connected")}
            </p>
            {shared ? (
              <p className="truncate text-(--text-muted) text-[12px]">
                {t("One account for the whole team")}
              </p>
            ) : custom ? (
              <p className="truncate text-(--text-muted) text-[12px]">
                {t("Custom server")}
                {customHost ? (
                  <span className="max-md:hidden"> · {customHost}</span>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>
        <Button
          disabled={reconnecting}
          onClick={onReconnect}
          size="sm"
          type="button"
          variant="outline"
        >
          <IconRefresh />
          {t("Reconnect")}
        </Button>
      </div>

      <Tabs
        className="gap-0"
        onValueChange={(value) => setTab(value as "agents" | "tools")}
        value={tab}
      >
        <TabsList
          className="h-10 w-full justify-start gap-5 border-(--border-default) border-b px-4"
          variant="line"
        >
          <TabsTrigger className="flex-none px-0 text-[13px]" value="agents">
            {t("Agents")}
          </TabsTrigger>
          <TabsTrigger className="flex-none px-0 text-[13px]" value="tools">
            {t("Tools")}
            <span className="font-normal text-(--text-faint) text-[12px]">
              {tools.length}
            </span>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-5 pt-5 pb-6">
        {tab === "agents" && custom && !personal ? (
          <CustomServerAudience canChange={isAdmin} server={server} />
        ) : null}
        {tab === "agents" ? (
          <section className="flex flex-col gap-1">
            <h3 className="font-semibold text-(--text-muted) text-[11px] uppercase tracking-[0.05em]">
              {shared ? t("Who can use it") : t("Who can use it as you")}
            </h3>
            <p className="text-(--text-muted) text-[12.5px]">
              {shared
                ? t(
                    "The agents you turn on use the team's {{app}} account. Each one asks for approval on its own page.",
                    { app: title },
                  )
                : t(
                    "The agents you turn on read {{app}} with your account. Actions that change something are turned on in the full page.",
                    { app: title },
                  )}
            </p>
            <ul className="mt-1 flex flex-col">
              {(agents.data ?? []).map((agent) => {
                const on = holdsAny(agent.id);
                return (
                  <li className="flex flex-col py-2" key={agent.id}>
                    <div className="flex items-center gap-2.5">
                      <AgentFace
                        imageUrl={agent.avatarImageUrl}
                        name={agent.name}
                        seed={agent.avatarSeed}
                        size={28}
                      />
                      <p className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span className="truncate font-medium text-(--text-strong) text-[13.5px]">
                          {agent.name}
                        </span>
                        {agent.title ? (
                          <span className="truncate text-(--text-faint) text-[12px]">
                            {agent.title}
                          </span>
                        ) : null}
                      </p>
                      {shared ? (
                        <Link
                          {...paths.pluginBot(serverKey, agent.id)}
                          aria-label={t("Choose what {{name}} can use", {
                            name: agent.name,
                          })}
                          className="flex items-center gap-1 text-(--text-muted) text-[12px] hover:text-(--text-strong)"
                        >
                          {on ? t("Uses") : t("Doesn't use")}
                          <IconChevronRight className="size-3.5" />
                        </Link>
                      ) : (
                        <Switch
                          aria-label={t("{{name}} can use {{app}}", {
                            name: agent.name,
                            app: title,
                          })}
                          checked={on}
                          disabled={busy !== null}
                          onCheckedChange={(checked) =>
                            void toggle(agent.id, checked)
                          }
                        />
                      )}
                    </div>
                    {rowError?.id === agent.id ? (
                      <p
                        className="mt-1 pl-[38px] text-(--text-danger) text-[12px]"
                        role="alert"
                      >
                        {rowError.text}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : (
          <ToolList tools={tools} />
        )}

        {held && !shared ? (
          <section className="flex flex-col items-start gap-2 pt-2">
            <h3 className="font-semibold text-(--text-muted) text-[11px] uppercase tracking-[0.05em]">
              {t("Account")}
            </h3>
            {confirming ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={disconnect.isPending}
                  onClick={() => disconnect.mutate(serverKey)}
                  size="sm"
                  type="button"
                  variant="destructive"
                >
                  {t("Disconnect {{app}}", { app: title })}
                </Button>
                <Button
                  onClick={() => setConfirming(false)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Cancel")}
                </Button>
              </div>
            ) : (
              <button
                className="flex items-center gap-1.5 py-1.5 font-medium text-(--text-danger) text-[13px] hover:underline"
                onClick={() => setConfirming(true)}
                type="button"
              >
                <IconTrash className="size-3.5" />
                {t("Disconnect {{app}}", { app: title })}
              </button>
            )}
            <p className="text-(--text-faint) text-[12px]">
              {t("The agents stop using it right away.")}
            </p>
            {disconnect.error ? (
              <p className="text-(--text-danger) text-[12px]" role="alert">
                {disconnect.error.message}
              </p>
            ) : null}
          </section>
        ) : null}

        {custom && (personal || isAdmin || server.visibility === "private") ? (
          <CustomServerDelete
            onDeleted={onClose}
            personal={personal}
            server={server}
          />
        ) : null}
      </div>
    </div>
  );
}

function ToolList({ tools }: { tools: PluginTool[] }) {
  const { t } = useTranslation();
  if (tools.length === 0) {
    return (
      <p className="text-(--text-muted) text-[13px]">
        {t("This app hasn't listed its tools yet.")}
      </p>
    );
  }
  return (
    <ul className="flex flex-col">
      {tools.map((tool) => (
        <li
          className="flex items-start gap-2.5 border-(--border-default) border-b py-2.5 last:border-b-0"
          key={tool.ref}
        >
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-(--text-strong) text-[13px]">
              {tool.name}
            </p>
            {tool.description ? (
              <p className="line-clamp-2 text-(--text-muted) text-[12px]">
                {tool.description}
              </p>
            ) : null}
          </div>
          <span
            className={
              tool.effect === "read"
                ? "shrink-0 rounded-md bg-(--bg-sunken) px-1.5 py-0.5 text-(--text-muted) text-[11px]"
                : "shrink-0 rounded-md bg-(--tint-danger) px-1.5 py-0.5 text-(--text-danger) text-[11px]"
            }
          >
            {tool.effect === "read" ? t("Reads") : t("Changes")}
          </span>
        </li>
      ))}
    </ul>
  );
}
