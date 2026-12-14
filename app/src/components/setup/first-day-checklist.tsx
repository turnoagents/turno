import {
  IconApps,
  IconMessage,
  IconRobot,
  IconSparkles,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { setupChecklistQueryOptions } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";

type Step = {
  id: "ai" | "agent" | "chat" | "app";
  icon: typeof IconSparkles;
  title: string;
  hint: string;
  to: string;
  action: string;
  /** Undefined while the answer is on its way: nothing is drawn as done or pending yet. */
  done: boolean | undefined;
};

/**
 * What a person does on the first day, in Solo: connect an AI, create an agent, have a first
 * conversation, connect an app. Four steps, each with where to do it.
 *
 * Not the server's checklist. Infrastructure rows (the agent's computer, more apps, chat tools) are
 * for whoever runs a server and never block the first task, so a person on their own machine does
 * not see them here. The model row is the one the server answers for, because only it knows whether
 * an AI can answer.
 */
export function FirstDayChecklist() {
  const { t } = useTranslation();
  const setup = useQuery(setupChecklistQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const connections = useQuery(connectionsQueryOptions());

  const model = setup.data?.rows.find((row) => row.id === "model");
  const steps: Step[] = [
    {
      id: "ai",
      icon: IconSparkles,
      title: t("Connect an AI"),
      hint: t("Without one, your agents can't answer."),
      to: "/settings/ai",
      action: t("Open My AI accounts"),
      done: model ? model.status !== "needs_setup" : undefined,
    },
    {
      id: "agent",
      icon: IconRobot,
      title: t("Create your first agent"),
      hint: t("Pick what you want help with. It comes ready."),
      to: "/bots",
      action: t("Open Agents"),
      done: agents.data
        ? agents.data.some((agent) => !agent.systemOwned && !agent.hidden)
        : undefined,
    },
    {
      id: "chat",
      icon: IconMessage,
      title: t("Have a first conversation"),
      hint: t("Send a small request and see the answer."),
      to: "/",
      action: t("Open a conversation"),
      done: channels.data ? channels.data.length > 0 : undefined,
    },
    {
      id: "app",
      icon: IconApps,
      title: t("Connect an app"),
      hint: t("Gmail, Sheets or Calendar, so agents work with your things."),
      to: "/connections",
      action: t("Open Connections"),
      done: connections.data
        ? connections.data.connections.length > 0
        : undefined,
    },
  ];
  const left = steps.filter((step) => step.done === false).length;
  const known = steps.every((step) => step.done !== undefined);

  return (
    <div className="flex w-full flex-col gap-3" data-first-day="">
      {known ? (
        <p className="text-sm text-muted-foreground" role="status">
          {left === 0
            ? t("All done. Your agents are ready to work.")
            : left === 1
              ? t("1 step left.")
              : t("{{count}} steps left.", { count: left })}
        </p>
      ) : null}
      <PageRows className="mt-0">
        <ul aria-label={t("Your first day")}>
          {steps.map((step, at) => (
            <Fragment key={step.id}>
              <li data-done={step.done ? "" : undefined} data-step={step.id}>
                {at > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <step.icon />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
                      {step.title}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
                      {step.hint}
                    </ItemDescription>
                    {step.done === false ? (
                      <Link
                        className="mt-1 w-fit rounded-sm font-medium text-primary text-sm underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
                        to={step.to}
                      >
                        {step.action}
                      </Link>
                    ) : null}
                  </ItemContent>
                  {step.done !== undefined ? (
                    <ItemActions className="shrink-0 self-start">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 font-medium text-xs",
                          step.done
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : "bg-amber-500/10 text-amber-600 dark:text-amber-400",
                        )}
                      >
                        {step.done ? t("Done") : t("To do")}
                      </span>
                    </ItemActions>
                  ) : null}
                </Item>
              </li>
            </Fragment>
          ))}
        </ul>
      </PageRows>
    </div>
  );
}
