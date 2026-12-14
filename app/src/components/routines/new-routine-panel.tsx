import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { RoutineDraft } from "@/lib/routines/form";
import { RoutineFormFields } from "./routine-form-fields";
import { presetChannelOf, useRoutineForm } from "./use-routine-form";

/** A 24px keycap, as the column's footer draws ⌘ and ↵. */
function Key({ children }: { children: string }) {
  return (
    <kbd className="inline-flex h-[17px] items-center rounded-[4px] border border-border px-[5px] font-medium font-sans text-[11px] text-muted-foreground leading-[13px]">
      {children}
    </kbd>
  );
}

/**
 * New routine, in the 440px column: the same fields as the page, a footer that stays put, and the
 * two shortcuts the drawing promises — ⌘↵ creates, Esc closes (Esc is the column's own).
 *
 * The create call is the existing one; publishing defaults to the agent's main conversation by
 * sending no channel at all, which the server resolves.
 */
export function NewRoutinePanelContent({
  agentId,
  channelId,
  draft,
  onDone,
}: {
  agentId?: string;
  channelId?: string;
  draft?: RoutineDraft | null;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { agents, channels, createRoutine, form, timeZone } = useRoutineForm({
    agentId,
    channelId,
    draft: draft ?? undefined,
    onDone,
  });
  const presetChannel = presetChannelOf(channels, channelId);
  /* One shortcut, one request: a double ⌘↵ in the same tick used to create twice (#697 r2). */
  const lastSubmit = useRef(0);
  const submit = () => {
    const now = Date.now();
    if (now - lastSubmit.current < 800) return;
    lastSubmit.current = now;
    form.handleSubmit();
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
        event.preventDefault();
        submit();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <RoutineFormFields
          agents={agents}
          channels={channels}
          form={form}
          presetChannelId={presetChannel ? presetChannel.id : channelId}
          timeZone={timeZone}
        />
        {createRoutine.error ? (
          <p className="mt-5 text-destructive text-sm" role="alert">
            {createRoutine.error.message}
          </p>
        ) : null}
      </div>
      <div className="flex h-[60px] shrink-0 items-center justify-end gap-2 border-t px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1 max-sm:hidden">
          <Key>⌘</Key>
          <Key>↵</Key>
          <span className="text-[12px] text-muted-foreground leading-[15px]">
            {t("creates")}
          </span>
        </div>
        <Button
          className="h-8 rounded-[8px] px-3 text-[13px]"
          onClick={onDone}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Cancel")}
        </Button>
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting]}
        >
          {([canSubmit, isSubmitting]) => (
            <Button
              className="h-8 rounded-[8px] px-3 text-[13px]"
              disabled={!canSubmit || isSubmitting || createRoutine.isPending}
              size="sm"
              type="submit"
            >
              {isSubmitting || createRoutine.isPending
                ? t("Creating…")
                : t("Create routine")}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  );
}
