import { connectorName, readToolName } from "@openbot/shared/tool-name";
import {
  IconChevronRight,
  IconCircleCheck,
  IconListDetails,
  IconSend,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { decideApprovalMutationOptions } from "@/lib/approvals";
import { formatMessageTime } from "@/lib/channels/message-time";
import {
  type GroupMessage,
  groupKeys,
  type SpacePendingApproval,
  type SpaceWorkStep,
} from "@/lib/groups";
import { type SpaceWorkTarget, useSpaceWork } from "@/lib/space-work";
import { ChannelAvatar } from "./avatar";
import { closeSpacePeoplePanel } from "./group-people";

/*
 * "VER O TRABALHO" NOS ESPAÇOS (Figma Espaços, quadros 1, 2, 3, 5, 6 e 7, aprovados em 05/12, #743).
 * O espaço guarda só as respostas; o que o agente fez para chegar nelas abre aqui, ao lado da
 * conversa no computador e numa folha de baixo no celular. Só a pessoa dona do turno vê os passos:
 * o servidor já filtra (`/api/groups/:id/.../work`), e o painel desenha o que vier.
 */

type OpenWork = {
  channelId: string;
  target: SpaceWorkTarget;
  agentId: string;
  agentName: string;
};

let openWork: OpenWork | null = null;
const listeners = new Set<() => void>();
function setOpenWork(next: OpenWork | null) {
  openWork = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the work panel for one Bot answer, or for the Bot working now. */
export function openSpaceWork(next: OpenWork) {
  closeSpacePeoplePanel();
  setOpenWork(next);
}
/** Closes the work panel, so another panel (people) can take the same place. */
export function closeSpaceWork() {
  if (openWork) setOpenWork(null);
}
function useOpenWork(channelId: string): OpenWork | null {
  const current = useSyncExternalStore(
    subscribe,
    () => openWork,
    () => null,
  );
  return current?.channelId === channelId ? current : null;
}

/** "7 min", "40 s": the length of a turn, rounded the way the Figma writes it. */
export function workDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.round(seconds / 60)} min`;
}

function stepCount(n: number) {
  return n === 1
    ? i18n.t("{{count}} step taken", { count: n })
    : i18n.t("{{count}} steps taken", { count: n });
}

function clock(at: string | null | undefined): string {
  return formatMessageTime(at ?? undefined) ?? "";
}

/** Quadro 1: the chip under a Bot's answer, "Ver o trabalho · 9 passos · 7 min". */
export function SpaceWorkChip({
  channelId,
  message,
  agentName,
}: {
  channelId: string;
  message: GroupMessage;
  agentName: string;
}) {
  const { t } = useTranslation();
  const work = message.work;
  if (!work || !message.agentId) return null;
  const agentId = message.agentId;
  const detail = [
    work.steps > 0 ? stepCount(work.steps) : null,
    work.durationMs > 0 ? workDuration(work.durationMs) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      className="flex max-w-full items-center gap-[6px] self-start rounded-[8px] border border-(--border-default) bg-(--bg-selected) px-[8px] py-[5px] text-[12px] leading-normal outline-none hover:brightness-[0.98] focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="space-work-chip"
      onClick={() =>
        openSpaceWork({ channelId, target: message.id, agentId, agentName })
      }
      type="button"
    >
      <IconListDetails className="size-[14px] shrink-0 text-(--text-muted)" />
      <span className="shrink-0 font-semibold text-(--text-strong)">
        {t("See the work")}
      </span>
      {detail ? (
        <span className="min-w-0 truncate text-(--text-muted) tabular-nums">
          {detail}
        </span>
      ) : null}
      <IconChevronRight className="size-[12px] shrink-0 text-(--text-muted)" />
    </button>
  );
}

/** Quadro 3: the brief a Bot hands to another with @, inside the line that passes it. */
export function SpaceHandoffBrief({
  brief,
  toName,
}: {
  brief: NonNullable<GroupMessage["handoffBrief"]>;
  toName: string;
}) {
  const { t } = useTranslation();
  const rows: [string, string][] = [
    [t("Objective"), brief.goal],
    [t("Context"), brief.context],
    [t("Files"), brief.files.join(" · ")],
    [t("Done when"), brief.doneWhen],
  ];
  return (
    <div
      className="flex w-full max-w-[560px] flex-col gap-[10px] rounded-[12px] border border-(--border-default) px-[14px] py-[12px] leading-normal"
      data-testid="space-handoff-brief"
    >
      <div className="flex items-center gap-[8px]">
        <ChannelAvatar participantIds={[brief.to]} size={20} />
        <span className="font-semibold text-(--text-strong) text-[13px]">
          {t("Handoff to {{name}}", { name: toName })}
        </span>
      </div>
      <dl className="grid grid-cols-[96px_1fr] gap-x-[12px] gap-y-[10px] max-md:grid-cols-1 max-md:gap-y-[2px]">
        {rows
          .filter(([, value]) => value.trim().length > 0)
          .map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-(--text-muted) text-[12px] leading-[16px] max-md:pt-[6px]">
                {label}
              </dt>
              <dd className="min-w-0 break-words text-(--text-strong) text-[13px]">
                {value}
              </dd>
            </div>
          ))}
      </dl>
      <p className="text-(--text-muted) text-[12px]">
        {t(
          "{{name}} gets only this brief, what is new and the space's summary.",
          { name: toName },
        )}
      </p>
    </div>
  );
}

/** Quadros 1 e 5: the approval a Bot is waiting on, above the composer. */
export function SpaceApprovalBar({
  approval,
  agentName,
  channelId,
}: {
  approval: SpacePendingApproval;
  agentName: string;
  channelId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const decide = useMutation({
    ...decideApprovalMutationOptions(queryClient),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
  const button =
    "h-[34px] shrink-0 rounded-full px-[14px] font-medium text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  return (
    <div
      className="mb-[8px] flex min-h-[52px] items-center gap-[10px] rounded-[16px] border border-(--border-default) bg-(--tint-warning) py-[8px] pr-[8px] pl-[12px] leading-normal max-md:flex-wrap"
      data-testid="space-approval-bar"
      role="status"
    >
      <ChannelAvatar participantIds={[approval.agentId]} size={24} />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate font-semibold text-(--text-strong) text-[13px]">
          {approval.canDecide
            ? t("Waiting for your approval")
            : t("Waiting for approval from {{name}}", {
                name: approval.ownerName,
              })}
        </span>
        <span className="truncate text-(--text-muted) text-[12px]">
          {approval.canDecide
            ? approval.summary
            : t("{{agent}} is waiting for the person whose turn it is.", {
                agent: agentName,
              })}
        </span>
      </div>
      {approval.canDecide ? (
        <div className="flex shrink-0 items-center gap-[6px] max-md:w-full max-md:justify-end">
          <button
            className={`${button} border border-(--border-default) bg-(--bg-surface) text-(--text-strong) hover:bg-(--app-hover)`}
            disabled={decide.isPending}
            onClick={() =>
              decide.mutate({ id: approval.approvalId, choice: "deny" })
            }
            type="button"
          >
            {t("Deny")}
          </button>
          <button
            className={`${button} bg-(--action-primary) text-(--action-on-primary) hover:bg-(--action-primary-hover)`}
            disabled={decide.isPending}
            onClick={() =>
              decide.mutate({ id: approval.approvalId, choice: "allow_once" })
            }
            type="button"
          >
            {t("Allow once")}
          </button>
        </div>
      ) : null}
      {decide.error ? (
        <p className="w-full text-(--text-danger) text-[11.5px]" role="alert">
          {decide.error.message}
        </p>
      ) : null}
    </div>
  );
}

const SHOWN_STEPS = 5;

/** A step in the words the conversation gives the same tool: "Read a file", "Send email · Gmail". */
function stepWords(step: SpaceWorkStep, t: TFunction): string {
  if (!step.tool) return t(step.title);
  const { label, detail } = readToolName(step.tool);
  return detail ? `${t(label)} · ${connectorName(detail)}` : t(label);
}

function WorkBody({ open }: { open: OpenWork }) {
  const { t } = useTranslation();
  const work = useSpaceWork(open.channelId, open.target);
  const [all, setAll] = useState(false);
  const steps = all ? work.steps : work.steps.slice(0, SHOWN_STEPS);
  const hidden = work.steps.length - steps.length;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[16px] pt-[8px] pb-[12px] leading-normal">
        {work.error ? (
          <p className="text-(--text-danger) text-[12.5px]" role="alert">
            {work.error.message}
          </p>
        ) : work.isLoading ? null : (
          <>
            <div className="pb-[8px] font-semibold text-(--text-muted) text-[12px] tabular-nums">
              {t("Steps · {{count}}", { count: work.steps.length })}
            </div>
            {work.steps.length === 0 ? (
              <p className="py-[4px] text-(--text-muted) text-[12.5px]">
                {t("Only the person whose turn it was sees its steps.")}
              </p>
            ) : null}
            <ol className="flex flex-col gap-[8px]">
              {steps.map((step, index) => (
                <li
                  className="flex items-center gap-[8px] text-[13px]"
                  // biome-ignore lint/suspicious/noArrayIndexKey: steps are an ordered log without ids.
                  key={index}
                >
                  <IconCircleCheck
                    className="size-[14px] shrink-0 text-(--text-muted)"
                    stroke={1.6}
                  />
                  <span className="min-w-0 flex-1 truncate text-(--text-strong)">
                    {stepWords(step, t)}
                  </span>
                  <span className="shrink-0 text-(--text-muted) text-[12px] tabular-nums">
                    {clock(step.at)}
                  </span>
                </li>
              ))}
            </ol>
            {hidden > 0 ? (
              <button
                className="self-start pt-[8px] text-(--text-muted) text-[12px] hover:text-(--text-strong)"
                onClick={() => setAll(true)}
                type="button"
              >
                {t("Show the other {{count}}", { count: hidden })}
              </button>
            ) : null}
            {work.answeredAt ? (
              <div className="mt-[18px] flex items-center gap-[8px] text-[13px]">
                <IconSend
                  className="size-[14px] shrink-0 text-(--text-muted)"
                  stroke={1.6}
                />
                <span className="min-w-0 flex-1 truncate text-(--text-strong)">
                  {t("Answer posted in the space")}
                </span>
                <span className="shrink-0 text-(--text-muted) text-[12px] tabular-nums">
                  {clock(work.answeredAt)}
                </span>
              </div>
            ) : null}
          </>
        )}
      </div>
      {work.canOpenThread && work.threadLink ? (
        <div className="shrink-0 px-[16px] pt-[12px] pb-[16px]">
          <a
            className="flex h-[34px] w-full items-center justify-center rounded-full bg-(--bg-muted) px-[12px] font-medium text-(--text-strong) text-[12.5px] outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
            href={work.threadLink}
          >
            {t("Open {{name}}'s thread", { name: open.agentName })}
          </a>
        </div>
      ) : null}
    </>
  );
}

/** Quadro 2 (computador) e 7 (celular): "Trabalho do Pixel". */
export function SpaceWorkPanel({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const open = useOpenWork(channelId);
  const mobile = useIsMobile();
  if (!open) return null;
  const title = t("{{name}}'s work", { name: open.agentName });
  const key = typeof open.target === "string" ? open.target : open.agentId;
  if (mobile)
    return (
      <Dialog onOpenChange={(next) => (next ? null : closeSpaceWork())} open>
        <DialogContent
          className="top-auto bottom-0 left-0 flex max-h-[80dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none rounded-t-2xl border-x-0 border-b-0 bg-(--bg-canvas) p-0 pb-[22px]"
          data-testid="space-work-sheet"
          showCloseButton={false}
        >
          <span
            aria-hidden="true"
            className="mx-auto mt-[8px] h-[5px] w-9 shrink-0 rounded-[3px] bg-(--border-strong)"
          />
          <div className="flex h-[48px] shrink-0 items-center gap-[8px] border-(--border-default) border-b pr-[12px] pl-[16px]">
            <DialogTitle className="min-w-0 flex-1 truncate font-semibold text-(--text-strong) text-[15px]">
              {title}
            </DialogTitle>
            <button
              aria-label={t("Close")}
              className="flex size-[30px] items-center justify-center rounded-full text-(--text-muted) hover:bg-(--app-hover)"
              onClick={closeSpaceWork}
              type="button"
            >
              <IconX className="size-4" />
            </button>
          </div>
          <WorkBody key={key} open={open} />
        </DialogContent>
      </Dialog>
    );
  return (
    <aside
      aria-label={title}
      className="my-2 mr-2 flex w-[320px] shrink-0 flex-col overflow-hidden rounded-[12px] border border-(--border-default) bg-(--bg-surface) shadow-[0px_1px_3px_0px_#0000000d]"
      data-testid="space-work-panel"
    >
      <div className="flex h-[56px] shrink-0 items-center gap-[8px] border-(--border-default) border-b pr-[12px] pl-[16px]">
        <h2 className="min-w-0 flex-1 truncate font-semibold text-(--text-strong) text-[14px]">
          {title}
        </h2>
        <button
          aria-label={t("Close")}
          className="flex size-[30px] items-center justify-center rounded-full text-(--text-muted) outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={closeSpaceWork}
          type="button"
        >
          <IconX className="size-4" />
        </button>
      </div>
      <WorkBody key={key} open={open} />
    </aside>
  );
}
