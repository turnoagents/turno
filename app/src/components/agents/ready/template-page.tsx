import {
  IconChevronRight,
  IconLink,
  IconPlus,
  IconSparkles,
  IconUser,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type AgentTemplateDetail,
  agentTemplateQueryOptions,
} from "@/lib/agents/templates";
import { cn } from "@/lib/utils";
import { AREA_NAME, areaOf, OTHER_AREA } from "./areas";
import { useInstallTemplate } from "./use-install";

/**
 * Whether the person already has this agent. The install names the copy "Name" or "Name 2", and
 * that is the only trace it leaves on the agent itself, so this reads the names: an agent the
 * person renamed after installing is not counted. Said in the notes; a stored template id would
 * make it exact.
 */
export function hasInstalled(
  template: Pick<AgentTemplateDetail, "name">,
  names: readonly string[],
): boolean {
  const own = new RegExp(
    `^${template.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?$`,
  );
  return names.some((name) => own.test(name));
}

/** `2026-11-13` as "13 de nov. de 2026", in the person's language. */
export function longDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(`${day}T12:00:00`),
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-4 py-2 text-sm sm:grid-cols-[10rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/**
 * A ready-made agent on a page of its own, opened from its card: who it is and whether it is added,
 * the skills it brings, everything it is told, and its sheet. Everything is readable in full: the
 * instructions are the whole text, and a long skill opens in place.
 *
 * The header is the app's own page header (title, a line under it, the actions on the right), with
 * the agent's face as the title's mark and the state as the first thing on the line under it.
 */
export function TemplatePage({
  templateId,
  backSearch = { tab: "ready" },
}: {
  templateId: string;
  /** The ready tab, area and search to return to. */
  backSearch?: { tab: "ready"; area?: string; q?: string };
}) {
  const { t, i18n } = useTranslation();
  const template = useQuery(
    agentTemplateQueryOptions(templateId, i18n.language),
  );
  const agents = useQuery(agentListQueryOptions());
  const [open, setOpen] = useState<string | null>(null);
  const detail = template.data;
  const { busy, failed, install } = useInstallTemplate({ id: templateId });
  const back = {
    label: t("Ready-made agents"),
    /*
     * THE SEARCH THE PERSON CAME FROM, AND THE LIST'S OWN LAST STATE. `backSearch` is the ready tab,
     * area and query the card was opened from — the address it carries is the one they just left. When
     * it is absent (a link from outside), `parentLink` falls back to where `/bots` was left, and then to
     * the plain page.
     */
    linkProps: {
      ...parentLink("/bots"),
      ...(backSearch ? { search: backSearch } : {}),
    },
  };
  // A stable component, so the page header does not remount the face on every render. The header
  // gives its mark 24px; a face wants 36, so the size is ours and the header's is ignored.
  const Face = useMemo(
    () =>
      detail
        ? () => (
            <span className="inline-flex size-9 shrink-0">
              <AbstractAvatar
                imageUrl={null}
                name={detail.name}
                seed={detail.avatarSeed}
                size={36}
              />
            </span>
          )
        : undefined,
    [detail],
  );
  if (template.isPending)
    return (
      <PageShell backButton={back} title={t("Ready-made agents")}>
        <LoadingRows rows={4} />
      </PageShell>
    );
  if (template.error || !detail)
    return (
      <PageShell backButton={back} title={t("Ready-made agents")}>
        <LoadError
          message={t("Couldn't load this agent.")}
          onRetry={() => void template.refetch()}
          retrying={template.isFetching}
        />
      </PageShell>
    );

  /*
   * Whether THIS person added it, not whether the workspace has one: an administrator's roster
   * contains everybody's Bots, so another account's copy made the page say "Added" and hide the
   * action this person still needs (#543).
   */
  const added = hasInstalled(
    detail,
    (agents.data ?? [])
      .filter((agent) => agent.mine)
      .map((agent) => agent.name),
  );
  const area = areaOf(detail);
  const copy = () => {
    const link = `${location.origin}/bots/ready/${encodeURIComponent(detail.id)}`;
    void navigator.clipboard
      ?.writeText(link)
      .then(() => toast.add({ title: t("Link copied"), type: "success" }))
      .catch(() =>
        toast.add({ title: t("Couldn't copy link"), type: "error" }),
      );
  };

  return (
    <PageShell
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={copy} variant="outline">
            <IconLink />
            {t("Copy link")}
          </Button>
          <Button disabled={busy} onClick={() => void install()}>
            <IconPlus />
            {busy ? t("Installing…") : t("Add agent")}
          </Button>
        </div>
      }
      backButton={back}
      description={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge dot={added ? "bg-emerald-500" : undefined}>
            {added ? t("Added") : t("Not added")}
          </Badge>
          <span>
            {t("{{description}} · by {{creator}}", {
              description: detail.roleDescription,
              creator: detail.creator,
            })}
          </span>
        </span>
      }
      title={detail.name}
      titleIcon={Face}
    >
      <div className="flex flex-col gap-6" data-template={detail.id}>
        {failed ? (
          <p className="text-destructive text-sm" role="alert">
            {t("Couldn't create this agent. Try again.")}
          </p>
        ) : null}

        <p className="flex items-start gap-2 text-muted-foreground text-sm">
          <IconUser aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t(
            "Made by the Turno team, from the ready-made agents. Once added, it can act on your behalf.",
          )}
        </p>

        {detail.skills.length > 0 ? (
          <section aria-labelledby="template-skills">
            <h2 className="font-medium text-sm" id="template-skills">
              {t("Skills")}
            </h2>
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-card">
              {detail.skills.map((skill) => {
                const expanded = open === skill.title;
                return (
                  <li key={skill.title}>
                    <button
                      aria-expanded={expanded}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => setOpen(expanded ? null : skill.title)}
                      type="button"
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                        <IconSparkles aria-hidden className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-sm">
                          {skill.title}
                        </span>
                        <span className="block text-muted-foreground text-sm">
                          {skill.summary}
                        </span>
                      </span>
                      <IconChevronRight
                        aria-hidden
                        className={cn(
                          "size-4 shrink-0 text-muted-foreground transition-transform",
                          expanded && "rotate-90",
                        )}
                      />
                    </button>
                    {expanded ? (
                      <div className="whitespace-pre-wrap border-border border-t px-4 py-3 text-sm">
                        {skill.instructions}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="template-info">
          <h2 className="font-medium text-sm" id="template-info">
            {t("Information")}
          </h2>
          <div className="mt-3 rounded-xl border border-border bg-card p-4">
            <p className="whitespace-pre-wrap text-sm leading-relaxed">
              {detail.instructions}
            </p>
            <dl className="mt-4 divide-y divide-border border-border border-t">
              <Row label={t("Creator")}>{detail.creator}</Row>
              <Row label={t("Origin")}>{t("Ready-made agent")}</Row>
              <Row label={t("Category")}>
                {area === OTHER_AREA
                  ? t("Other")
                  : t(AREA_NAME[area] ?? "Other")}
              </Row>
              {detail.version === undefined ? null : (
                <Row label={t("Version")}>{detail.version}</Row>
              )}
              {detail.updated === undefined ? null : (
                <Row label={t("Updated")}>
                  {longDay(detail.updated, i18n.language)}
                </Row>
              )}
            </dl>
          </div>
        </section>
      </div>
    </PageShell>
  );
}
