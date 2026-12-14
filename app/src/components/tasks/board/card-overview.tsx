import {
  IconAlertTriangle,
  IconArrowUp,
  IconCircle,
  IconCircleCheck,
  IconPlus,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelProp } from "@/components/layout/detail-panel";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  type Assignee,
  type BoardCard,
  CARD_PRIORITIES,
  CARD_STATUSES,
  type CardFields,
  type CardPriority,
  type CardStatus,
  PRIORITY_NAME,
  STATUS_NAME,
  updateCardMutationOptions,
} from "@/lib/board/cards";
import { formatDay, parseDay } from "@/lib/board/dates";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { whenTextPanel } from "@/lib/routines/row";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { AssigneeAvatar } from "./assignee-avatar";
import { PriorityIcon, StatusIcon } from "./board-icons";
import { reportMoveError } from "./report";

const NO_ONE = "none";
const NO_PROJECT = "none";

/**
 * A property's value reads as text until it is pressed: no box, no arrow, the hover says it can
 * change (Figma 143:45401). The status keeps its arrow, the one the drawing has.
 */
const QUIET_TRIGGER =
  "-ml-1.5 h-7! max-w-full border-transparent bg-transparent px-1.5! py-0 font-medium text-(--text-strong) text-[13px] hover:bg-(--bg-hover) dark:bg-transparent dark:hover:bg-(--bg-hover) max-sm:h-10! [&>svg]:size-3.5";
const NO_ARROW = "[&>svg:last-child]:hidden";

function SectionTitle({
  children,
  trailing,
}: {
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <h3 className="flex items-center font-semibold text-(--text-muted) text-[12px] leading-[15px]">
      <span className="flex-1">{children}</span>
      {trailing}
    </h3>
  );
}

/** The overview: what to do, the properties, and the agent's own plan, which only it writes. */
export function CardOverview({
  assignees,
  author,
  card,
  estimating,
  plan,
}: {
  assignees: Assignee[];
  author: string | undefined;
  card: BoardCard;
  estimating: boolean;
  plan: readonly { id?: string; content?: string; status?: string }[];
}) {
  const { t, i18n } = useTranslation();
  const update = useMutation(updateCardMutationOptions(queryClient));
  const projects = useQuery(projectListQueryOptions());
  const [body, setBody] = useState(card.bodyMd);
  const [labelling, setLabelling] = useState(false);
  useEffect(() => setBody(card.bodyMd), [card.bodyMd]);
  const save = (fields: CardFields) =>
    update.mutate({ id: card.id, ...fields }, { onError: reportMoveError });
  const done = plan.filter((step) => step.status === "completed").length;
  const project = projects.data?.find((item) => item.id === card.projectId);
  const agents = assignees.filter((item) => item.kind === "agent");
  const people = assignees.filter((item) => item.kind === "person");
  const dayHint = formatDay("2026-11-15", i18n.language)
    .replace("2026", i18n.language.startsWith("pt") ? "aaaa" : "yyyy")
    .replace("11", "mm")
    .replace("15", "dd");
  const person = (item: Assignee) => (
    <SelectItem
      key={`${item.kind}:${item.id}`}
      value={`${item.kind}:${item.id}`}
    >
      <AssigneeAvatar assignee={item} size={18} />
      {item.name}
      <span className="ml-auto text-muted-foreground text-xs">
        {t(item.kind === "agent" ? "Agent" : "Person")}
      </span>
    </SelectItem>
  );
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1">
        <SectionTitle>{t("Description")}</SectionTitle>
        <Textarea
          aria-label={t("Description")}
          className="-mx-1.5 min-h-0 w-[calc(100%+12px)] resize-none border-transparent bg-transparent px-1.5 py-0.5 text-(--text-default) text-[13px] leading-[19px] shadow-none [field-sizing:content] md:text-[13px] dark:bg-transparent max-sm:text-base max-sm:leading-6"
          maxLength={20000}
          onBlur={() => body !== card.bodyMd && save({ bodyMd: body })}
          onChange={(event) => setBody(event.target.value)}
          placeholder={t("Add a description")}
          rows={1}
          value={body}
        />
      </section>
      <section>
        <PanelProp label={t("Status", { context: "task" })}>
          <Select
            onValueChange={(value) =>
              value && save({ status: value as CardStatus })
            }
            value={card.status}
          >
            <SelectTrigger
              aria-label={t("Status", { context: "task" })}
              className={QUIET_TRIGGER}
            >
              <SelectValue>
                <StatusIcon className="size-3.5" status={card.status} />
                {t(STATUS_NAME[card.status])}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {CARD_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  <StatusIcon status={status} />
                  {t(STATUS_NAME[status])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PanelProp>
        <PanelProp label={t("Assignee")}>
          <Select
            onValueChange={(value) => {
              if (!value) return;
              const [kind, ...rest] = value.split(":");
              save({
                assignee:
                  value === NO_ONE
                    ? null
                    : { kind: kind as "agent" | "person", id: rest.join(":") },
              });
            }}
            value={
              card.assignee
                ? `${card.assignee.kind}:${card.assignee.id}`
                : NO_ONE
            }
          >
            <SelectTrigger
              aria-label={t("Assignee")}
              className={cn(
                QUIET_TRIGGER,
                NO_ARROW,
                card.assignee
                  ? "[&_svg]:size-5!"
                  : "font-normal text-(--text-muted)",
              )}
            >
              <SelectValue>
                {card.assignee ? (
                  <>
                    <AssigneeAvatar assignee={card.assignee} size={20} />
                    <span className="truncate">{card.assignee.name}</span>
                  </>
                ) : (
                  t("No one")
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_ONE}>{t("No one")}</SelectItem>
              {agents.map(person)}
              {people.map(person)}
            </SelectContent>
          </Select>
        </PanelProp>
        <PanelProp label={t("Priority")}>
          <Select
            onValueChange={(value) =>
              value && save({ priority: value as CardPriority })
            }
            value={card.priority}
          >
            <SelectTrigger
              aria-label={t("Priority")}
              className={cn(
                QUIET_TRIGGER,
                NO_ARROW,
                (card.priority === "urgente" || card.priority === "alta") &&
                  "ml-0 px-0! hover:bg-transparent",
                card.priority === "nenhuma" &&
                  "font-normal text-(--text-muted)",
              )}
            >
              <SelectValue>
                {card.priority === "urgente" || card.priority === "alta" ? (
                  <span
                    className={cn(
                      "inline-flex h-5 items-center gap-1 rounded-[6px] px-1.5 font-medium text-[11.5px] leading-[14px] [&_svg]:size-3!",
                      card.priority === "urgente"
                        ? "bg-(--tint-danger) text-(--text-danger)"
                        : "bg-(--tint-warning) text-(--text-warning)",
                    )}
                  >
                    {card.priority === "urgente" ? (
                      <IconAlertTriangle aria-hidden="true" />
                    ) : (
                      <IconArrowUp aria-hidden="true" />
                    )}
                    {t(PRIORITY_NAME[card.priority])}
                  </span>
                ) : (
                  t(PRIORITY_NAME[card.priority])
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {CARD_PRIORITIES.map((priority) => (
                <SelectItem key={priority} value={priority}>
                  <PriorityIcon priority={priority} />
                  {t(PRIORITY_NAME[priority])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PanelProp>
        <PanelProp label={t("Due date", { context: "task" })}>
          <Input
            aria-label={t("Due date", { context: "task" })}
            className="-ml-1.5 h-7 w-36 border-transparent bg-transparent px-1.5 py-0 font-medium text-(--text-strong) text-[13px] shadow-none placeholder:font-normal placeholder:text-(--text-muted) hover:bg-(--bg-hover) focus:bg-transparent md:text-[13px] dark:bg-transparent max-sm:h-10 max-sm:text-base"
            defaultValue={formatDay(card.dueOn, i18n.language)}
            inputMode="numeric"
            key={`${card.id}-due-${card.dueOn}-${i18n.language}`}
            onBlur={(event) => {
              event.target.placeholder = t("No due date");
              const next = parseDay(event.target.value, i18n.language);
              if (next === undefined) {
                // Not a day: put back what was there, and say so to the field.
                event.target.value = formatDay(card.dueOn, i18n.language);
                return;
              }
              if (next !== card.dueOn) save({ dueOn: next });
            }}
            onFocus={(event) => {
              event.target.placeholder = dayHint;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            placeholder={t("No due date")}
          />
        </PanelProp>
        <PanelProp label={t("Project")}>
          <Select
            onValueChange={(value) =>
              value && save({ projectId: value === NO_PROJECT ? null : value })
            }
            value={card.projectId ?? NO_PROJECT}
          >
            <SelectTrigger
              aria-label={t("Project")}
              className={cn(
                QUIET_TRIGGER,
                NO_ARROW,
                !card.projectId && "font-normal text-(--text-muted)",
              )}
            >
              <SelectValue>
                <span className="truncate">
                  {card.projectId
                    ? (project?.name ?? t("Project"))
                    : t("No project")}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_PROJECT}>{t("No project")}</SelectItem>
              {(projects.data ?? []).map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PanelProp>
        <PanelProp label={t("Labels")}>
          <div className="flex flex-wrap items-center gap-1.5 py-1">
            {card.labels.map((item) => (
              <span
                className="group/label inline-flex h-5 max-w-full items-center gap-1 rounded-[6px] border border-(--border-default) px-1.5 text-(--text-default) text-[11.5px] leading-[14px] max-sm:h-8 max-sm:px-2.5 max-sm:text-[13px]"
                key={item}
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-(--chart-2)"
                />
                <span className="truncate">{item}</span>
                <button
                  aria-label={t("Remove label {{label}}", { label: item })}
                  className="-mr-0.5 hidden rounded-[4px] text-(--text-muted) hover:text-(--text-strong) group-focus-within/label:inline-flex group-hover/label:inline-flex max-sm:inline-flex"
                  onClick={() =>
                    save({
                      labels: card.labels.filter((other) => other !== item),
                    })
                  }
                  type="button"
                >
                  <IconX aria-hidden="true" className="size-3" />
                </button>
              </span>
            ))}
            {labelling ? (
              <Input
                aria-label={t("Add label")}
                autoFocus
                className="h-6 w-28 px-1.5 text-[12px] md:text-[12px] max-sm:h-9 max-sm:text-base"
                maxLength={24}
                onBlur={() => setLabelling(false)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setLabelling(false);
                    return;
                  }
                  const next = event.currentTarget.value.trim();
                  if (event.key !== "Enter" || !next) return;
                  event.preventDefault();
                  if (!card.labels.includes(next))
                    save({ labels: [...card.labels, next] });
                  setLabelling(false);
                }}
                placeholder={t("Add label")}
              />
            ) : card.labels.length < 5 ? (
              <button
                aria-label={t("Add label")}
                className="grid size-5 place-items-center rounded-[6px] border border-(--border-default) text-(--text-muted) outline-none hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:size-8"
                onClick={() => setLabelling(true)}
                type="button"
              >
                <IconPlus aria-hidden="true" className="size-3" />
              </button>
            ) : null}
          </div>
        </PanelProp>
        {card.estimate !== null || estimating ? (
          <PanelProp label={t("Estimate")}>
            <div className="flex items-center gap-1.5">
              <Input
                aria-label={t("Estimate in points")}
                autoFocus={estimating}
                className="-ml-1.5 h-7 w-16 border-transparent bg-transparent px-1.5 py-0 font-medium text-(--text-strong) text-[13px] shadow-none hover:bg-(--bg-hover) focus:bg-transparent md:text-[13px] dark:bg-transparent max-sm:h-10 max-sm:text-base"
                defaultValue={card.estimate ?? ""}
                inputMode="numeric"
                key={`${card.id}-estimate-${card.estimate}`}
                max={999}
                min={0}
                onBlur={(event) => {
                  const raw = event.target.value.trim();
                  const next = raw === "" ? null : Number(raw);
                  // The server takes whole points from 0 to 999; anything else goes back.
                  if (
                    next !== null &&
                    (!Number.isInteger(next) || next < 0 || next > 999)
                  ) {
                    event.target.value = String(card.estimate ?? "");
                    return;
                  }
                  if (next !== card.estimate) save({ estimate: next });
                }}
                placeholder={t("e.g. 3")}
                type="number"
              />
              <span className="text-(--text-muted) text-[13px]">
                {t("points")}
              </span>
            </div>
          </PanelProp>
        ) : null}
        <PanelProp label={t("Created", { context: "task" })}>
          <span className="block truncate text-(--text-muted) text-[13px]">
            {author ? `${author} · ` : ""}
            {whenTextPanel(card.createdAt)}
          </span>
        </PanelProp>
      </section>
      {plan.length > 0 ? (
        <section>
          <SectionTitle
            trailing={
              <span className="font-normal text-(--text-faint) tabular-nums">
                {done}/{plan.length}
              </span>
            }
          >
            {t("Subtasks")}
          </SectionTitle>
          <ul className="mt-1 flex flex-col">
            {plan.map((step, index) => {
              const finished = step.status === "completed";
              return (
                <li
                  className="flex min-h-9 items-center gap-2 px-1 py-1.5 text-[13px] leading-[18px]"
                  key={step.id ?? index}
                >
                  {finished ? (
                    <IconCircleCheck
                      aria-label={t("Done")}
                      className="size-4 shrink-0 text-(--text-success)"
                    />
                  ) : step.status === "in_progress" ? (
                    <StatusIcon status="in_progress" />
                  ) : (
                    <IconCircle
                      aria-hidden="true"
                      className="size-4 shrink-0 text-(--text-muted)"
                    />
                  )}
                  <span
                    className={cn(
                      "min-w-0 break-words",
                      finished ? "text-(--text-muted)" : "text-(--text-strong)",
                    )}
                  >
                    {step.content}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
