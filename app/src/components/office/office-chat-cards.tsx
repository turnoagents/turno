// biome-ignore-all lint/suspicious/noArrayIndexKey: the preview grid is positional

import { IconChevronDown } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OfficeFileIcon } from "@/components/office/office-file-icon";
import { preloadOfficeEditor } from "@/components/office/office-preload";
import { Button } from "@/components/ui/button";
import type { OfficeDiffEntry, OfficeKind } from "@/lib/office/view";
import { cn } from "@/lib/utils";

/**
 * Chat cards for Office documents matching the CEO-approved Figma boards (#359):
 * 1. OfficePreviewCard — 40px file icon, title, subtitle ("Planilha · 3 abas · 12 KB"),
 *    black "Abrir" button, "Abrir em…" dropdown (text-only options, zero third-party logos),
 *    and mini table/document preview with "+ N linhas · M abas".
 * 2. OfficeCreatingCard — NO dot, NO spinner, NO status animation: ONLY text
 *    ("Escrevendo a parte 2 de 4…") + "Acompanhar" button + flat 2px bottom progress bar
 *    in text color with square corners.
 * 3. OfficeVersionDiffCard — 40px file icon, title, "Versão 3 · Atlas · agora", black "Abrir"
 *    button, bold summary ("2 células mudaram em Custos"), diff lines with strikethrough old
 *    and emerald new value, plus "Ver mudanças" and "Desfazer" buttons.
 */

export interface OfficePreviewCardProps {
  title: string;
  kind: OfficeKind;
  subtitle: string;
  previewRows?: string[][];
  extraSummary?: string;
  onOpen: () => void;
  onOpenExternal?: (target: "download" | "native") => void;
  className?: string;
}

export function OfficePreviewCard({
  title,
  kind,
  subtitle,
  previewRows,
  extraSummary,
  onOpen,
  onOpenExternal,
  className,
}: OfficePreviewCardProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);

  const nativeLabel =
    kind === "docx"
      ? t("Open in Word")
      : kind === "pptx"
        ? t("Open in PowerPoint")
        : t("Open in Excel");

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: passive hover preload of editor chunk
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card text-card-foreground",
        className,
      )}
      data-slot="office-preview-card"
      onMouseEnter={() => preloadOfficeEditor(kind)}
    >
      <div className="flex items-center gap-3 p-3.5">
        <OfficeFileIcon kind={kind} name={title} size={40} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-semibold text-sm text-foreground"
            title={title}
          >
            {title}
          </p>
          <p className="truncate text-muted-foreground text-xs">{subtitle}</p>
        </div>
        <div className="relative flex shrink-0 items-center gap-1.5">
          <Button
            className="h-8 rounded-lg bg-foreground px-3 font-medium text-background text-xs hover:bg-foreground/90"
            onClick={onOpen}
            onFocus={() => preloadOfficeEditor(kind)}
            size="sm"
            type="button"
          >
            {t("Open")}
          </Button>
          {onOpenExternal ? (
            <div className="relative">
              <Button
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className="h-8 gap-1 rounded-lg px-2.5 text-xs"
                onClick={() => setMenuOpen((v) => !v)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Open in…")}
                <IconChevronDown aria-hidden="true" className="size-3.5" />
              </Button>
              {menuOpen ? (
                <div
                  className="absolute top-full right-0 z-30 mt-1 w-48 rounded-lg border border-border bg-popover p-1 shadow-md"
                  role="menu"
                >
                  <button
                    className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenExternal("native");
                    }}
                    role="menuitem"
                    type="button"
                  >
                    {nativeLabel}
                  </button>
                  <button
                    className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenExternal("download");
                    }}
                    role="menuitem"
                    type="button"
                  >
                    {t("Download file")}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {previewRows && previewRows.length > 0 ? (
        <div className="border-t border-border bg-muted/30 px-3.5 py-2.5">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs tabular-nums">
              <tbody>
                {previewRows.slice(0, 4).map((row, rowIdx) => (
                  <tr
                    className={cn(
                      rowIdx === 0
                        ? "border-b border-border font-medium text-muted-foreground"
                        : "border-b border-border/50 last:border-b-0 text-foreground",
                    )}
                    key={`row-${rowIdx}`}
                  >
                    {row.slice(0, 5).map((cell, colIdx) => (
                      <td
                        className="max-w-[140px] truncate py-1 pr-3"
                        key={`cell-${rowIdx}-${colIdx}`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {extraSummary ? (
            <p className="mt-1.5 text-muted-foreground text-[11px]">
              {extraSummary}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface OfficeCreatingCardProps {
  title: string;
  kind: OfficeKind;
  /** e.g. "Escrevendo a parte 2 de 4…" */
  statusText: string;
  /** 0..100 */
  progressPercent: number;
  onFollow: () => void;
  className?: string;
}

/**
 * CEO rule from Figma: NO dot, NO spinner, NO status animation.
 * Only plain text + "Acompanhar" button + flat 2px bottom progress bar in text color with square corners.
 */
export function OfficeCreatingCard({
  title,
  kind,
  statusText,
  progressPercent,
  onFollow,
  className,
}: OfficeCreatingCardProps) {
  const { t } = useTranslation();
  const clamped = Math.max(0, Math.min(100, progressPercent));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: passive hover preload of editor chunk
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border border-border bg-card text-card-foreground",
        className,
      )}
      data-slot="office-creating-card"
      onMouseEnter={() => preloadOfficeEditor(kind)}
    >
      <div className="flex items-center gap-3 p-3.5">
        <OfficeFileIcon kind={kind} name={title} size={40} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-semibold text-sm text-foreground"
            title={title}
          >
            {title}
          </p>
          <p className="truncate text-muted-foreground text-xs">{statusText}</p>
        </div>
        <Button
          className="h-8 shrink-0 rounded-lg px-3 text-xs"
          onClick={onFollow}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Follow")}
        </Button>
      </div>
      {/* Flat 2px bottom progress bar in foreground text color, square corners */}
      <div
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={clamped}
        className="h-[2px] w-full bg-border"
        role="progressbar"
      >
        <div
          className="h-full bg-foreground"
          style={{ width: `${clamped}%`, borderRadius: 0 }}
        />
      </div>
    </div>
  );
}

export interface OfficeVersionDiffCardProps {
  title: string;
  kind: OfficeKind;
  versionNumber: number;
  actorName: string;
  relativeTime: string;
  summary: string;
  diffs: OfficeDiffEntry[];
  onOpen: () => void;
  onViewChanges: () => void;
  onUndo: () => void;
  undoing?: boolean;
  className?: string;
}

export function OfficeVersionDiffCard({
  title,
  kind,
  versionNumber,
  actorName,
  relativeTime,
  summary,
  diffs,
  onOpen,
  onViewChanges,
  onUndo,
  undoing = false,
  className,
}: OfficeVersionDiffCardProps) {
  const { t } = useTranslation();

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: passive hover preload of editor chunk
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card text-card-foreground",
        className,
      )}
      data-slot="office-version-diff-card"
      onMouseEnter={() => preloadOfficeEditor(kind)}
    >
      <div className="flex items-center gap-3 p-3.5">
        <OfficeFileIcon kind={kind} name={title} size={40} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-semibold text-sm text-foreground"
            title={title}
          >
            {title}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {t("Version {{version}} · {{actor}} · {{time}}", {
              version: versionNumber,
              actor: actorName,
              time: relativeTime,
            })}
          </p>
        </div>
        <Button
          className="h-8 shrink-0 rounded-lg bg-foreground px-3 font-medium text-background text-xs hover:bg-foreground/90"
          onClick={onOpen}
          size="sm"
          type="button"
        >
          {t("Open")}
        </Button>
      </div>

      <div className="border-t border-border bg-muted/25 px-3.5 py-2.5">
        <p className="font-semibold text-xs text-foreground">{summary}</p>
        {diffs.length > 0 ? (
          <ul className="mt-1.5 space-y-1 font-mono text-xs">
            {diffs.slice(0, 5).map((entry) => (
              <li
                className="flex flex-wrap items-baseline gap-1.5"
                key={`${entry.location}-${entry.before ?? ""}`}
              >
                <span className="font-semibold text-muted-foreground">
                  {entry.location}
                </span>
                {entry.before !== undefined && entry.before !== "" ? (
                  <span className="text-muted-foreground line-through">
                    {entry.before}
                  </span>
                ) : null}
                <span aria-hidden="true" className="text-muted-foreground">
                  →
                </span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  {entry.after ?? ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2.5 flex items-center gap-2">
          <Button
            className="h-7 rounded-md px-2.5 text-xs"
            onClick={onViewChanges}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("See changes")}
          </Button>
          <Button
            className="h-7 rounded-md px-2.5 text-xs"
            disabled={undoing}
            onClick={onUndo}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Undo")}
          </Button>
        </div>
      </div>
    </div>
  );
}
