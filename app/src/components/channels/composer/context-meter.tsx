import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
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
import { client } from "@/lib/client";
import { cn } from "@/lib/utils";

/**
 * THE CONVERSATION'S CONTEXT, ON THE MESSAGE BAR (#802). Figma: "Contexto · 6" (one size, the Turno
 * keeps the history) and "Contexto · 7" (more than one size), section 254:413734, approved 08/12.
 *
 * The default compaction window is `min(modelWindow, 200_000)` (#817) so 400k–1M models compact
 * earlier by default without shrinking smaller models. Picking that default sends `null`; picking
 * the model's full window explicitly requests the full size.
 */

export type ContextUsage = {
  totalTokens: number;
  windowTokens: number;
  modelDefaultWindowTokens: number;
  customLimitTokens: number | null;
  freeTokens: number;
  usageByType: {
    instructions: number | null;
    tools: number | null;
    memory: number | null;
    messages: number;
    files: number | null;
  };
  readOnlyWindow: boolean;
  providerCompactionNotice: string | null;
};

export type ContextMeterProps = {
  threadId: string;
  agentId: string;
  /** The model on screen: what the next run uses. */
  model?: string;
  provider?: string;
  /** The model's window from the catalogue (models.dev). */
  modelWindow?: number;
  /** The runtime when it is not the Turno's own (`claude-code`, `codex`): its provider compacts. */
  engine?: string;
  /** Changes whenever the transcript does, so the numbers follow the conversation. */
  revision?: number;
  disabled?: boolean;
};

/** The categories in the order and colours of the frame (chart/1 to chart/5). */
const PARTS = [
  {
    key: "instructions",
    label: "System instructions",
    color: "var(--chart-1)",
  },
  { key: "tools", label: "Tools", color: "var(--chart-2)" },
  { key: "memory", label: "Memory", color: "var(--chart-3)" },
  { key: "files", label: "Files", color: "var(--chart-4)" },
  { key: "messages", label: "Messages and other", color: "var(--chart-5)" },
] as const;

/** Default compaction cap when the conversation has no custom limit (#817). */
const DEFAULT_WINDOW_CAP = 200_000;
/** The usual window sizes a person can pick. Only sizes below the model's own are offered. */
const STEPS = [128_000, 200_000, 400_000, 1_000_000];

/**
 * The sizes the selector shows: the model's own window last, with up to two smaller usual sizes
 * before it. One size alone is no choice, and the frame then hides the selector.
 */
export function windowChoices(modelWindow: number): number[] {
  const smaller = STEPS.filter((step) => step < modelWindow * 0.95);
  return [...smaller.slice(-2), modelWindow];
}

/** "68 mil", "1 milhão" in Portuguese; "68K", "1M" in English. */
export function formatTokens(tokens: number, language: string): string {
  const pt = language.toLowerCase().startsWith("pt");
  return new Intl.NumberFormat(pt ? "pt-BR" : "en", {
    notation: "compact",
    compactDisplay: pt ? "long" : "short",
    maximumFractionDigits: tokens < 10_000 ? 1 : 0,
  }).format(tokens);
}

const usageKey = (threadId: string) =>
  ["conversation-context-usage", threadId] as const;

export function ContextMeter({
  threadId,
  agentId,
  model,
  provider,
  modelWindow,
  engine,
  revision = 0,
  disabled,
}: ContextMeterProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();

  const params = new URLSearchParams({ botId: agentId });
  if (model) params.set("model", model);
  if (provider) params.set("provider", provider);
  if (modelWindow) params.set("modelWindow", String(modelWindow));
  if (engine) params.set("engine", engine);

  const usage = useQuery({
    queryKey: [...usageKey(threadId), params.toString(), revision],
    queryFn: async (): Promise<ContextUsage> => {
      const response = await client(
        `/api/conversations/${encodeURIComponent(threadId)}/context-usage?${params}`,
      );
      return (await response.json()) as ContextUsage;
    },
    staleTime: 15_000,
    placeholderData: (previous) => previous,
    retry: false,
  });

  const defaultWindow =
    modelWindow ?? usage.data?.modelDefaultWindowTokens ?? 0;

  const setLimit = useMutation({
    mutationFn: async (limit: number | null) => {
      const response = await client(
        `/api/conversations/${encodeURIComponent(threadId)}/context-limit`,
        {
          method: "PUT",
          body: {
            customLimitTokens: limit,
            modelDefaultWindowTokens: defaultWindow || undefined,
            ...(engine ? { engine } : {}),
          },
          fallback: "Couldn't change the context size.",
        },
      );
      return response.json();
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: usageKey(threadId) }),
  });

  const compact = useMutation({
    mutationFn: async () => {
      const response = await client(
        `/api/conversations/${encodeURIComponent(threadId)}/compact`,
        {
          method: "POST",
          body: {
            botId: agentId,
            ...(model ? { model } : {}),
            ...(provider ? { provider } : {}),
            ...(engine ? { engine } : {}),
            ...(defaultWindow
              ? { modelDefaultWindowTokens: defaultWindow }
              : {}),
          },
          fallback: "Couldn't compact the conversation.",
        },
      );
      return response.json();
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: usageKey(threadId) }),
  });

  const data = usage.data;
  if (!data || data.windowTokens <= 0) return null;

  const language = i18n.language;
  const overLimit = data.totalTokens > data.windowTokens;
  const percent = Math.min(
    100,
    Math.round((data.totalTokens / data.windowTokens) * 100),
  );
  const choices = data.readOnlyWindow ? [] : windowChoices(defaultWindow);
  const defaultEffectiveWindow = Math.min(defaultWindow, DEFAULT_WINDOW_CAP);
  const chosen = data.customLimitTokens ?? data.windowTokens;
  const ringColor =
    overLimit || percent >= 90
      ? "var(--destructive)"
      : percent >= 75
        ? "var(--warning, #d4952a)"
        : "var(--text-muted)";

  const trigger = (
    <button
      aria-label={t("Conversation context, {{percent}}% used", { percent })}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-(--bg-muted) pr-2.5 pl-2 font-medium text-(--text-muted) text-xs tabular-nums outline-none hover:text-(--text-default) focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      data-slot="composer-context"
      disabled={disabled}
      title={t("Conversation context")}
      type="button"
    >
      <ContextRing color={ringColor} percent={percent} />
      <span>{percent}%</span>
    </button>
  );
  /** The window's content; `m` is the phone's sheet, with the 390 frame's larger type. */
  const content = (
    m: boolean,
    Title: typeof PopoverTitle | typeof SheetTitle,
  ) => (
    <>
      <div className={cn("flex items-baseline gap-2", m && "py-1")}>
        <Title
          className={cn(
            "min-w-0 flex-1 font-semibold text-(--text-strong)",
            m ? "text-[17px]" : "text-[13px]",
          )}
        >
          {t("Conversation context")}
        </Title>
        <span
          className={cn(
            "shrink-0 text-(--text-muted) tabular-nums",
            m ? "text-[13px]" : "text-[12.5px]",
          )}
        >
          {t("{{used}} of {{total}}", {
            used: formatTokens(data.totalTokens, language),
            total: formatTokens(data.windowTokens, language),
          })}
        </span>
      </div>

      <div
        aria-hidden
        className="flex h-2 w-full gap-0.5 overflow-hidden rounded"
      >
        {PARTS.map((part) => {
          const value = data.usageByType[part.key];
          if (value === null || value <= 0) return null;
          return (
            <span
              className="h-full"
              key={part.key}
              style={{
                background: part.color,
                flexGrow: value,
                flexBasis: 0,
                minWidth: 2,
              }}
            />
          );
        })}
        <span
          className="h-full bg-(--bg-muted)"
          style={{ flexGrow: Math.max(0, data.freeTokens), flexBasis: 0 }}
        />
      </div>

      <ul className="flex flex-col">
        {PARTS.map((part) => {
          const partValue = data.usageByType[part.key];
          return (
            <LegendRow
              large={m}
              color={part.color}
              key={part.key}
              label={t(part.label)}
              value={
                partValue === null ? "—" : formatTokens(partValue, language)
              }
            />
          );
        })}
        <LegendRow
          large={m}
          free
          label={t("context.free", { defaultValue: "Free" })}
          value={formatTokens(data.freeTokens, language)}
        />
      </ul>

      {overLimit ? (
        <p
          className="text-destructive text-xs"
          data-slot="composer-context-over-limit"
          role="status"
        >
          {t(
            "Above the context limit — Turno will compact the conversation on the next turn.",
          )}
        </p>
      ) : null}

      {choices.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span
            className={cn(
              "font-medium text-(--text-muted)",
              m ? "text-[13px]" : "text-xs",
            )}
            id={`context-size-${threadId}`}
          >
            {t("Window size")}
          </span>
          <fieldset
            aria-labelledby={`context-size-${threadId}`}
            className={cn(
              "m-0 flex min-w-0 gap-0.5 border-0 bg-(--bg-muted) p-0.5",
              m ? "h-9 rounded-[10px]" : "h-[30px] rounded-lg",
            )}
          >
            {choices.map((size) => {
              const selected = size === chosen;
              return (
                <button
                  aria-pressed={selected}
                  className={cn(
                    m ? "rounded-lg text-sm" : "rounded-md text-[12.5px]",
                    "flex-1 px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                    selected
                      ? "bg-(--bg-surface) font-medium text-(--text-strong) shadow-xs"
                      : "text-(--text-muted) hover:text-(--text-default)",
                  )}
                  disabled={setLimit.isPending}
                  key={size}
                  onClick={() =>
                    setLimit.mutate(
                      size === defaultEffectiveWindow ? null : size,
                    )
                  }
                  type="button"
                >
                  {formatTokens(size, language)}
                </button>
              );
            })}
          </fieldset>
        </div>
      ) : null}

      <p
        className={cn(
          "text-(--text-muted)",
          m ? "text-[13px] leading-[18px]" : "text-xs leading-[17px]",
        )}
      >
        {data.readOnlyWindow
          ? t(
              "The provider manages automatic compaction. Compact asks it to summarize now.",
            )
          : t(
              "Near the limit, Turno summarizes the start of the conversation on its own. Compact does it now.",
            )}
      </p>

      {setLimit.error || compact.error ? (
        <p className="text-destructive text-xs" role="alert">
          {(setLimit.error ?? compact.error)?.message}
        </p>
      ) : null}

      <div className="flex gap-2">
        <ActionButton
          large={m}
          disabled={compact.isPending}
          onClick={() => compact.mutate()}
        >
          {compact.isPending
            ? t("Compacting…")
            : data.readOnlyWindow
              ? t("context.compact", { defaultValue: "Compact" })
              : t("Compact now")}
        </ActionButton>
        <ActionButton
          large={m}
          onClick={() => {
            setOpen(false);
            void navigate({
              to: "/channel/new",
              search: { agent: agentId },
            });
          }}
        >
          {t("context.newChat", { defaultValue: "New chat" })}
        </ActionButton>
      </div>
    </>
  );

  // Figma "Contexto · 6/7 celular": on a phone the window is a sheet from the bottom.
  if (mobile) {
    return (
      <Sheet onOpenChange={setOpen} open={open}>
        <SheetTrigger render={trigger} />
        <SheetContent
          className="gap-2 rounded-t-[18px] border border-(--border-default) bg-(--bg-surface) px-4 pt-2.5 pb-[34px]"
          data-slot="composer-context-window"
          showCloseButton={false}
          side="bottom"
        >
          <span
            aria-hidden
            className="mx-auto h-[5px] w-9 shrink-0 rounded-full bg-(--border-default)"
          />
          {content(true, SheetTitle)}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="end"
        className="w-[328px] max-w-[calc(100vw-1.5rem)] gap-2.5 rounded-xl border border-(--border-default) bg-(--bg-surface) px-4 py-3.5 shadow-[0_12px_32px_rgba(0,0,0,0.12)] ring-0"
        data-slot="composer-context-window"
        side="top"
        sideOffset={8}
      >
        {content(false, PopoverTitle)}
      </PopoverContent>
    </Popover>
  );
}

function ContextRing({ percent, color }: { percent: number; color: string }) {
  const radius = 7.5;
  const length = 2 * Math.PI * radius;
  return (
    <svg aria-hidden className="size-[18px] -rotate-90" viewBox="0 0 18 18">
      <circle
        cx="9"
        cy="9"
        fill="none"
        r={radius}
        stroke="var(--border-default)"
        strokeWidth="3"
      />
      <circle
        cx="9"
        cy="9"
        fill="none"
        r={radius}
        stroke={color}
        strokeDasharray={`${(length * percent) / 100} ${length}`}
        strokeLinecap="round"
        strokeWidth="3"
      />
    </svg>
  );
}

function LegendRow({
  label,
  value,
  color,
  free,
  large,
}: {
  label: string;
  value: string;
  color?: string;
  free?: boolean;
  large?: boolean;
}) {
  return (
    <li
      className={cn(
        "flex items-center",
        large ? "h-[30px] gap-2.5 text-[15px]" : "h-6 gap-2 text-[12.5px]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          free && "border border-(--border-default) bg-(--bg-muted)",
        )}
        style={color ? { background: color } : undefined}
      />
      <span className="min-w-0 flex-1 truncate text-(--text-default)">
        {label}
      </span>
      <span className="shrink-0 text-(--text-muted) tabular-nums">{value}</span>
    </li>
  );
}

function ActionButton({
  children,
  onClick,
  disabled,
  large,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  large?: boolean;
}) {
  return (
    <button
      className={cn(
        large ? "h-11 flex-1 justify-center" : "h-[34px]",
        "inline-flex items-center rounded-full border border-(--border-default) bg-(--bg-surface) px-3.5 font-medium text-(--text-default) text-[13px] outline-none hover:bg-(--bg-muted) focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
      )}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}
