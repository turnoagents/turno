import { IconBrain } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import { ClientError } from "@/lib/client";
import {
  type MemoryChange,
  memoryText,
  undoMemoryChangeMutationOptions,
} from "@/lib/memory";
import { shortWhen } from "@/lib/short-when";
import { cn } from "@/lib/utils";

/** What each kind did, with the agent's name, in one line. */
const DID: Record<MemoryChange["kind"], string> = {
  merge: "{{name}} merged two similar memories",
  contradiction: "{{name}} replaced it with a newer one",
  limit: "{{name}} stopped using it to free up space",
};

/** Why an undo was refused, by the server's reason: its own sentence is English only. */
const REFUSED: Record<string, string> = {
  newer_merge_exists:
    "This memory changed again later. Undo the latest change first.",
  memory_modified:
    "This memory was edited after the change, so it can't be undone here.",
  already_forgotten: "This memory was already forgotten.",
};

function refusal(error: Error): string {
  const body = error instanceof ClientError ? error.body : undefined;
  const reason =
    body && typeof body === "object" && "reason" in body
      ? String(body.reason)
      : "";
  return REFUSED[reason] ?? error.message;
}

/** The words this change took out of use. An undone change took none. */
function replaced(change: MemoryChange): string[] {
  if (change.kind === "limit") return [];
  return [...new Set([change.originalContent, change.incomingContent])].filter(
    (content) => content !== change.mergedContent,
  );
}

/**
 * Knowledge › Memórias › O que mudou (#251, Figma 519:542783): what the agents tidied up overnight,
 * each with the words it left out and Undo.
 */
export function MemoryChanges({
  agents,
  changes,
}: {
  agents: readonly AgentProfile[];
  changes: readonly MemoryChange[];
}) {
  const { t } = useTranslation();
  if (changes.length === 0)
    return (
      <div className="flex flex-col items-center px-6 pt-20 text-center">
        <span className="grid size-10 place-items-center rounded-full bg-(--bg-muted) text-(--text-muted)">
          <IconBrain aria-hidden="true" className="size-5" />
        </span>
        <p className="mt-3 font-semibold text-(--text-strong) text-sm">
          {t("Nothing changed yet")}
        </p>
        <p className="mt-1 max-w-[44ch] text-balance text-(--text-muted) text-[13px]">
          {t(
            "When agents join repeated memories or replace an old one, it shows up here and you can undo it.",
          )}
        </p>
      </div>
    );
  return (
    <ul aria-label={t("What changed")}>
      {changes.map((change) => (
        <ChangeRow
          agent={agents.find((agent) => agent.id === change.agentId)}
          change={change}
          key={change.id}
        />
      ))}
    </ul>
  );
}

function ChangeRow({
  agent,
  change,
}: {
  agent?: AgentProfile;
  change: MemoryChange;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const undo = useMutation(undoMemoryChangeMutationOptions(queryClient));
  const undone = change.status === "undone";
  const out = change.kind === "limit" && !undone;
  const face = (size: number, className: string) =>
    agent ? (
      <span className={cn("shrink-0", className)}>
        <AgentFace
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed ?? agent.id}
          size={size}
        />
      </span>
    ) : null;
  return (
    <li
      className="border-border border-b py-3 md:px-2"
      data-testid="memory-change"
    >
      <div className="flex items-start gap-3 md:items-center">
        {face(28, "max-md:hidden")}
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <p
            className={cn(
              "break-words text-[14px] leading-5 md:text-[13.5px]",
              out
                ? "text-(--text-muted) line-through"
                : undone
                  ? "font-medium text-(--text-muted)"
                  : "font-medium text-(--text-strong)",
            )}
          >
            {memoryText(change.mergedContent)}
          </p>
          {replaced(change).map((content) => (
            <p
              className={cn(
                "break-words text-(--text-muted) text-[13px] leading-[18px] md:text-[12.5px]",
                !undone && "line-through",
              )}
              key={content}
            >
              {memoryText(content)}
            </p>
          ))}
          <p className="flex items-center gap-1.5 text-(--text-muted) text-xs">
            {face(16, "md:hidden")}
            <span className="min-w-0">
              {t(DID[change.kind], { name: agent?.name ?? t("your agent") })}
              {" · "}
              {shortWhen(change.createdAt)}
            </span>
          </p>
        </div>
        {undone ? (
          <span className="shrink-0 text-(--text-muted) text-[12.5px]">
            {t("Undone", { context: "change" })}
          </span>
        ) : (
          <Button
            aria-label={t("Undo: {{memory}}", {
              memory: change.mergedContent.slice(0, 60),
            })}
            className="shrink-0"
            disabled={undo.isPending}
            onClick={() => undo.mutate(change.id)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Undo")}
          </Button>
        )}
      </div>
      {undo.error ? (
        <p
          className="mt-1.5 text-(--text-danger) text-[12px] md:pl-10"
          role="alert"
        >
          {t(refusal(undo.error))}
        </p>
      ) : null}
    </li>
  );
}
