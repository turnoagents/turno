import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useKnowledgeTabsVisible } from "@/components/knowledge/knowledge-tabs";
import { DetailPanel, PANEL_WIDTH } from "@/components/layout/detail-panel";
import { PageShell } from "@/components/layout/page-shell";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { icons } from "@/lib/icons";
import { cn } from "@/lib/utils";

export type KnowledgeSection = "documents" | "memory";

/**
 * The Conhecimento shell the CEO approved (Figma 162:376267, 06/12): the page bar with the search,
 * the filter and the verbs; a 212 px rail with Documentos · Memórias on top and the section's own
 * list under it; the content beside it; and, when something is open, a column on the right.
 *
 * The rail goes away on a phone (Figma 188:350810): the switch and the section's chips sit on top of
 * the list instead, and an open item comes up as a sheet.
 */
export function KnowledgeShell({
  action,
  children,
  detail,
  detailActions,
  detailBare = false,
  detailFooter,
  detailTitle,
  detailTitleNode,
  onCloseDetail,
  rail,
  section,
  toolbar,
}: {
  action?: ReactNode;
  children: ReactNode;
  /**
   * The open item, in the column on the right: the same split card, 440 px and draggable, as the
   * Library's open file (Figma 163:377445, 188:329675); a sheet when the window is too narrow.
   */
  detail?: ReactNode;
  /** Icon buttons in the column's header, before expand and close. */
  detailActions?: ReactNode;
  /** The detail lays itself out and scrolls its own body (the open document, the Drive picker). */
  detailBare?: boolean;
  /** The column's foot, always visible. */
  detailFooter?: ReactNode;
  detailTitle?: string;
  /** A richer title than the plain words (a type tag before the name). */
  detailTitleNode?: ReactNode;
  onCloseDetail?: () => void;
  /** The section's own list under the switch: collections, or whose memories. */
  rail?: ReactNode;
  section: KnowledgeSection;
  toolbar?: ReactNode;
}) {
  const { t } = useTranslation();
  const [width, setWidth] = useState(PANEL_WIDTH);
  const showSwitch = useKnowledgeTabsVisible();
  const switcher = showSwitch ? <KnowledgeSwitch section={section} /> : null;
  return (
    <DetailPanel
      actions={detailActions}
      backOnMobile
      detail={
        detail ? (
          <div
            className={cn(detailBare ? "flex min-h-0 flex-1 flex-col" : "p-5")}
            data-testid="knowledge-detail"
          >
            {detail}
          </div>
        ) : null
      }
      detailScroll={!detailBare}
      detailWidth={width}
      footer={detailFooter}
      maxDetailWidth={720}
      minDetailWidth={320}
      onClose={() => onCloseDetail?.()}
      onDetailWidthChange={setWidth}
      open={Boolean(detail)}
      resizeLabel={t("Resize the column")}
      splitCards
      title={detailTitleNode ?? detailTitle}
    >
      <PageShell
        action={action}
        description={t("What your agents know, in one place.")}
        flush
        title={t("Knowledge")}
        titleIcon={icons.navigation.knowledge}
        toolbar={toolbar}
        width="full"
      >
        <div className="flex min-h-0 flex-1" data-testid="knowledge-shell">
          <aside
            aria-label={t("Knowledge")}
            className="hidden w-[212px] shrink-0 flex-col gap-3 overflow-y-auto border-border border-r px-2 py-2 md:flex"
          >
            {switcher}
            {rail}
          </aside>
          <div className="min-w-0 flex-1 overflow-y-auto px-4 pt-2 pb-6">
            {switcher ? <div className="mb-3 md:hidden">{switcher}</div> : null}
            {children}
          </div>
        </div>
      </PageShell>
    </DetailPanel>
  );
}

/** Documentos · Memórias, each its own address so Back and a reload keep the section. */
function KnowledgeSwitch({ section }: { section: KnowledgeSection }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <SegmentedControl
      aria-label={t("Knowledge")}
      className="w-full"
      dense
      onValueChange={(value) =>
        void navigate({
          to: value === "memory" ? "/knowledge/memory" : "/knowledge/documents",
        })
      }
      options={[
        { id: "documents", label: t("Documents") },
        { id: "memory", label: t("Memories") },
      ]}
      stretch
      value={section}
    />
  );
}

/** One line of the rail: an icon or face, the name, and its count at the right. */
export function KnowledgeRailRow({
  active,
  count,
  icon,
  label,
  onClick,
  testId,
}: {
  active: boolean;
  count?: number;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring",
        active && "bg-(--bg-selected) font-medium text-(--text-strong)",
      )}
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      <span className="grid size-4 shrink-0 place-items-center text-(--text-muted) [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count === undefined ? null : (
        <span className="shrink-0 text-(--text-muted) text-xs tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}

/** A small heading inside the rail ("Por agente", "Coleções da empresa"), with an optional verb. */
export function KnowledgeRailHeading({
  action,
  children,
}: {
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-7 items-center justify-between gap-2 px-2 pt-1">
      <span className="text-(--text-muted) text-[11.5px]">{children}</span>
      {action}
    </div>
  );
}
