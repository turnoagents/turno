import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelBody, PanelHeader } from "@/components/layout/detail-panel";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { deleteAgentMutationKey } from "@/lib/agents/mutations";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useDeletedHere } from "@/lib/use-deleted-here";

/*
 * THE COMPUTER IS LOADED WHEN THE PANE OPENS (#401). It brings the terminal (xterm) and the live
 * screen with it, and the skin's frame is read before the sign-in screen can draw: importing it
 * statically put all of that in the main script for a pane most pages never open. Nothing is drawn
 * in its place while it loads, which is a few milliseconds the first time and none after.
 */
const ComputerViewPanel = lazy(() =>
  import("@/components/computer/computer-panel").then((module) => ({
    default: module.ComputerViewPanel,
  })),
);

/**
 * One Bot's computer, drawn until the Bot is deleted from this browser.
 *
 * The pane stays on a Bot for a moment after it is deleted from its page: the list of Bots is still
 * being read again, which is what moves the pane on. Its computer is polled all the while (who has
 * control, its screen), and a poll in that moment asks about a Bot that is gone and is answered 404.
 * So from the moment a delete of this Bot is on its way, its computer is not drawn, and so not read.
 * A delete that fails leaves the Bot, and its computer is drawn again.
 *
 * Mounted once per Bot (the pane keys it), because whether a Bot was deleted is worked out again
 * only when a delete changes, not when the Bot asked about does.
 *
 * From CopilotKit/OpenBot (MIT), b5a3143c (#1674).
 */
export function BotComputer({ botId, name }: { botId: string; name: string }) {
  const deleted = useDeletedHere<string>(
    deleteAgentMutationKey,
    (id) => id === botId,
  );
  if (deleted) return null;
  return (
    <Suspense fallback={null}>
      <ComputerViewPanel agentId={botId} name={name} />
    </Suspense>
  );
}

/**
 * The detail pane, showing the Bot's own computer.
 *
 * The pane keeps no Brief tab; the computer is
 * the pane's only tab. Which Bot's computer it shows starts as the Bot the page is about and can be
 * changed in the picker above it.
 */
export function ComputerPane({
  defaultBotId,
  onClose,
}: {
  defaultBotId: string | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  const [chosen, setChosen] = useState<string | undefined>();
  const bots = agents.data ?? [];
  const bot =
    bots.find((agent) => agent.id === chosen) ??
    bots.find((agent) => agent.id === defaultBotId) ??
    bots[0];
  return (
    <aside
      aria-label={t("Computer")}
      className="flex h-full min-h-0 w-full flex-col bg-card"
      data-testid="app-computer-pane"
    >
      <PanelHeader
        closeLabel={t("Close computer")}
        onBack={onClose}
        onClose={onClose}
        title={
          bot ? t("{{name}}'s computer", { name: bot.name }) : t("Computer")
        }
      />
      {agents.isPending ? (
        <PanelBody>
          <LoadingRows rows={3} />
        </PanelBody>
      ) : agents.error && !bot ? (
        <PanelBody>
          <LoadError
            message={agents.error.message}
            onRetry={() => void agents.refetch()}
            retrying={agents.isFetching}
          />
        </PanelBody>
      ) : !bot ? (
        <PanelBody>
          <p className="text-[13px] text-muted-foreground">
            {t("Create an agent to give it a computer.")}
          </p>
        </PanelBody>
      ) : (
        <PanelBody className="gap-3">
          {bots.length > 1 ? (
            <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <span>{t("Computer for")}</span>
              <Select
                onValueChange={(value) => {
                  if (typeof value === "string") setChosen(value);
                }}
                value={bot.id}
              >
                <SelectTrigger
                  aria-label={t("Select agent computer")}
                  className="h-7 border-0 bg-transparent px-1.5 text-[13px] text-foreground shadow-none dark:bg-transparent"
                  size="sm"
                >
                  <SelectValue>{bot.name}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {bots.map((agent) => (
                    <SelectItem key={agent.id} value={agent.id}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {/* Keyed so switching Bots tears down one screen stream before opening the next. */}
          <BotComputer botId={bot.id} key={bot.id} name={bot.name} />
        </PanelBody>
      )}
    </aside>
  );
}
