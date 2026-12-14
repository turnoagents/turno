import { IconDeviceDesktopOff } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { PageEmpty } from "@/components/layout/page-parts";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  followedView,
  onComputerViewRequest,
  type PanelView,
  subscribeToViews,
  takeRequestedView,
} from "@/lib/computers/panel-view";
import { useComputerControl } from "@/lib/computers/use-control";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { effortLabel, shownEffort, shownPick } from "@/lib/models/effort";
import {
  conversationModelQueryOptions,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { ActivityLog } from "./activity-log";
import { ComputerFiles } from "./computer-files";
import { ComputerTerminal } from "./computer-terminal";
import { ComputerView } from "./computer-view";

/**
 * The AI model this Bot is answering on, from the server's own catalogue and conversation pick.
 *
 * A channel carries a per-conversation pick; a directly addressed Bot uses the deployment's
 * default. A Bot on another framework names its own model, which this deployment cannot read, so it
 * says that rather than pretending the default is its.
 */
export function ModelLine({
  agentId,
  channelId,
}: {
  agentId: string;
  channelId?: string;
}) {
  const { t } = useTranslation();
  const agent = useQuery(agentQueryOptions(agentId));
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const conversation = useQuery({
    ...conversationModelQueryOptions(channelId ?? ""),
    enabled: Boolean(channelId),
  });
  const pick = shownPick(conversation.data, catalogue.data);
  const models = Array.isArray(catalogue.data?.models)
    ? catalogue.data.models
    : [];
  const model = pick
    ? models.find((option) => option.id === pick.model)
    : undefined;
  const external = !channelId && agent.data?.runsOnOpenBotModel === false;
  /*
   * NO MODEL TO NAME. The catalogue's default is the installation's configured model even when no
   * key, plan or account can reach it; a status line repeating it would describe an AI this
   * deployment does not have. This is not a selector, so it says the same words and links to the
   * screen that makes the name true.
   */
  const canRun = external || catalogue.data?.usable !== false;
  const own = agent.data?.framework ?? agent.data?.name;
  const label = external
    ? own
      ? `${own} · ${t("own model")}`
      : t("Its own model")
    : canRun
      ? (model?.label ?? pick?.model)
      : t("Choose a model");
  if (!label) return null;
  const effort = external
    ? undefined
    : canRun
      ? shownEffort(model, pick?.effort ?? null)
      : null;
  return (
    <div
      className="mb-3 flex min-w-0 items-center gap-2 text-muted-foreground text-xs"
      data-testid="computer-model"
    >
      <Icon icon={icons.computer.model} size={14} />
      <span className="shrink-0">{t("AI model")}</span>
      <span className="truncate font-medium text-foreground">
        {canRun ? (
          label
        ) : (
          <a className="underline" href="/settings/ai">
            {label}
          </a>
        )}
      </span>
      {effort ? (
        <span className="truncate">· {effortLabel(effort)}</span>
      ) : null}
    </div>
  );
}

/**
 * The current live computer, separate from screenshots kept in historical tool results.
 *
 * Two views of the one computer: its screen, and its terminal (the Bot's live shell).
 *
 * WHICH ONE IS IN FRONT. The one the Bot last worked in: a command puts the terminal in front, a page
 * the screen, and a Bot that has only used its shell opens on the terminal (panel-view.ts). Once the
 * person picks a tab, or clicks a command in the chat to see it here, their choice holds until the
 * panel closes; opened again, it follows the Bot again.
 *
 * The Terminal tab mounts only while it is open, so a closed one holds no socket; the screen stays
 * mounted, and stops polling on its own while it cannot be seen.
 */
export function ComputerViewPanel({
  agentId,
  channelId,
  name,
}: {
  agentId: string;
  /** The conversation whose model is in use; absent on a directly addressed Bot. */
  channelId?: string;
  name?: string;
}) {
  const { t } = useTranslation();
  /*
   * AN OPENBOT WITH NO COMPUTERS FOR BOTS SAYS SO, AND ASKS NOTHING. The server refuses every call
   * about a computer there. The screen read those refusals as a computer on its way up, so the panel
   * said "Starting the Bot's computer" for two and a half minutes and then "Can't show the screen
   * right now", over a wheel that reported it could not be checked. Nothing in the live panel is
   * drawn in that state, so nothing in it reads a status, the wheel or a screenshot.
   *
   * Until the deployment has said which it is, nothing is drawn: the first read of the wheel is
   * refused at once where there are no computers, and would be on screen as a failure.
   * (From CopilotKit/OpenBot, MIT, #1676.)
   */
  const noComputers = useNoBotComputers();
  if (noComputers === undefined) return null;
  if (noComputers) return <NoBotComputers label={t("Computer sidebar")} />;
  return (
    <LiveComputerPanel agentId={agentId} channelId={channelId} name={name} />
  );
}

/**
 * What a panel about a Bot's computer says where this OpenBot has none, in place of the panel.
 * The conversation's Browser, Terminal and Files tabs say it the same way.
 */
export function NoBotComputers({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    // The empty state brings its own 16px above it, which is the panel's top padding.
    <section aria-label={label} className="px-4 pb-4">
      <PageEmpty
        icon={IconDeviceDesktopOff}
        title={t("No computers for agents")}
      >
        {t(
          "Agents can't browse or run commands on this Turno. An admin can set computers up.",
        )}
      </PageEmpty>
    </section>
  );
}

/** The panel where there are computers for Bots: this Bot's screen, its terminal and what it did. */
function LiveComputerPanel({
  agentId,
  channelId,
  name,
}: {
  agentId: string;
  channelId?: string;
  name?: string;
}) {
  const { t } = useTranslation();
  const following = useSyncExternalStore(
    subscribeToViews,
    () => followedView(agentId),
    () => followedView(agentId),
  );
  /** The person's own choice, for this Bot, until the panel closes. */
  const [picked, setPicked] = useState<{
    agentId: string;
    view: PanelView;
  } | null>(() => {
    const asked = takeRequestedView(agentId);
    return asked ? { agentId, view: asked } : null;
  });
  // Asked for while the panel is open: a command in the chat clicked.
  useEffect(
    () =>
      onComputerViewRequest((request) => {
        if (request.computerId !== agentId) return;
        takeRequestedView(agentId);
        setPicked({ agentId, view: request.view });
      }),
    [agentId],
  );
  const view =
    (picked?.agentId === agentId ? picked.view : undefined) ??
    following ??
    "screen";

  // One wheel for the whole computer: whoever holds it holds the screen and the terminal both.
  const { control, someoneElse } = useComputerControl(agentId);
  const youHaveIt =
    control?.holder === "human" && !control.transitioning && !someoneElse;

  return (
    <section aria-label={t("Computer sidebar")} className="p-4">
      <ModelLine agentId={agentId} channelId={channelId} />
      <Tabs
        onValueChange={(next) =>
          setPicked({ agentId, view: next as PanelView })
        }
        value={view}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label={t("Computer view")}>
            <TabsTrigger value="screen">
              <Icon
                data-icon="inline-start"
                icon={icons.computer.screen}
                size={18}
              />
              {t("Screen")}
            </TabsTrigger>
            <TabsTrigger value="terminal">
              <Icon
                data-icon="inline-start"
                icon={icons.computer.terminal}
                size={18}
              />
              {t("Terminal")}
            </TabsTrigger>
            <TabsTrigger value="files">
              <Icon
                data-icon="inline-start"
                icon={icons.computer.files}
                size={18}
              />
              {t("Files")}
            </TabsTrigger>
          </TabsList>
          {youHaveIt ? (
            <span
              className="rounded-full bg-amber-500/15 px-2.5 py-1 font-medium text-amber-800 text-xs dark:text-amber-300"
              role="status"
            >
              {t("You have control")}
            </span>
          ) : null}
        </div>
        <TabsContent keepMounted value="screen">
          <ComputerView
            active
            agentId={agentId}
            computerId={agentId}
            name={name}
            minWidth={0}
          />
        </TabsContent>
        <TabsContent value="terminal">
          <ComputerTerminal computerId={agentId} />
        </TabsContent>
        <TabsContent value="files">
          <ComputerFiles agentId={agentId} />
        </TabsContent>
      </Tabs>
      <div className="mt-8">
        <h3 className="mb-2 font-medium text-sm">{t("Activity")}</h3>
        <ActivityLog computerId={agentId} />
      </div>
    </section>
  );
}
