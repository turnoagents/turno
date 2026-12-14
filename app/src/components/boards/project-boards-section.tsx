import {
  BOARD_TEMPLATES,
  type BoardSummary,
  type BoardTemplateId,
} from "@openbot/shared/boards";
import {
  IconAlertTriangle,
  IconCalendar,
  IconCheck,
  IconLayoutGrid,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTimeline,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LoadingRows } from "@/components/ui/load-state";
import { createBoardMutationOptions } from "@/lib/boards/queries";
import { cn } from "@/lib/utils";
import { shortWhen } from "@/lib/when-label";
import { queryClient } from "@/query-client";

function templateIcon(id: string) {
  switch (id) {
    case "brainstorm":
      return IconLayoutGrid;
    case "retro":
    case "retrospective":
      return IconCheck;
    case "process-map":
    case "process":
      return IconTimeline;
    case "week":
    case "weekly":
      return IconCalendar;
    case "flow":
      return IconPlayerPlay;
    default:
      return IconLayoutGrid;
  }
}

export function ProjectBoardsSection({
  projectId,
  projectName,
  boards,
  pending,
  error,
  onRetry,
  retrying,
}: {
  projectId: string;
  projectName?: string;
  boards: BoardSummary[] | undefined;
  pending: boolean;
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [templateId, setTemplateId] = useState<BoardTemplateId | "">("");
  const createBoard = useMutation(createBoardMutationOptions(queryClient));
  const locale: "pt-BR" | "en" = i18n.language?.startsWith("en")
    ? "en"
    : "pt-BR";

  const filtered = useMemo(() => {
    const list = boards ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((b) => b.title.toLowerCase().includes(term));
  }, [boards, query]);

  const handleCreate = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    createBoard.mutate(
      {
        projectId,
        title: trimmed,
        ...(templateId ? { templateId } : {}),
        locale,
      },
      {
        onSuccess: ({ board }) => {
          setCreating(false);
          setTitle("");
          setTemplateId("");
          void navigate({
            to: "/projects/$projectId/boards/$boardId" as never,
            params: { projectId, boardId: board.id } as never,
          });
        },
      },
    );
  };

  return (
    <>
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="relative min-w-0 max-w-[260px] flex-1">
            <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("Search boards")}
              className="h-8 pl-8 text-[13px]"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search boards")}
              value={query}
            />
          </div>
          <Button
            className="h-8"
            onClick={() => setCreating(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("New board")}
          </Button>
        </div>

        {pending ? (
          <LoadingRows className="px-0" rows={2} />
        ) : error ? (
          <div
            className="flex flex-col items-center justify-center rounded-xl border border-(--border-default) bg-card px-6 py-12 text-center"
            role="alert"
          >
            <span className="mb-2.5 grid size-10 place-items-center rounded-[10px] bg-destructive/10 text-destructive">
              <IconAlertTriangle className="size-5" />
            </span>
            <p className="font-semibold text-[15px] text-foreground">
              {t("Couldn't load this project's boards.")}
            </p>
            <p className="mt-1 max-w-[360px] text-[12.5px] text-muted-foreground">
              {t("Try again in a moment. Your saved boards were not lost.")}
            </p>
            {onRetry ? (
              <Button
                className="mt-4 h-8"
                disabled={retrying}
                onClick={onRetry}
                size="sm"
                type="button"
                variant="outline"
              >
                <IconRefresh className="size-3.5" />
                {t("Try again")}
              </Button>
            ) : null}
          </div>
        ) : !boards || boards.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <span className="mb-2.5 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-muted-foreground">
              <IconLayoutGrid className="size-5" />
            </span>
            <p className="font-semibold text-[15px] text-foreground">
              {t("No boards yet")}
            </p>
            <p className="mt-1 max-w-[380px] text-[12.5px] text-muted-foreground">
              {t(
                "Create a board to brainstorm, map processes, or build flows with your agents.",
              )}
            </p>
            <Button
              className="mt-4 h-8"
              onClick={() => setCreating(true)}
              size="sm"
              type="button"
            >
              <IconPlus className="size-4" />
              {t("New board")}
            </Button>
          </div>
        ) : (
          <div>
            {filtered.map((board) => {
              const isFlow =
                (board as BoardSummary & { kind?: string }).kind === "flow";
              return (
                <Link
                  className={cn(
                    "flex h-[59px] items-center justify-between gap-3 rounded-lg px-2.5 outline-none transition-colors hover:bg-(--bg-selected) focus-visible:ring-2 focus-visible:ring-(--border-focus)",
                  )}
                  key={board.id}
                  params={{ projectId, boardId: board.id } as never}
                  to={"/projects/$projectId/boards/$boardId" as never}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <IconLayoutGrid className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-semibold text-[13.5px] text-foreground">
                          {board.title}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "mt-0.5 block truncate text-[12.5px] leading-4 tabular-nums",
                          isFlow
                            ? "text-blue-600 dark:text-blue-400"
                            : "text-muted-foreground",
                        )}
                      >
                        {isFlow
                          ? t("Flow · active")
                          : `${board.nodeCount} ${
                              board.nodeCount === 1 ? t("note") : t("notes")
                            } · v${board.currentVersion}`}
                      </span>
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                    {shortWhen(board.updatedAt, i18n.language)}
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <Dialog
        onOpenChange={(open) => {
          setCreating(open);
          if (!open) {
            setTitle("");
            setTemplateId("");
            createBoard.reset();
          }
        }}
        open={creating}
      >
        <DialogContent className="sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle>{t("New board")}</DialogTitle>
            {projectName ? (
              <p className="text-[12px] text-muted-foreground">
                {t("In {{project}}", {
                  project: projectName,
                })}
              </p>
            ) : null}
          </DialogHeader>
          <DialogBody className="mt-4 space-y-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="new-board-title">{t("Name")}</FieldLabel>
                <Input
                  id="new-board-title"
                  maxLength={200}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("e.g., Beta 21 retrospective")}
                  value={title}
                />
              </Field>
            </FieldGroup>

            <div>
              <p className="mb-2 font-medium text-[12.5px] text-muted-foreground">
                {t("Start with")}
              </p>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <button
                  className={cn(
                    "flex flex-col overflow-hidden rounded-xl border text-left transition-colors",
                    templateId === ""
                      ? "border-foreground ring-1 ring-foreground/15"
                      : "border-(--border-default) hover:border-border",
                  )}
                  onClick={() => setTemplateId("")}
                  type="button"
                >
                  <span className="grid h-16 place-items-center bg-muted/45 text-muted-foreground">
                    <IconPlus className="size-5" />
                  </span>
                  <span className="p-2.5">
                    <span className="block font-semibold text-[12.5px] text-foreground">
                      {t("Blank")}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {t("Start from scratch")}
                    </span>
                  </span>
                </button>
                {BOARD_TEMPLATES.map((template) => {
                  const Icon = templateIcon(template.id);
                  return (
                    <button
                      className={cn(
                        "flex flex-col overflow-hidden rounded-xl border text-left transition-colors",
                        templateId === template.id
                          ? "border-foreground ring-1 ring-foreground/15"
                          : "border-(--border-default) hover:border-border",
                      )}
                      key={template.id}
                      onClick={() => {
                        setTemplateId(template.id);
                        if (!title.trim()) setTitle(template.name[locale]);
                      }}
                      type="button"
                    >
                      <span className="grid h-16 place-items-center bg-muted/45 text-muted-foreground">
                        <Icon className="size-5" />
                      </span>
                      <span className="p-2.5">
                        <span className="block truncate font-semibold text-[12.5px] text-foreground">
                          {template.name[locale]}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                          {template.description[locale]}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {createBoard.error ? (
              <p className="text-destructive text-sm" role="alert">
                {createBoard.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setCreating(false)}
              type="button"
              variant="outline"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={!title.trim() || createBoard.isPending}
              onClick={handleCreate}
              type="button"
            >
              {createBoard.isPending ? t("Creating…") : t("Create board")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
