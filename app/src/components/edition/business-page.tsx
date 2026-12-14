import {
  IconAddressBook,
  IconArrowUpRight,
  IconBriefcase,
  IconBuilding,
  IconBuildingFactory2,
  IconBuildingStore,
  IconCalculator,
  IconChartLine,
  IconCompass,
  IconCrane,
  IconHeadset,
  IconInfoCircle,
  IconPackages,
  IconPlus,
  IconReceipt,
  IconRuler2,
  IconSchool,
  IconSearch,
  IconStethoscope,
  IconTool,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { icons } from "@/lib/icons";
import { businessLinks } from "@/lib/openbot-for-business";
import { agoLabel } from "@/lib/relative-time";
import { type Surface, workspaceSurfaces } from "@/lib/surfaces";
import { cn } from "@/lib/utils";

/*
 * Shell · Business (Design System v1.1, §7; CEO 20/11).
 *
 * The page the sidebar's Business row opens: the client's areas as 320px cards, from
 * `workspaceSurfaces` (configuration, never hard-coded). The bar has Todas/Fixadas, the search and
 * the one primary ("Nova área"); the tip at the foot says where a new area comes from.
 */

type AreaFilter = "all" | "pinned";
type Tone = "info" | "success" | "warning" | "danger";

const TONES: readonly Tone[] = ["info", "success", "warning"];

const TONE_CLASS: Record<Tone, { box: string; dot: string }> = {
  info: {
    box: "bg-(--tint-info) text-(--status-info)",
    dot: "bg-(--status-info)",
  },
  success: {
    box: "bg-(--tint-success) text-(--status-online)",
    dot: "bg-(--status-online)",
  },
  warning: {
    box: "bg-(--tint-warning) text-(--text-warning)",
    dot: "bg-(--status-away)",
  },
  danger: {
    box: "bg-(--tint-danger) text-(--status-danger)",
    dot: "bg-(--status-danger)",
  },
};

function AreaCard({ index, surface }: { index: number; surface: Surface }) {
  const { t } = useTranslation();
  const tone = TONE_CLASS[surface.tone ?? TONES[index % TONES.length]];
  return (
    <Link
      className="group relative flex h-full w-[320px] max-w-full flex-col gap-3 rounded-xl border border-(--border-default) bg-(--bg-surface) p-4 outline-none transition-colors hover:border-(--border-strong) hover:shadow-card focus-visible:ring-2 focus-visible:ring-(--border-focus) max-sm:w-full"
      data-testid="business-area"
      to={surface.to}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-lg",
          tone.box,
        )}
      >
        <Icon icon={surface.icon ?? icons.workspace.surfaces} size={20} />
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-title-item text-(--text-strong)">
          {t(surface.label)}
        </span>
        {surface.description ? (
          <span className="line-clamp-2 text-body-small text-(--text-muted)">
            {t(surface.description)}
          </span>
        ) : null}
      </span>
      {surface.updatedAt ? (
        <span className="mt-auto flex items-center gap-1.5 text-caption text-(--text-muted)">
          <span aria-hidden className={cn("size-1.5 rounded-full", tone.dot)} />
          {t("Updated {{ago}} ago", {
            ago: agoLabel(surface.updatedAt),
          })}
        </span>
      ) : null}
      <IconArrowUpRight
        aria-hidden
        className="absolute top-4 right-4 size-4 text-(--text-muted) opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      />
    </Link>
  );
}

/** Apps we build with the company (Figma 201:382625). */
const BUSINESS_APPS = [
  {
    name: "CRM and leads",
    description: "Contacts and funnel.",
    icon: IconAddressBook,
  },
  {
    name: "Sales and targets",
    description: "Orders and monthly targets.",
    icon: IconChartLine,
  },
  {
    name: "Finance",
    description: "Bills and close.",
    icon: IconReceipt,
  },
  {
    name: "Simulations",
    description: "Price, margin and scenarios.",
    icon: IconCalculator,
  },
  {
    name: "Support",
    description: "WhatsApp and email.",
    icon: IconHeadset,
  },
  {
    name: "Stock and orders",
    description: "Inbound and restocking.",
    icon: IconPackages,
  },
  {
    name: "Engineering",
    description: "Calculations, reports and codes.",
    icon: IconRuler2,
  },
  {
    name: "Projects and sites",
    description: "Phases, deadlines and costs.",
    icon: IconCrane,
  },
  {
    name: "Contracts and proposals",
    description: "Templates, sending and signing.",
    icon: IconBriefcase,
  },
] as const;

/** Industry segments under the Business preview (Figma 201:382625). */
const BUSINESS_SEGMENTS = [
  { name: "Clinics and health", icon: IconStethoscope },
  { name: "Retail and stores", icon: IconBuildingStore },
  { name: "Firms and consultancies", icon: IconBriefcase },
  { name: "Services", icon: IconTool },
  { name: "Engineering and construction", icon: IconCompass },
  { name: "Manufacturing", icon: IconBuildingFactory2 },
  { name: "Schools and courses", icon: IconSchool },
] as const;

/**
 * Business closed / preview (Figma 201:382625): invitation, "Falar com a gente",
 * 3x3 grid of apps we build together, and 7 industry chips.
 */
function BusinessPreview() {
  const { i18n, t } = useTranslation();
  return (
    <div
      className="mx-auto flex w-full max-w-[780px] flex-col items-center px-2 pt-[6vh] pb-12 text-center sm:px-4"
      data-testid="business-preview"
    >
      <span
        aria-hidden
        className="mb-3 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-(--text-muted)"
      >
        <IconBuilding className="size-5" />
      </span>
      <h2 className="font-semibold text-(--text-strong) text-[18px] leading-6">
        {t("We open Business with you")}
      </h2>
      <p className="mt-2 max-w-[460px] text-balance text-[13.5px] text-(--text-muted) leading-5">
        {t(
          "We connect Turno to your company's systems and build your team's apps. After that, agents build new apps when you ask.",
        )}
      </p>
      <a
        className={cn(
          buttonVariants({ size: "sm" }),
          "mt-4 h-9 px-4 text-[13px]",
        )}
        href={businessLinks(i18n.language).sales}
        rel="noreferrer"
        target="_blank"
      >
        {t("Talk to us")}
      </a>

      <p className="mt-8 mb-3 text-[12.5px] text-(--text-muted)">
        {t("Apps we build with you")}
      </p>
      <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3">
        {BUSINESS_APPS.map((item) => {
          const ItemIcon = item.icon;
          return (
            <li key={item.name}>
              <div className="flex h-full items-center gap-3 rounded-xl border border-(--border-default) bg-(--bg-surface) px-3.5 py-3 text-left">
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--bg-muted) text-(--text-muted)"
                >
                  <ItemIcon className="size-4" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-(--text-strong) text-[13px] leading-4">
                    {t(item.name, { context: "business" })}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-(--text-muted) leading-4">
                    {t(item.description)}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-7 mb-3 text-[12.5px] text-(--text-muted)">
        {t("Made for your industry")}
      </p>
      <ul className="flex max-w-[660px] flex-wrap items-center justify-center gap-2">
        {BUSINESS_SEGMENTS.map((segment) => {
          const SegmentIcon = segment.icon;
          return (
            <li key={segment.name}>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-(--border-default) bg-(--bg-surface) px-3 py-1.5 text-[12.5px] text-(--text-strong)">
                <SegmentIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-(--text-muted)"
                />
                {t(segment.name)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function BusinessPage({
  surfaces = workspaceSurfaces,
}: {
  surfaces?: readonly Surface[];
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<AreaFilter>("all");
  const [search, setSearch] = useState("");
  const [newAreaOpen, setNewAreaOpen] = useState(false);
  const openNewArea = useCallback(() => setNewAreaOpen(true), []);

  const needle = search.trim().toLowerCase();
  const shown = surfaces.filter((surface) => {
    if (filter === "pinned" && !surface.pinned) return false;
    if (!needle) return true;
    return `${t(surface.label)} ${surface.description ? t(surface.description) : ""}`
      .toLowerCase()
      .includes(needle);
  });

  const tip = t(
    "Areas come from each client's configuration. Ask your agent for a new area, or go to Settings › Business.",
  );

  // Figma 201:383358: with no area the page is the invitation alone, no bar and no tip.
  const none = surfaces.length === 0;

  return (
    <PageShell
      action={
        none ? undefined : (
          <Button
            data-testid="business-new-area"
            onClick={() => setNewAreaOpen(true)}
          >
            <IconPlus />
            {t("New area")}
          </Button>
        )
      }
      description={t("The areas of your workspace, each with its own place.")}
      phoneAction={
        none ? undefined : { label: t("New area"), onClick: openNewArea }
      }
      title={t("Business")}
      titleIcon={icons.workspace.business}
      toolbar={
        none ? undefined : (
          <>
            <SegmentedControl
              aria-label={t("Areas")}
              onValueChange={setFilter}
              options={[
                { id: "all", label: t("All areas") },
                { id: "pinned", label: t("Pinned areas") },
              ]}
              value={filter}
            />
            <div className="relative w-32 min-w-0 sm:w-60">
              <IconSearch
                aria-hidden
                className="pointer-events-none absolute top-2 left-2.5 size-4 text-(--text-muted)"
              />
              <Input
                aria-label={t("Search areas")}
                className="h-8 pr-7 pl-8"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("Search areas")}
                value={search}
              />
              <kbd className="pointer-events-none absolute top-2 right-2 hidden rounded border border-(--border-default) px-1 text-caption-micro text-(--text-muted) sm:block">
                /
              </kbd>
            </div>
          </>
        )
      }
    >
      {none ? (
        <BusinessPreview />
      ) : shown.length === 0 ? (
        <PageEmpty
          icon={IconBuilding}
          title={
            needle
              ? t("No area matches your search.")
              : t("No pinned areas yet.")
          }
        >
          {needle
            ? t("Try another word, or show every area.")
            : t("Pin an area to keep it at the top of this page.")}
        </PageEmpty>
      ) : (
        <div className="flex max-w-[1008px] flex-wrap gap-6">
          {shown.map((surface) => (
            <AreaCard
              index={surfaces.indexOf(surface)}
              key={surface.id}
              surface={surface}
            />
          ))}
        </div>
      )}
      {none ? null : (
        <p className="mt-8 flex items-start gap-2 rounded-lg bg-(--bg-sunken) px-4 py-3 text-body-small text-(--text-muted)">
          <IconInfoCircle
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-(--icon-default)"
          />
          {tip}
        </p>
      )}

      <Dialog onOpenChange={setNewAreaOpen} open={newAreaOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("New area")}</DialogTitle>
            <DialogDescription>{tip}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setNewAreaOpen(false)}>{t("Got it")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
