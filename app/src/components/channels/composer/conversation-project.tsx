import {
  IconCheck,
  IconFolder,
  IconFolderOff,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  type LinkableProject,
  linkableProjectsOptions,
  setConversationProject,
} from "@/lib/conversation/project";
import { cn } from "@/lib/utils";
import { BAR_ICON_BUTTON } from "./bar-extras";

/**
 * The project a 1:1 conversation works in (#746), as Figma "Conversa · Projeto na conversa" draws
 * it (quadros 4 e 5, 255:419376 and 255:420244; phone 256:438403 and 256:438720).
 *
 * Empty, it is a folder on the bar. Linked, it is a grey chip with the project's name and an "x"
 * that unlinks. Choosing opens "Projeto desta conversa": search, the projects, "Sem projeto" and
 * what the Bot receives. On a phone the same list is a sheet from the bottom, and the chip sits on
 * top of the message, where the bar has no room for it.
 *
 * Only a person's own conversation with ONE Bot has a project (the server refuses the rest), and a
 * customer's WhatsApp or Telegram conversation is never one of those.
 */
export function useConversationProject(channelId: string | undefined) {
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: Boolean(channelId),
  });
  const eligible = Boolean(
    channelId &&
      channel.data &&
      channel.data.agentIds.length === 1 &&
      !channel.data.delivery,
  );
  const projectId = eligible ? (channel.data?.projectId ?? null) : null;
  const projects = useQuery({
    ...linkableProjectsOptions(),
    enabled: eligible,
  });
  const linked =
    projectId === null
      ? null
      : (projects.data?.find((project) => project.id === projectId) ?? null);
  return { eligible, projectId, linked, projects };
}

function useChoose(channelId: string) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  return (projectId: string | null) => {
    setConversationProject(queryClient, channelId, projectId).catch(
      (error: unknown) => {
        toast.add({
          title:
            error instanceof Error && error.message
              ? error.message
              : t("Couldn't link this project."),
          type: "error",
        });
      },
    );
  };
}

function ProjectList({
  agentName,
  projects,
  loading,
  current,
  onChoose,
  large,
}: {
  agentName: string;
  projects: readonly LinkableProject[];
  loading: boolean;
  current: string | null;
  onChoose: (projectId: string | null) => void;
  /** The phone's sheet: the same list with taller rows and bigger type (Figma 256:438678). */
  large?: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle
    ? projects.filter((p) => p.name.toLocaleLowerCase().includes(needle))
    : projects;
  const row = cn(
    "flex w-full items-center gap-[8px] rounded-[8px] px-[8px] text-left text-(--text-default) outline-none hover:bg-(--bg-muted) focus-visible:bg-(--bg-muted) focus-visible:ring-2 focus-visible:ring-ring",
    large ? "h-[44px] gap-[10px] text-[15px]" : "h-[32px] text-[13px]",
  );
  const icon = large ? "size-[18px] shrink-0" : "size-[16px] shrink-0";
  return (
    <div
      className="flex flex-col gap-[2px]"
      data-testid="conversation-project-list"
    >
      <div
        className={cn(
          "flex w-full items-center gap-[8px] rounded-[8px] bg-(--bg-muted) px-[10px]",
          large ? "h-[40px]" : "h-[32px]",
        )}
      >
        <IconSearch
          aria-hidden
          className={cn(
            "shrink-0 text-(--text-faint)",
            large ? "size-4" : "size-[14px]",
          )}
          stroke={1.75}
        />
        <input
          aria-label={t("Search project")}
          className={cn(
            "min-w-0 flex-1 bg-transparent text-(--text-default) outline-none placeholder:text-(--text-faint)",
            large ? "text-[15px]" : "text-[13px]",
          )}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Search project")}
          value={query}
        />
      </div>
      <div className="flex max-h-[220px] flex-col gap-[2px] overflow-y-auto">
        {loading && projects.length === 0 ? (
          <p className="px-[8px] py-[8px] text-(--text-muted) text-[12.5px]">
            {t("Loading…")}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-[8px] py-[8px] text-(--text-muted) text-[12.5px]">
            {needle
              ? t("No project with that name.")
              : t("You don't have any projects yet.")}
          </p>
        ) : (
          shown.map((project) => {
            const selected = project.id === current;
            return (
              <button
                aria-pressed={selected}
                className={cn(row, selected && "bg-(--bg-muted) font-medium")}
                data-testid="conversation-project-option"
                key={project.id}
                onClick={() => onChoose(project.id)}
                type="button"
              >
                <IconFolder aria-hidden className={icon} stroke={1.5} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {selected ? (
                  <IconCheck
                    aria-hidden
                    className="size-[14px] shrink-0 text-(--text-accent)"
                    stroke={2}
                  />
                ) : null}
              </button>
            );
          })
        )}
      </div>
      <div className="my-[2px] h-px w-full bg-(--border-default)" />
      <button
        aria-pressed={current === null}
        className={row}
        data-testid="conversation-project-none"
        onClick={() => onChoose(null)}
        type="button"
      >
        <IconFolderOff aria-hidden className={icon} stroke={1.5} />
        <span className="min-w-0 flex-1 truncate">{t("No project")}</span>
      </button>
      <p
        className={cn(
          "px-[8px] py-[6px] text-(--text-faint)",
          large
            ? "text-[12.5px] leading-[18px]"
            : "text-[11.5px] leading-[16px]",
        )}
      >
        {t(
          "{{name}} receives the project's Instructions and the list of its files, not their content. It applies from the next message.",
          { name: agentName },
        )}
      </p>
    </div>
  );
}

/** The folder, or the linked project's chip, on the bar (desktop) and as a row in the phone's "+". */
export function ConversationProject({
  channelId,
  agentName,
  disabled,
  bare,
}: {
  channelId: string;
  agentName: string;
  disabled?: boolean;
  /** Inside the phone's "+" menu: a full-width row that opens the sheet. */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement | null>(null);
  const { eligible, projectId, linked, projects } =
    useConversationProject(channelId);
  const choose = useChoose(channelId);
  if (!eligible) return null;
  const pick = (id: string | null) => {
    setOpen(false);
    if (id !== projectId) choose(id);
  };
  const label = t("Project for this conversation");
  const list = (
    <ProjectList
      agentName={agentName}
      current={projectId}
      large={mobile}
      loading={projects.isPending}
      onChoose={pick}
      projects={projects.data ?? []}
    />
  );
  const title = t("This conversation's project");
  /*
   * WHERE IT SITS DECIDES THE BUTTON, THE SCREEN DECIDES THE WINDOW (as the "Auto" pill does). The
   * phone's "+" gets a named row; the bar gets the folder or the chip. Below the phone breakpoint
   * the list is a sheet from the bottom, above it a popover anchored to the button.
   */
  const trigger = bare ? (
    <Button
      aria-label={label}
      className="h-9 w-full justify-start gap-2 px-2 font-normal"
      data-slot="composer-project"
      disabled={disabled}
      onClick={() => setOpen(true)}
      size="sm"
      title={label}
      type="button"
      variant="ghost"
    >
      <IconFolder aria-hidden className="size-4" stroke={1.5} />
      <span>{t("Project")}</span>
      <span className="ml-auto max-w-[60%] truncate text-(--text-muted)">
        {linked?.name ?? t("No project")}
      </span>
    </Button>
  ) : linked ? (
    <span
      className="flex h-[30px] min-w-0 max-w-[200px] shrink-0 items-center gap-[5px] rounded-full bg-(--bg-muted) pr-[6px] pl-[10px] text-(--text-default) text-[12.5px]"
      data-slot="composer-project"
      data-testid="conversation-project-chip"
    >
      <button
        aria-label={`${label}: ${linked.name}`}
        className="flex min-w-0 items-center gap-[5px] rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        disabled={disabled}
        onClick={() => setOpen(true)}
        title={label}
        type="button"
      >
        <IconFolder aria-hidden className="size-[14px] shrink-0" stroke={1.5} />
        <span className="truncate">{linked.name}</span>
      </button>
      <button
        aria-label={t("Unlink {{name}}", { name: linked.name })}
        className="grid size-[18px] shrink-0 place-items-center rounded-full text-(--text-muted) outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="conversation-project-unlink"
        disabled={disabled}
        onClick={() => choose(null)}
        title={t("No project")}
        type="button"
      >
        <IconX aria-hidden className="size-[12px]" stroke={2} />
      </button>
    </span>
  ) : (
    <Button
      aria-label={label}
      className={BAR_ICON_BUTTON}
      data-slot="composer-project"
      disabled={disabled}
      onClick={() => setOpen(true)}
      size="icon"
      title={label}
      type="button"
      variant="ghost"
    >
      <IconFolder aria-hidden className="size-5" stroke={1.5} />
    </Button>
  );
  if (mobile) {
    return (
      <>
        {trigger}
        <Sheet onOpenChange={setOpen} open={open}>
          <SheetContent
            className="gap-[8px] rounded-t-[18px] border border-(--border-default) bg-popover px-[16px] pt-[10px] pb-6"
            showCloseButton={false}
            side="bottom"
          >
            <div
              aria-hidden
              className="mx-auto h-[4px] w-[36px] rounded-full bg-(--border-strong)"
            />
            <SheetTitle className="font-semibold text-(--text-strong) text-[17px]">
              {title}
            </SheetTitle>
            {list}
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <>
      <span className="flex min-w-0 shrink-0" ref={anchor}>
        {trigger}
      </span>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverContent
          align="start"
          anchor={anchor}
          className="w-[296px] max-w-[calc(100vw-1.5rem)] gap-[2px] rounded-[12px] border border-(--border-default) bg-(--bg-surface) p-[6px] shadow-[0_8px_12px_rgba(0,0,0,0.12)]"
          side="top"
          sideOffset={8}
        >
          <PopoverTitle className="px-[8px] py-[6px] font-medium text-(--text-muted) text-[12px]">
            {title}
          </PopoverTitle>
          {list}
        </PopoverContent>
      </Popover>
    </>
  );
}

/** On a phone, the linked project rides on top of the message (Figma 256:438986). */
export function ConversationProjectChipMobile({
  channelId,
  disabled,
}: {
  channelId: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const { linked } = useConversationProject(channelId);
  const choose = useChoose(channelId);
  if (!mobile || !linked) return null;
  return (
    <div className="flex px-[12px] pt-[10px]">
      <span
        className="flex h-[28px] min-w-0 max-w-full items-center gap-[5px] rounded-full bg-(--bg-muted) pr-[6px] pl-[10px] text-(--text-default) text-[13px]"
        data-testid="conversation-project-chip-mobile"
      >
        <IconFolder aria-hidden className="size-[14px] shrink-0" stroke={1.5} />
        <span className="truncate">{linked.name}</span>
        <button
          aria-label={t("Unlink {{name}}", { name: linked.name })}
          className="grid size-[18px] shrink-0 place-items-center rounded-full text-(--text-muted) outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
          disabled={disabled}
          onClick={() => choose(null)}
          type="button"
        >
          <IconX aria-hidden className="size-[12px]" stroke={2} />
        </button>
      </span>
    </div>
  );
}
