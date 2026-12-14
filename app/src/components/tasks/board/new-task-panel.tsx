import { IconCalendar } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PanelBody,
  PanelFooter,
  PanelSheet,
} from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  type Assignee,
  type BoardCard,
  CARD_PRIORITIES,
  CARD_STATUSES,
  type CardPriority,
  type CardStatus,
  canStart,
  createCardMutationOptions,
  PRIORITY_NAME,
  STATUS_NAME,
  startCardMutationOptions,
  updateCardMutationOptions,
} from "@/lib/board/cards";
import { formatDay, parseDay } from "@/lib/board/dates";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { queryClient } from "@/query-client";
import { AssigneeAvatar } from "./assignee-avatar";
import { StatusIcon } from "./board-icons";
import { reportMoveError } from "./report";

const NO_ONE = "none";
const NO_PROJECT = "__none";

/**
 * New task in the same 440 panel as the rest of the detail (#702), not a centred dialog: the form is
 * long, the board stays visible beside it, and Cancel returns to exactly the column that was open.
 * The fields are the ones the create route knows; the rest (description, priority, labels, due) is
 * saved with one PATCH after the card exists, so the two writes still make one task.
 *
 * "Start now" is off by default: the card lands in the chosen column and waits. On, it is created in
 * To do and the assigned agent starts on it at once, opening the conversation that follows.
 */
export function NewTaskPanel({
  assignees,
  labels: knownLabels,
  onOpenChange,
  open,
  projectId,
  status = "backlog",
}: {
  assignees: Assignee[];
  labels: string[];
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projectId: string | null;
  /** The column whose + opened the panel; the page's button opens Backlog. */
  status?: CardStatus;
}) {
  const { t, i18n } = useTranslation();
  const create = useMutation(createCardMutationOptions(queryClient));
  const update = useMutation(updateCardMutationOptions(queryClient));
  const start = useMutation(startCardMutationOptions(queryClient));
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [assignee, setAssignee] = useState(NO_ONE);
  const [priority, setPriority] = useState<CardPriority>("media");
  const [dueOn, setDueOn] = useState("");
  const projects = useQuery(projectListQueryOptions());
  const [project, setProject] = useState(projectId ?? NO_PROJECT);
  const [labels, setLabels] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [chosenStatus, setChosenStatus] = useState<CardStatus>(status);
  const [startNow, setStartNow] = useState(false);
  const busy = create.isPending || update.isPending || start.isPending;
  // The column whose + opened it decides where the card starts; sync project filter too.
  useEffect(() => {
    if (!open) return;
    setChosenStatus(status);
    setProject(projectId ?? NO_PROJECT);
  }, [open, status, projectId]);

  const reset = () => {
    setTitle("");
    setBody("");
    setAssignee(NO_ONE);
    setPriority("media");
    setDueOn("");
    setProject(projectId ?? NO_PROJECT);
    setLabels([]);
    setLabel("");
    setStartNow(false);
    setChosenStatus(status);
    create.reset();
    update.reset();
    start.reset();
  };
  const close = () => {
    if (busy) return;
    reset();
    onOpenChange(false);
  };
  const chosenAssignee = (): Pick<Assignee, "kind" | "id"> | null => {
    if (assignee === NO_ONE) return null;
    const [kind, ...rest] = assignee.split(":");
    return { kind: kind as "agent" | "person", id: rest.join(":") };
  };
  const submit = () => {
    const clean = title.trim();
    if (!clean || busy) return;
    const parsedDueOn = dueOn.trim() ? parseDay(dueOn, i18n.language) : null;
    if (parsedDueOn === undefined) {
      toast.add({ title: t("Enter a valid due date."), type: "error" });
      return;
    }
    const who = chosenAssignee();
    // "Start now" needs an agent that can start; without one the card is created like any other.
    const willStart = startNow && who?.kind === "agent";
    create.mutate(
      {
        title: clean,
        status: willStart ? "todo" : chosenStatus,
        projectId: project === NO_PROJECT ? null : project,
        assignee: who,
      },
      {
        onError: reportMoveError,
        onSuccess: (created: BoardCard) => {
          const fields = {
            ...(body.trim() ? { bodyMd: body.trim() } : {}),
            ...(priority !== "media" ? { priority } : {}),
            ...(labels.length > 0 ? { labels } : {}),
            ...(parsedDueOn ? { dueOn: parsedDueOn } : {}),
          };
          const afterSave = () => {
            close();
            if (willStart && canStart({ ...created, status: "todo" }))
              start.mutate(created.id, { onError: reportMoveError });
          };
          if (Object.keys(fields).length === 0) afterSave();
          else
            update.mutate(
              { id: created.id, ...fields },
              {
                onError: (err) => {
                  reportMoveError(err);
                  close();
                },
                onSuccess: afterSave,
              },
            );
        },
      },
    );
  };

  return (
    <PanelSheet
      footer={
        <PanelFooter
          hint={
            <span className="flex items-center gap-1">
              <kbd className="rounded border border-border px-1 text-[11px]">
                ⌘
              </kbd>
              <kbd className="rounded border border-border px-1 text-[11px]">
                ↵
              </kbd>
              {t("creates")}
            </span>
          }
        >
          <Button
            disabled={busy}
            onClick={close}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={!title.trim() || busy}
            onClick={submit}
            type="button"
          >
            {busy ? t("Creating…") : t("Create task")}
          </Button>
        </PanelFooter>
      }
      headerTitle={t("New task")}
      onClose={close}
      open={open}
      title={t("New task")}
    >
      <PanelBody>
        <form
          className="flex flex-col gap-4"
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] text-muted-foreground">
              {t("Title")}
            </span>
            <Input
              aria-label={t("Title of the new task")}
              autoFocus
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("What needs doing?")}
              value={title}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] text-muted-foreground">
              {t("What to do")}
            </span>
            <Textarea
              aria-label={t("What to do")}
              maxLength={20000}
              onChange={(event) => setBody(event.target.value)}
              placeholder={t(
                "Write it as a colleague would. An agent reads this and works from it.",
              )}
              rows={4}
              value={body}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] text-muted-foreground">
              {t("Assignee")}
            </span>
            <Select
              onValueChange={(value) => value && setAssignee(value)}
              value={assignee}
            >
              <SelectTrigger aria-label={t("Assignee")} className="w-full">
                <SelectValue>
                  {assignee === NO_ONE
                    ? t("No one")
                    : (assignees.find(
                        (item) => `${item.kind}:${item.id}` === assignee,
                      )?.name ?? t("No one"))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ONE}>{t("No one")}</SelectItem>
                {assignees.map((item) => (
                  <SelectItem
                    key={`${item.kind}:${item.id}`}
                    value={`${item.kind}:${item.id}`}
                  >
                    <AssigneeAvatar assignee={item} size={18} />
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] text-muted-foreground">
              {t("Priority")}
            </span>
            <SegmentedControl
              aria-label={t("Priority")}
              onValueChange={(value) => setPriority(value as CardPriority)}
              options={[...CARD_PRIORITIES].reverse().map((value) => ({
                id: value,
                label: t(PRIORITY_NAME[value]),
              }))}
              value={priority}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] text-muted-foreground">
                {t("Status", { context: "task" })}
              </span>
              <Select
                onValueChange={(value) =>
                  value && setChosenStatus(value as CardStatus)
                }
                value={chosenStatus}
              >
                <SelectTrigger
                  aria-label={t("Status", { context: "task" })}
                  className="w-full"
                >
                  <SelectValue>
                    <StatusIcon status={chosenStatus} />
                    {t(STATUS_NAME[chosenStatus])}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CARD_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      <StatusIcon status={value} />
                      {t(STATUS_NAME[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] text-muted-foreground">
                {t("Due date", { context: "task" })}
              </span>
              <span className="relative">
                <IconCalendar
                  aria-hidden="true"
                  className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
                />
                <Input
                  aria-label={t("Due date", { context: "task" })}
                  className="pl-8"
                  inputMode="numeric"
                  onChange={(event) => setDueOn(event.target.value)}
                  onBlur={() => {
                    const parsed = parseDay(dueOn, i18n.language);
                    if (parsed === undefined) setDueOn("");
                    else if (typeof parsed === "string")
                      setDueOn(formatDay(parsed, i18n.language));
                  }}
                  placeholder={formatDay("2026-11-15", i18n.language)
                    .replace(
                      "2026",
                      i18n.language.toLowerCase().startsWith("pt")
                        ? "aaaa"
                        : "yyyy",
                    )
                    .replace("11", "mm")
                    .replace("15", "dd")}
                  value={dueOn}
                />
              </span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] text-muted-foreground">
                {t("Project")}
              </span>
              <Select
                onValueChange={(value) => value && setProject(value)}
                value={project}
              >
                <SelectTrigger aria-label={t("Project")} className="w-full">
                  <SelectValue>
                    {project === NO_PROJECT
                      ? t("No project")
                      : (projects.data?.find(
                          (candidate) => candidate.id === project,
                        )?.name ?? t("No project"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PROJECT}>{t("No project")}</SelectItem>
                  {(projects.data ?? []).map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] text-muted-foreground">
                {t("Labels")}
              </span>
              <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-md border border-border p-1">
                {labels.map((item) => (
                  <button
                    aria-label={t("Remove label {{label}}", { label: item })}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-foreground/5 px-1.5 text-xs font-medium text-foreground/70 hover:bg-foreground/10"
                    key={item}
                    onClick={() =>
                      setLabels(labels.filter((other) => other !== item))
                    }
                    type="button"
                  >
                    {item} ×
                  </button>
                ))}
                <input
                  aria-label={t("Add label")}
                  className="min-w-16 flex-1 bg-transparent px-1 text-sm outline-none"
                  list="new-task-labels"
                  maxLength={24}
                  onChange={(event) => setLabel(event.target.value)}
                  onKeyDown={(event) => {
                    const next = label.trim();
                    if (event.key !== "Enter" || !next) return;
                    event.preventDefault();
                    if (!labels.includes(next) && labels.length < 5)
                      setLabels([...labels, next]);
                    setLabel("");
                  }}
                  placeholder={t("Add label")}
                  value={label}
                />
                <datalist id="new-task-labels">
                  {knownLabels.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </div>
            </div>
          </div>
          <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
            <span className="flex flex-col gap-0.5">
              <span className="font-medium text-sm">{t("Start now")}</span>
              <span className="text-muted-foreground text-xs">
                {t(
                  "The agent starts as soon as it is created. Off, the task waits in To do.",
                )}
              </span>
            </span>
            <Switch
              aria-label={t("Start now")}
              checked={startNow}
              onCheckedChange={setStartNow}
            />
          </div>
        </form>
      </PanelBody>
    </PanelSheet>
  );
}
