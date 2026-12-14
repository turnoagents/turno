import {
  IconChevronDown,
  IconCircleCheck,
  IconPlus,
  IconShieldCheck,
  IconTargetArrow,
} from "@tabler/icons-react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ConversationApprovals } from "@/components/approvals/conversation-approvals";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { approvalInboxOptions, approvalMode } from "@/lib/approvals";
import { fullAccessStateOptions } from "@/lib/conversation/full-access";
import { cn } from "@/lib/utils";
import {
  GOAL_MAX_LENGTH,
  type GoalFailure,
  useConversationGoal,
} from "./use-conversation-goal";

/** The slim, grey 32 px control every button in the message bar shares (design system, 20/11). */
export const BAR_ICON_BUTTON =
  "size-8 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/**
 * What a row inside the "+" menu needs to open a popover of its own. The menu closes first and the
 * popover opens on the next frame, anchored to the "+" button, so the two are never on screen
 * together; closing it returns focus to the "+". The menu stays mounted while closed, because the
 * popover's state lives in the row.
 */
type MoreMenuLink = {
  anchor: RefObject<HTMLElement | null>;
  closeMenu: () => void;
};
const MoreMenuContext = createContext<MoreMenuLink | null>(null);

export function GoalChip({
  goal,
  onSave,
  disabled,
  bare,
  failure = null,
  onFailureSeen,
  done = false,
  completedLine,
  onConclude,
  onReopen,
}: {
  goal: string;
  /** The goal has been marked done. Concluding is a state, not a deletion: the words stay. */
  done?: boolean;
  /** "Concluído por Ana em 16 de novembro", already worded; empty when there is nothing to add. */
  completedLine?: string;
  /** Mark the goal done, with the words in the field. */
  onConclude?: (goal: string) => void;
  onReopen?: () => void;
  /** The save that was refused: its text comes back into the field with the reason under it. */
  failure?: GoalFailure | null;
  onFailureSeen?: () => void;
  onSave: (goal: string) => void;
  disabled?: boolean;
  /** Inside the "+" menu: the full-width row instead of the outlined chip. */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(goal);
  const [open, setOpen] = useState(false);
  const menu = useContext(MoreMenuContext);
  const inMenu = Boolean(bare && menu);
  useEffect(() => {
    if (open && !failure) setDraft(goal);
  }, [open, goal, failure]);
  useEffect(() => {
    if (!failure) return;
    setDraft(failure.text);
    setOpen(true);
  }, [failure]);
  return (
    <Popover
      onOpenChange={(next) => {
        if (next && inMenu && menu) {
          // From the "+" menu: close the menu now, open the popover on the next frame.
          menu.closeMenu();
          requestAnimationFrame(() => setOpen(true));
          return;
        }
        setOpen(next);
        if (!next) onFailureSeen?.();
      }}
      open={open}
    >
      {/*
       * THE ICON ALONE, WITH THE WORDS IN A TOOLTIP. On the bar this chip shared its width with the
       * message, and "Objective" is a second label competing with the thing being written. The
       * words stay reachable for anyone who hovers or uses a screen reader, and the chip still
       * shows the goal itself once there is one, because that is the state somebody needs to see
       * without asking.
       *
       * THE SAME TOOLTIP AS EVERY OTHER CONTROL ON THE BAR (CEO, 05/12). Attach, permissions, send
       * and the "+" all name themselves with the system's own tooltip (`title`); this one drew the
       * app's pill, so two controls side by side answered a hover in two styles. The system's opens
       * under the pointer, so it does not cover the line being written either.
       */}
      <PopoverTrigger
        render={
          <Button
            aria-label={
              goal ? (done ? `${goal} (${t("Done")})` : goal) : t("Objective")
            }
            title={t("Objective")}
            className={cn(
              bare
                ? "h-9 w-full justify-start gap-2 px-2 font-normal"
                : goal
                  ? "h-8 max-w-40 shrink-0 gap-1.5 rounded-full bg-(--bg-muted) px-2.5 font-normal text-foreground hover:bg-(--bg-hover)"
                  : BAR_ICON_BUTTON,
              bare && (goal ? "text-foreground" : "text-muted-foreground"),
            )}
            data-slot="composer-goal"
            data-filled={goal ? "true" : undefined}
            disabled={disabled}
            size={bare || goal ? "sm" : "icon"}
            type="button"
            variant="ghost"
          />
        }
      >
        {done && goal ? (
          <IconCircleCheck
            aria-hidden
            className="size-5 shrink-0 text-emerald-600 dark:text-emerald-400"
            stroke={1.5}
          />
        ) : (
          <IconTargetArrow
            aria-hidden
            className="size-5 shrink-0"
            stroke={1.5}
          />
        )}
        {/*
         * The words only where there is room for them: inside the "+" menu, which is a list of
         * named rows, or once a goal exists, because that is the state somebody needs to see
         * without asking. Empty on the bar, it is the icon alone.
         */}
        {bare || goal ? (
          <span className="truncate">{goal || t("Objective")}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        anchor={inMenu ? menu?.anchor : undefined}
        finalFocus={inMenu ? menu?.anchor : undefined}
        side="top"
      >
        <PopoverTitle>{t("Conversation goal")}</PopoverTitle>
        <PopoverDescription>
          {t(
            "The end state this conversation should reach. The agent works until it gets there, and at the end it or you marks it done.",
          )}
        </PopoverDescription>
        {failure ? (
          <p className="text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(draft);
            setOpen(false);
          }}
        >
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the popover opened to type this
            autoFocus
            aria-label={t("Conversation goal")}
            className="min-h-16 resize-none rounded-md border border-input bg-transparent px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            maxLength={GOAL_MAX_LENGTH}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                onSave(draft);
                setOpen(false);
              }
            }}
            placeholder={t("e.g. Close the monthly report")}
            value={draft}
          />
          {goal && (onConclude || onReopen) ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-muted px-2.5 py-2">
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                {done ? (
                  <IconCircleCheck
                    aria-hidden
                    className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full bg-amber-500"
                  />
                )}
                <span className="[overflow-wrap:anywhere]">
                  {done ? completedLine || t("Done") : t("In progress")}
                </span>
              </span>
              {done ? (
                onReopen ? (
                  <Button
                    onClick={() => {
                      onReopen();
                      setOpen(false);
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("Reopen")}
                  </Button>
                ) : null
              ) : onConclude ? (
                <Button
                  onClick={() => {
                    onConclude(draft);
                    setOpen(false);
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("Mark the goal as done")}
                </Button>
              ) : null}
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            {goal ? (
              <Button
                onClick={() => {
                  onSave("");
                  setOpen(false);
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("Clear")}
              </Button>
            ) : null}
            <Button size="sm" type="submit">
              {t("Save")}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The shield (#625). The pill names the mode — Auto or Manual — and opens the mode, what this
 * conversation already allows and the way to every rule. On a phone the panel is a bottom sheet
 * over the dimmed conversation, as the 01/12 Figma draws it.
 *
 * Without a QueryClient (the site preview, and a test that draws only the bar) there is no inbox to
 * read and no panel to open: the same control stays a plain link to Settings, as it always was.
 */
export function PermissionsLink({
  bare,
  approvals,
}: {
  bare?: boolean;
  approvals?: { threadId?: string; agentIds: readonly string[] };
}) {
  const client = useContext(QueryClientContext);
  return client ? (
    <PermissionsWithPanel bare={bare} approvals={approvals} />
  ) : (
    <PermissionsFallback bare={bare} />
  );
}

function PermissionsFallback({ bare }: { bare?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter({ warn: false });
  const label = t("Permissions and approvals");
  return (
    <Button
      aria-label={label}
      className={
        bare
          ? "h-9 w-full justify-start gap-2 px-2 font-normal"
          : BAR_ICON_BUTTON
      }
      data-slot="composer-permissions"
      nativeButton={false}
      render={
        <a
          href="/settings/approvals"
          onClick={(event) => {
            if (!router || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            void router.navigate({ to: "/settings/approvals" });
          }}
        />
      }
      size="sm"
      title={label}
      variant="ghost"
    >
      <IconShieldCheck aria-hidden="true" className="size-4" stroke={1.5} />
      {bare ? <span>{label}</span> : null}
    </Button>
  );
}

/**
 * Effective mode shown in the composer pill (#744): shows "full" while per-conversation Full
 * Access is active, and reverts to the agent's saved mode as soon as it ends.
 */
export function effectiveComposerMode(
  savedMode: "full" | "manual" | "auto",
  fullAccess: { active: boolean } | null | undefined,
): "full" | "manual" | "auto" {
  return fullAccess?.active ? "full" : savedMode;
}

function PermissionsWithPanel({
  bare,
  approvals,
}: {
  bare?: boolean;
  approvals?: { threadId?: string; agentIds: readonly string[] };
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const inbox = useQuery({
    ...approvalInboxOptions(),
    refetchInterval: false,
  });
  const label = t("Permissions and approvals");
  /*
   * THE CONVERSATION'S BOT, WHEN THERE IS ONE (#667). The pill names that Bot's mode, the one the
   * panel writes; read from the general mode, it said Auto after the Bot was set to Full access.
   */
  const agentId =
    approvals?.agentIds.length === 1 ? approvals.agentIds[0] : undefined;
  const threadId = approvals?.threadId;
  const fullAccess = useQuery({
    ...fullAccessStateOptions(threadId ?? "", agentId ?? ""),
    enabled: Boolean(threadId && agentId),
  });
  const chosen = effectiveComposerMode(
    approvalMode(inbox.data, agentId),
    fullAccess.data,
  );
  const mode = t(
    chosen === "full" ? "Full access" : chosen === "manual" ? "Manual" : "Auto",
  );
  const className = bare
    ? "h-9 w-full justify-start gap-2 px-2 font-normal"
    : "h-8 gap-1.5 rounded-full border border-(--border-strong) bg-(--bg-hover) px-2.5 font-medium text-xs text-(--text-default) hover:bg-(--bg-selected)";
  const trigger = (
    <Button
      aria-label={label}
      className={className}
      data-slot="composer-permissions"
      size="sm"
      title={label}
      type="button"
      variant="ghost"
    >
      <IconShieldCheck aria-hidden="true" className="size-4" stroke={1.5} />
      {bare ? <span>{label}</span> : null}
      <span
        className={cn(
          "text-(--text-muted)",
          bare && "ml-auto",
          !bare && "text-(--text-strong)",
        )}
      >
        {mode}
      </span>
      <IconChevronDown
        aria-hidden="true"
        className="size-3 text-(--text-muted)"
        stroke={2}
      />
    </Button>
  );
  const panel = (
    <ConversationApprovals agentId={agentId} threadId={approvals?.threadId} />
  );
  if (mobile) {
    return (
      <Sheet>
        <SheetTrigger render={trigger} />
        <SheetContent
          className="gap-0 rounded-t-[18px] border border-(--border-default) bg-popover p-2 pb-6"
          showCloseButton={false}
          side="bottom"
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          {panel}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        className="max-h-[min(32rem,var(--available-height))] w-[360px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-[14px] border border-(--border-default) bg-popover p-2 shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
        side="top"
        sideOffset={8}
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/** Narrow screens: the secondary controls fold into one "+" next to the paperclip. */
export function MoreMenu({
  children,
  disabled,
}: {
  children: React.ReactNode;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  // Set when a row closes the menu to open its own popover: the menu then must not take the focus
  // back to the "+" as its close animation ends, because the popover already holds it.
  const handedOff = useRef(false);
  const link = useRef<MoreMenuLink>({
    anchor,
    closeMenu: () => {
      handedOff.current = true;
      setOpen(false);
    },
  });
  return (
    <Popover
      onOpenChange={(next) => {
        if (next) handedOff.current = false;
        setOpen(next);
      }}
      open={open}
    >
      <PopoverTrigger
        render={
          <Button
            aria-label={t("More message options")}
            ref={anchor}
            className={BAR_ICON_BUTTON}
            data-slot="composer-more"
            disabled={disabled}
            size="icon"
            title={t("More message options")}
            type="button"
            variant="ghost"
          />
        }
      >
        <IconPlus aria-hidden className="size-5" stroke={1.5} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(34rem,var(--available-height))] w-80 max-w-[calc(100vw-1.5rem)] gap-0.5 overflow-y-auto p-1"
        finalFocus={() => !handedOff.current}
        keepMounted
        side="top"
      >
        <MoreMenuContext.Provider value={link.current}>
          {children}
        </MoreMenuContext.Provider>
      </PopoverContent>
    </Popover>
  );
}

/** The chip wired to the conversation's goal. Only rendered with a conversation behind it. */
function ConnectedGoal({
  channelId,
  disabled,
  bare,
}: {
  channelId: string;
  disabled?: boolean;
  bare?: boolean;
}) {
  const {
    goal,
    done,
    completedAt,
    completedByName,
    conclude,
    reopen,
    save,
    failure,
    clearFailure,
  } = useConversationGoal(channelId);
  const { t } = useTranslation();
  const day = completedAt
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage ?? "en", {
        day: "numeric",
        month: "long",
      }).format(new Date(completedAt))
    : "";
  // "Done by Ana on November 16", or without the name when the server does not say it.
  const completedLine = !day
    ? ""
    : completedByName
      ? t("Done by {{name}} on {{date}}", { name: completedByName, date: day })
      : t("Done on {{date}}", { date: day });
  return (
    <GoalChip
      bare={bare}
      completedLine={completedLine}
      disabled={disabled}
      done={done}
      failure={failure}
      goal={goal}
      onConclude={conclude}
      onFailureSeen={clearFailure}
      onReopen={reopen}
      onSave={save}
    />
  );
}

/** Without a query client (a bare tree) there is nowhere to read or save a goal, so no chip. */
export function ConversationGoal(props: {
  channelId: string;
  disabled?: boolean;
  bare?: boolean;
}) {
  const client = useContext(QueryClientContext);
  return client ? <ConnectedGoal {...props} /> : null;
}
