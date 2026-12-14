/**
 * Selection Toolbar (#786) for Canvas blocks and Chat messages.
 *
 * Adapted from OpenMausBot (`src_components_CitationUI.tsx`, Apache-2.0) for the floating
 * selection toolbar, quote-to-composer handoff, and Cmd+Enter submit flow.
 *
 * Security invariant: selected text is always framed strictly as quoted untrusted data via
 * `buildTargetedEditPrompt` (`@openbot/shared/targeted-edit`), never as system instructions.
 */

import {
  buildTargetedEditPrompt,
  TARGETED_EDIT_PRESETS,
  type TargetedEditLocale,
  type TargetedEditPreset,
  type TargetedEditRequest,
  type TargetedEditTargetKind,
} from "@openbot/shared/targeted-edit";
import {
  IconAdjustmentsHorizontal,
  IconArrowsMinimize,
  IconBulb,
  IconCheck,
  IconCornerDownLeft,
  IconQuote,
  IconSparkles,
  IconWand,
  IconX,
} from "@tabler/icons-react";
import {
  type ComponentType,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const MAX_SELECTION_QUOTE_CHARS = 2_000;

export const SELECTION_TOOLBAR_PRESET_LABELS: Record<
  TargetedEditLocale,
  Record<TargetedEditPreset | "describe", string>
> = {
  "pt-BR": {
    describe: "Descrever alterações…",
    quote: "Citar",
    explain: "Explicar",
    improve: "Melhorar",
    shorten: "Encurtar",
    tone: "Tom",
    grammar: "Gramática",
  },
  en: {
    describe: "Describe changes…",
    quote: "Quote",
    explain: "Explain",
    improve: "Improve",
    shorten: "Shorten",
    tone: "Tone",
    grammar: "Grammar",
  },
};

type IconProps = { className?: string; stroke?: number };

const PRESET_ICONS: Record<TargetedEditPreset, ComponentType<IconProps>> = {
  quote: IconQuote,
  explain: IconBulb,
  improve: IconWand,
  shorten: IconArrowsMinimize,
  tone: IconAdjustmentsHorizontal,
  grammar: IconCheck,
};

const VIEWPORT_MARGIN = 12;
const SELECTION_GAP = 10;

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  return /Mac|iPhone|iPad|iPod/i.test(
    navigator.platform || navigator.userAgent,
  );
}

export function buildSelectionEditRequest(input: {
  targetKind: TargetedEditTargetKind;
  targetId: string;
  selectedText: string;
  start?: number;
  end?: number;
  path?: string;
  preset?: TargetedEditPreset;
  instruction?: string;
}): TargetedEditRequest {
  const text = input.selectedText.slice(0, MAX_SELECTION_QUOTE_CHARS);
  return {
    target: {
      kind: input.targetKind,
      id: input.targetId,
      selection: {
        text,
        start: input.start ?? 0,
        end: input.end ?? text.length,
        ...(input.path ? { path: input.path } : {}),
      },
    },
    ...(input.preset ? { preset: input.preset } : {}),
    ...(input.instruction?.trim()
      ? { instruction: input.instruction.trim() }
      : {}),
  };
}

export function buildSelectionComposerAction(input: {
  targetKind: TargetedEditTargetKind;
  targetId: string;
  selectedText: string;
  preset?: TargetedEditPreset;
  instruction?: string;
  locale?: TargetedEditLocale;
}): {
  request: TargetedEditRequest;
  prompt: string;
  quoteOnly: boolean;
} {
  const request = buildSelectionEditRequest(input);
  return {
    request,
    prompt: buildTargetedEditPrompt(request, {
      locale: input.locale ?? "pt-BR",
    }),
    quoteOnly: input.preset === "quote" && !input.instruction?.trim(),
  };
}

type CapturedSelection = {
  targetKind: TargetedEditTargetKind;
  targetId: string;
  text: string;
  anchorLeft: number;
  anchorWidth: number;
  anchorTop: number;
  anchorBottom: number;
};

type ToolbarPosition = {
  left: number;
  top: number;
};

export function SelectionToolbar({
  containerRef,
  targetKind,
  locale = "pt-BR",
  onQuote,
  onEditRequest,
}: {
  containerRef: RefObject<HTMLElement | null>;
  targetKind: TargetedEditTargetKind;
  locale?: TargetedEditLocale;
  /** Called when the person picks "Citar": inserts quoted text into the composer. */
  onQuote?: (quoted: { targetId: string; text: string }) => void;
  /** Called for Explain/Improve/Shorten/Tone/Grammar or free-form "Descrever alterações…". */
  onEditRequest?: (payload: {
    request: TargetedEditRequest;
    prompt: string;
  }) => void;
}) {
  const { t } = useTranslation();
  const [captured, setCaptured] = useState<CapturedSelection | null>(null);
  const [describing, setDescribing] = useState(false);
  const [customText, setCustomText] = useState("");
  const [position, setPosition] = useState<ToolbarPosition | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback(() => {
    setDescribing(false);
    setCustomText("");
    setCaptured(null);
    setPosition(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    const readSelection = () => {
      if (describing) return;
      const root = containerRef.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setCaptured(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const anchorEl =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (!anchorEl || !root.contains(anchorEl)) {
        setCaptured(null);
        return;
      }
      const text = sel.toString().trim();
      if (!text || text.length > MAX_SELECTION_QUOTE_CHARS) {
        setCaptured(null);
        return;
      }
      const host =
        targetKind === "page_block"
          ? anchorEl.closest<HTMLElement>("[data-page-block-id]")
          : anchorEl.closest<HTMLElement>("[data-message-id]");
      const targetId =
        targetKind === "page_block"
          ? host?.dataset.pageBlockId
          : host?.dataset.messageId;
      if (!targetId) {
        setCaptured(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      setCaptured({
        targetKind,
        targetId,
        text,
        anchorLeft: rect.left,
        anchorWidth: rect.width,
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
      });
    };

    document.addEventListener("selectionchange", readSelection);
    return () => document.removeEventListener("selectionchange", readSelection);
  }, [containerRef, describing, targetKind]);

  // Position centered above the selection by default, flipping below only when near the top edge,
  // and clamping cleanly within the viewport horizontally.
  useLayoutEffect(() => {
    if (!captured) {
      setPosition(null);
      return;
    }
    const el = toolbarRef.current;
    const width = el?.offsetWidth || (describing ? 320 : 520);
    const height = el?.offsetHeight || (describing ? 156 : 40);
    const viewportWidth =
      typeof window !== "undefined" ? window.innerWidth : 1024;
    const viewportHeight =
      typeof window !== "undefined" ? window.innerHeight : 768;

    const centeredLeft =
      captured.anchorLeft + captured.anchorWidth / 2 - width / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(
        centeredLeft,
        Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
      ),
    );

    const aboveTop = captured.anchorTop - height - SELECTION_GAP;
    const belowTop = captured.anchorBottom + SELECTION_GAP;
    const top =
      aboveTop >= VIEWPORT_MARGIN
        ? aboveTop
        : Math.min(
            belowTop,
            Math.max(
              VIEWPORT_MARGIN,
              viewportHeight - height - VIEWPORT_MARGIN,
            ),
          );

    setPosition({ left, top });
  }, [captured, describing]);

  // Close the floating toolbar on scroll (capture catches inner scroll containers), Escape, or
  // pointerdown outside the toolbar (#786). A layout effect, so the toolbar is never on screen
  // without hearing the key that closes it.
  useLayoutEffect(() => {
    if (!captured) return;
    const onScroll = () => dismiss();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && toolbarRef.current?.contains(target)) {
        return;
      }
      dismiss();
    };
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [captured, dismiss]);

  useEffect(() => {
    if (describing) inputRef.current?.focus();
  }, [describing]);

  if (!captured) return null;

  const labels = SELECTION_TOOLBAR_PRESET_LABELS[locale];
  const editPresets = TARGETED_EDIT_PRESETS.filter((p) => p !== "quote");
  const hasQuote = TARGETED_EDIT_PRESETS.includes("quote");
  const shortcutLabel = isApplePlatform() ? "⌘↵" : "Ctrl+↵";

  const triggerPreset = (preset: TargetedEditPreset) => {
    if (preset === "quote") {
      onQuote?.({ targetId: captured.targetId, text: captured.text });
      dismiss();
      return;
    }
    const built = buildSelectionComposerAction({
      targetKind: captured.targetKind,
      targetId: captured.targetId,
      selectedText: captured.text,
      preset,
      locale,
    });
    onEditRequest?.({ request: built.request, prompt: built.prompt });
    dismiss();
  };

  const submitCustom = () => {
    const trimmed = customText.trim();
    if (!trimmed) return;
    const built = buildSelectionComposerAction({
      targetKind: captured.targetKind,
      targetId: captured.targetId,
      selectedText: captured.text,
      instruction: trimmed,
      locale,
    });
    onEditRequest?.({ request: built.request, prompt: built.prompt });
    dismiss();
  };

  const pillActionClass =
    "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-zinc-700 transition-colors duration-100 hover:bg-black/[0.06] hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3355ff]/50 dark:text-white/85 dark:hover:bg-white/[0.11] dark:hover:text-white";

  const initialLeft = Math.max(VIEWPORT_MARGIN, captured.anchorLeft);
  const initialTop = Math.max(
    VIEWPORT_MARGIN,
    captured.anchorTop - 48 >= VIEWPORT_MARGIN
      ? captured.anchorTop - 48
      : captured.anchorBottom + SELECTION_GAP,
  );

  const toolbar = (
    <div
      className={cn(
        "fixed z-50 max-w-[calc(100vw-24px)] border border-black/10 bg-white/95 text-zinc-900 backdrop-blur-md",
        "shadow-[0_10px_30px_rgba(15,23,42,0.14),0_2px_6px_rgba(15,23,42,0.06)]",
        "dark:border-white/15 dark:bg-[#1e1e22]/95 dark:text-white",
        "dark:shadow-[0_14px_38px_rgba(0,0,0,0.58),0_2px_8px_rgba(0,0,0,0.35)]",
        "animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none",
        describing ? "w-[336px] rounded-2xl p-3" : "rounded-full px-1.5 py-1",
      )}
      data-slot="selection-toolbar"
      onPointerDown={(event) => {
        if (!describing) event.preventDefault();
      }}
      ref={toolbarRef}
      role="toolbar"
      style={{
        left: position?.left ?? initialLeft,
        top: position?.top ?? initialTop,
      }}
    >
      {describing ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 border-l-2 border-[#3355ff] pl-2.5">
              <p className="line-clamp-2 text-[11px] leading-4 text-zinc-500 dark:text-white/60">
                “{captured.text}”
              </p>
            </div>
            <button
              aria-label={t("Cancel")}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-800 dark:text-white/50 dark:hover:bg-white/10 dark:hover:text-white"
              onClick={dismiss}
              type="button"
            >
              <IconX className="size-3.5" stroke={1.75} />
            </button>
          </div>
          <textarea
            aria-label={t("Describe changes…")}
            className="w-full resize-none rounded-xl border border-black/12 bg-zinc-50/80 px-3 py-2 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 outline-none transition-colors focus:border-[#3355ff]/70 focus:ring-2 focus:ring-[#3355ff]/20 dark:border-white/14 dark:bg-[#141417] dark:text-white dark:placeholder:text-white/40 dark:focus:border-[#6b85ff]/70 dark:focus:ring-[#3355ff]/25"
            onChange={(e) => setCustomText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                dismiss();
              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submitCustom();
              }
            }}
            placeholder={t("Describe changes…")}
            ref={inputRef}
            rows={2}
            value={customText}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400 dark:text-white/45">
              <IconCornerDownLeft className="size-3" stroke={1.75} />
              {shortcutLabel} {t("Send")}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                className="h-7 rounded-full px-3 text-xs text-zinc-600 hover:text-zinc-900 dark:text-white/70 dark:hover:bg-white/10 dark:hover:text-white"
                onClick={dismiss}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("Cancel")}
              </Button>
              <Button
                className="h-7 rounded-full bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-white dark:text-[#111111] dark:hover:bg-white/90"
                disabled={!customText.trim()}
                onClick={submitCustom}
                size="sm"
                type="button"
              >
                {t("Apply")}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-0.5 sm:flex-nowrap">
          <button
            className={cn(pillActionClass, "text-zinc-900 dark:text-white")}
            onClick={() => setDescribing(true)}
            type="button"
          >
            <IconSparkles
              aria-hidden
              className="size-3.5 shrink-0 text-[#3355ff] dark:text-[#6b85ff]"
              stroke={1.75}
            />
            <span>{labels.describe}</span>
          </button>
          {hasQuote ? (
            <>
              <span
                aria-hidden
                className="mx-1 hidden h-4 w-px shrink-0 bg-black/10 sm:block dark:bg-white/12"
              />
              <button
                className={pillActionClass}
                onClick={() => triggerPreset("quote")}
                type="button"
              >
                <IconQuote
                  aria-hidden
                  className="size-3.5 shrink-0 text-zinc-500 dark:text-white/55"
                  stroke={1.75}
                />
                <span>{labels.quote}</span>
              </button>
            </>
          ) : null}
          {editPresets.length > 0 ? (
            <>
              <span
                aria-hidden
                className="mx-1 hidden h-4 w-px shrink-0 bg-black/10 sm:block dark:bg-white/12"
              />
              {editPresets.map((preset) => {
                const Icon = PRESET_ICONS[preset];
                return (
                  <button
                    className={pillActionClass}
                    key={preset}
                    onClick={() => triggerPreset(preset)}
                    type="button"
                  >
                    <Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-zinc-500 dark:text-white/55"
                      stroke={1.75}
                    />
                    <span>{labels[preset]}</span>
                  </button>
                );
              })}
            </>
          ) : null}
        </div>
      )}
    </div>
  );

  return typeof document === "undefined"
    ? toolbar
    : createPortal(toolbar, document.body);
}
