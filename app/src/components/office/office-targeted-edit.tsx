import type {
  OfficeEditProposalResponse,
  OfficeEditSelection,
} from "@openbot/shared/office";
import {
  TARGETED_EDIT_PRESETS,
  type TargetedEditPreset,
} from "@openbot/shared/targeted-edit";
import {
  IconCheck,
  IconLoader2,
  IconPencil,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

export interface OfficeTargetedEditPanelProps {
  selection: OfficeEditSelection;
  proposal: OfficeEditProposalResponse | null;
  isProposing: boolean;
  isAccepting: boolean;
  isDiscarding: boolean;
  error: string | null;
  onPropose: (input: {
    selection: OfficeEditSelection;
    instruction?: string;
    preset?: TargetedEditPreset;
  }) => void;
  onAccept: (editId: string) => void;
  onDiscard: (editId: string) => void;
  onClose: () => void;
}

const EDIT_PRESETS: ReadonlyArray<TargetedEditPreset> =
  TARGETED_EDIT_PRESETS.filter((p) => p !== "quote" && p !== "explain");

export function OfficeTargetedEditPanel({
  selection,
  proposal,
  isProposing,
  isAccepting,
  isDiscarding,
  error,
  onPropose,
  onAccept,
  onDiscard,
  onClose,
}: OfficeTargetedEditPanelProps) {
  const { t } = useTranslation();
  const [instruction, setInstruction] = useState("");
  const [lastAttempt, setLastAttempt] = useState<{
    instruction?: string;
    preset?: TargetedEditPreset;
  } | null>(null);

  const selectionLabel =
    selection.kind === "sheet_range"
      ? t("office.targetedEdit.rangeLabel", "Range {{range}}", {
          range: selection.range,
        })
      : t("office.targetedEdit.selectionLabel", "Selected text");

  const handleSubmit = (preset?: TargetedEditPreset) => {
    const trimmed = instruction.trim();
    if (!preset && !trimmed) return;
    const nextAttempt = {
      ...(trimmed ? { instruction: trimmed } : {}),
      ...(preset ? { preset } : {}),
    };
    setLastAttempt(nextAttempt);
    onPropose({
      selection,
      ...nextAttempt,
    });
  };

  const handleRetry = () => {
    if (!lastAttempt) return;
    onPropose({
      selection,
      ...lastAttempt,
    });
  };

  const requestSummary = lastAttempt?.instruction
    ? lastAttempt.instruction
    : lastAttempt?.preset
      ? t(
          `office.targetedEdit.preset.${lastAttempt.preset}`,
          lastAttempt.preset,
        )
      : null;

  return (
    <div
      data-testid="office-targeted-edit-panel"
      className="border-b border-border bg-muted/30 px-4 py-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <IconPencil
            size={14}
            className="shrink-0 text-[#0284C7] dark:text-[#38BDF8]"
          />
          <span className="truncate">
            {t("office.targetedEdit.title", "Edit selection with agent")}
          </span>
          <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
            {selectionLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            if (proposal) {
              onDiscard(proposal.editId);
            } else {
              onClose();
            }
          }}
          aria-label={t("office.targetedEdit.close", "Close")}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <IconX size={14} />
        </button>
      </div>

      {!proposal ? (
        <div className="space-y-2">
          {selection.selectedText ? (
            <div className="max-h-16 overflow-y-auto rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground whitespace-pre-wrap">
              {selection.selectedText}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            {EDIT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isProposing}
                onClick={() => handleSubmit(preset)}
                className="rounded-md border border-border bg-background px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
              >
                {t(`office.targetedEdit.preset.${preset}`, preset)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && instruction.trim()) {
                  e.preventDefault();
                  handleSubmit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  onClose();
                }
              }}
              placeholder={t(
                "office.targetedEdit.placeholder",
                "Describe the change you want in this selection...",
              )}
              className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
              disabled={isProposing}
            />
            <button
              type="button"
              onClick={() => handleSubmit()}
              disabled={isProposing || !instruction.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {isProposing ? (
                <IconLoader2 size={13} className="animate-spin" />
              ) : (
                <IconPencil size={13} />
              )}
              <span>
                {isProposing
                  ? t("office.targetedEdit.generating", "Generating...")
                  : t("office.targetedEdit.propose", "Suggest change")}
              </span>
            </button>
          </div>
        </div>
      ) : (
        <div data-testid="office-targeted-edit-preview" className="space-y-2.5">
          {requestSummary ? (
            <p className="truncate text-[11px] text-muted-foreground">
              {t("office.targetedEdit.requestLabel", 'Request: "{{request}}"', {
                request: requestSummary,
              })}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-border bg-background p-2.5">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("office.targetedEdit.before", "Before")}
              </div>
              <div
                data-testid="office-targeted-edit-before"
                className="max-h-32 overflow-y-auto whitespace-pre-wrap text-xs text-muted-foreground line-through decoration-destructive/60"
              >
                {proposal.beforeText}
              </div>
            </div>
            <div className="rounded-lg border border-[#0284C7]/50 bg-background p-2.5 dark:border-[#38BDF8]/50">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#0284C7] dark:text-[#38BDF8]">
                {t("office.targetedEdit.after", "After")}
              </div>
              <div
                data-testid="office-targeted-edit-after"
                className="max-h-32 overflow-y-auto whitespace-pre-wrap text-xs text-foreground"
              >
                {proposal.proposedText}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] text-muted-foreground">
              {t(
                "office.targetedEdit.acceptHint",
                "Accepting creates a new version in history. Discarding leaves the file unchanged.",
              )}
            </p>
            <div className="flex shrink-0 items-center justify-end gap-2">
              <button
                type="button"
                data-testid="office-targeted-edit-discard"
                disabled={isAccepting || isDiscarding}
                onClick={() => onDiscard(proposal.editId)}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
              >
                <IconX size={13} />
                <span>{t("office.targetedEdit.discard", "Discard")}</span>
              </button>
              <button
                type="button"
                data-testid="office-targeted-edit-accept"
                disabled={isAccepting || isDiscarding}
                onClick={() => onAccept(proposal.editId)}
                className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {isAccepting ? (
                  <IconLoader2 size={13} className="animate-spin" />
                ) : (
                  <IconCheck size={13} />
                )}
                <span>{t("office.targetedEdit.accept", "Accept")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {error ? (
        <div
          role="alert"
          className="mt-2 flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive"
        >
          <span className="min-w-0 flex-1">{error}</span>
          {lastAttempt && !proposal ? (
            <button
              type="button"
              disabled={isProposing}
              onClick={handleRetry}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-destructive/30 bg-background px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
            >
              <IconRefresh size={12} />
              <span>{t("office.targetedEdit.retry", "Try again")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
