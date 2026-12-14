import { IconChevronLeft } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AgentProfile,
  type PanelDetail,
} from "@/components/agents/agent-profile";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { AccessSections } from "@/components/bot-profile/access";
import { SetupSections } from "@/components/bot-profile/setup";
import { ActivityTimeline } from "@/components/channels/activity-timeline";
import { NoBotComputers } from "@/components/computer/computer-panel";
import { ComputerTerminal } from "@/components/computer/computer-terminal";
import { ComputerView } from "@/components/computer/computer-view";
import { ConversationFiles } from "@/components/computer/conversation-files";
import { AgentKnowledgePage } from "@/components/knowledge/agent-knowledge-page";
import { HermesMemories } from "@/components/learning/hermes-memories";
import { BotResponsibilities } from "@/components/responsibilities/responsibilities";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { RoutinesList } from "@/components/routines/routines-list";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { agentQueryOptions } from "@/lib/agents/queries";
import type { PanelTab } from "@/lib/channels/panel-tab";
import { useTerminalOffered } from "@/lib/computers/terminal-availability";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  deploymentCapabilitiesQueryOptions,
  useNoBotComputers,
  useOffersHermesLearning,
} from "@/lib/deployment/queries";
import type { DeliveredFilePart } from "@/lib/files/delivered";
import { type AppIcon, icons } from "@/lib/icons";
import { cn } from "@/lib/utils";

/** The heading of each detail the Agent tab opens, as the person reads it. */
const DETAIL_TITLE = {
  setup: "Setup",
  access: "Skills and access",
  routines: "Routines",
  "new-routine": "New routine",
  knowledge: "Knowledge",
  memories: "Memories",
  approvals: "Approval rules",
} as const;

/** The tabs a conversation's panel offers, in order, and the icon each carries. */
const TABS: { id: PanelTab; icon: AppIcon }[] = [
  { id: "activity", icon: icons.computer.activity },
  { id: "browser", icon: icons.computer.browser },
  { id: "terminal", icon: icons.computer.terminal },
  { id: "files", icon: icons.computer.files },
  { id: "agent", icon: icons.computer.agent },
];

/**
 * Which tabs are on offer for this Bot. The terminal is there only when the computer runs commands
 * (`terminal-availability.ts`): a tab whose only content is "this computer doesn't run commands" is
 * not a tab.
 */
export function useOfferedTabs(agentId: string | undefined): PanelTab[] {
  const terminal = useTerminalOffered(agentId ?? "");
  return TABS.map((tab) => tab.id).filter(
    (id) => id !== "terminal" || terminal,
  );
}

/**
 * The panel's tab strip, drawn in the pane's header beside its close button.
 *
 * ONE TAB OPEN, NAMED. At the pane's 400 px five labelled tabs do not fit, so only the open tab
 * carries its name and the rest are an icon with a tooltip and an accessible name. A tab strip that
 * scrolled sideways would hide the one the Bot just switched to.
 */
export function PanelTabs({
  tab,
  tabs,
  onTab,
}: {
  tab: PanelTab;
  tabs: readonly PanelTab[];
  onTab: (tab: PanelTab) => void;
}) {
  const { t } = useTranslation();
  const names: Record<PanelTab, string> = {
    activity: t("Activity"),
    browser: t("Browser"),
    terminal: t("Terminal"),
    files: t("Files"),
    agent: t("Agent"),
  };
  return (
    <div
      aria-label={t("Conversation panel")}
      className="flex min-w-0 items-center gap-0.5 rounded-full bg-bg-muted p-[3px]"
      data-testid="panel-tabs"
      role="tablist"
    >
      {TABS.filter((entry) => tabs.includes(entry.id)).map((entry) => {
        const selected = entry.id === tab;
        return (
          <button
            aria-label={names[entry.id]}
            aria-selected={selected}
            className={cn(
              "inline-flex h-[30px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus",
              selected
                ? "bg-bg-canvas pr-3 pl-2.5 font-medium text-text-strong shadow-sm dark:bg-bg-hover"
                : "text-text-muted hover:bg-bg-hover hover:text-text-strong",
            )}
            data-tab={entry.id}
            key={entry.id}
            onClick={() => onTab(entry.id)}
            role="tab"
            title={names[entry.id]}
            type="button"
          >
            <Icon icon={entry.icon} size={16} />
            {selected ? <span>{names[entry.id]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Says out loud, over the Browser and Terminal tabs, that the person holds the wheel. */
function ControlChip({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { control, someoneElse } = useComputerControl(agentId);
  const youHaveIt =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  return youHaveIt ? (
    <span
      className="mb-3 inline-block rounded-full bg-amber-500/15 px-2.5 py-1 font-medium text-amber-800 text-xs dark:text-amber-300"
      role="status"
    >
      {t("You have control")}
    </span>
  ) : null;
}

/**
 * The open tab's content. Each is the component that was already there: the screen, the terminal and
 * the files of the Computer panel, the Bot's profile, and the activity list.
 */
export function PanelBody({
  agentId,
  channelId,
  threadId,
  name,
  tab,
  onOpenFile,
}: {
  agentId: string;
  channelId: string;
  /** The conversation's thread, which names the activity feed the chat records. */
  threadId: string | undefined;
  name: string | undefined;
  tab: PanelTab;
  /** Opens the file panel on a file of this conversation, from the Files tab. */
  onOpenFile?: (file: DeliveredFilePart) => void;
}): ReactNode {
  const { t } = useTranslation();
  type Detail = PanelDetail | "new-routine" | null;
  const [selection, setSelection] = useState<{
    agentId: string;
    detail: Detail;
  }>({ agentId, detail: null });
  const detail = selection.agentId === agentId ? selection.detail : null;
  const setDetail = (next: Detail) => setSelection({ agentId, detail: next });
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /*
   * A DEPLOYMENT WITHOUT HERMES HAS NO MEMORY-FILES ROUTE (#376, D05). Opening the Agent tab's
   * "Memories" asked it anyway, and the console carried a 404 on a screen that then said nothing
   * was remembered. Memory itself is OpenBot's own and is shown in Knowledge › Memories.
   */
  const hermes = useOffersHermesLearning();
  const agent = useQuery({
    ...agentQueryOptions(agentId),
    enabled: tab === "agent" && detail !== null,
  });
  /*
   * AN OPENBOT WITH NO COMPUTERS FOR BOTS SAYS SO IN THE TABS ABOUT A COMPUTER, AND ASKS NOTHING
   * (CopilotKit/OpenBot #1676, MIT). The server refuses every call about one, and these tabs read
   * the refusal as a computer on its way up. Until the deployment has answered nothing is drawn.
   *
   * THE FILES TAB IS NOT ONE OF THEM. It lists the conversation's own files now
   * (`conversation-files.tsx`), which a deployment without agent computers has just the same: the
   * uploads and deliveries live in the attachment table, not on a disk.
   */
  const noComputers = useNoBotComputers();
  if (tab === "browser" || tab === "terminal") {
    if (noComputers === undefined) return null;
    if (noComputers)
      return (
        <NoBotComputers
          label={tab === "browser" ? t("Browser") : t("Terminal")}
        />
      );
  }
  switch (tab) {
    case "activity":
      return (
        <section aria-label={t("Activity")} className="px-4 py-3">
          {/* The chat is a sibling of this panel, not its parent, so the feed is named by the thread. */}
          <ActivityTimeline timelineId={threadId} />
        </section>
      );
    case "browser":
      return (
        <section aria-label={t("Browser")} className="p-4">
          <ControlChip agentId={agentId} />
          <ComputerView
            active
            agentId={agentId}
            computerId={agentId}
            minWidth={0}
            name={name}
          />
        </section>
      );
    case "terminal":
      return (
        <section aria-label={t("Terminal")} className="p-4">
          <ControlChip agentId={agentId} />
          <ComputerTerminal computerId={agentId} />
        </section>
      );
    case "files":
      return (
        <section aria-label={t("Files")} className="p-4">
          <ConversationFiles
            agentId={agentId}
            channelId={channelId}
            onOpen={
              onOpenFile
                ? (file) =>
                    onOpenFile({
                      type: "file",
                      fileId: file.id,
                      name: file.name,
                      size: file.size,
                      mimeType: file.mimeType,
                      kind: file.kind,
                    })
                : undefined
            }
          />
        </section>
      );
    case "agent":
      return (
        <section aria-label={t("Agent")}>
          {detail ? (
            <div className="min-w-0 overflow-x-hidden p-4" key={agentId}>
              <button
                className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setDetail(detail === "new-routine" ? "routines" : null)
                }
                type="button"
              >
                <IconChevronLeft className="size-4" />
                {t("Back")}
              </button>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">
                  {t(DETAIL_TITLE[detail])}
                </h2>
                {detail === "routines" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDetail("new-routine")}
                  >
                    {t("New routine")}
                  </Button>
                ) : null}
              </div>
              {agent.isError ? (
                <p role="alert">{t("Couldn't load this agent.")}</p>
              ) : agent.data ? (
                detail === "setup" ? (
                  <SetupSections agent={agent.data} />
                ) : detail === "knowledge" ? (
                  // The page's sections start their own space; in the panel the title above is the gap.
                  <div className="[&>section]:mt-4">
                    <AgentKnowledgePage agentId={agentId} embedded />
                  </div>
                ) : detail === "memories" ? (
                  hermes ? (
                    <HermesMemories agentId={agentId} />
                  ) : (
                    <p className="mt-4 text-muted-foreground text-sm">
                      {t(
                        "This installation keeps memories in Knowledge › Memories.",
                      )}
                    </p>
                  )
                ) : detail === "approvals" ? (
                  <div className="[&>section]:mt-4">
                    <BotApprovalRules agentId={agentId} />
                  </div>
                ) : detail === "access" ? (
                  <>
                    <AccessSections agent={agent.data} embedded />
                    {personal ? (
                      <>
                        <BotApprovalRules agentId={agentId} />
                        <BotResponsibilities agentId={agentId} />
                        <ProactiveResearchSettings agentId={agentId} />
                      </>
                    ) : null}
                  </>
                ) : detail === "new-routine" ? (
                  <NewRoutinePage
                    agentId={agentId}
                    onDone={() => setDetail("routines")}
                  />
                ) : (
                  <RoutinesList
                    agentId={agentId}
                    embedded
                    onNew={() => setDetail("new-routine")}
                  />
                )
              ) : null}
            </div>
          ) : (
            <AgentProfile
              agentId={agentId}
              channelId={channelId}
              onOpen={setDetail}
            />
          )}
        </section>
      );
  }
}
