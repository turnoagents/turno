import { IconSparkles } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { Button } from "@/components/ui/button";
import { KeepHyphenated } from "@/components/ui/keep-hyphenated";
import type { AgentTemplate } from "@/lib/agents/templates";
import { cn } from "@/lib/utils";
import { appLabel } from "./areas";
import { TemplateStatsRow } from "./template-stats";
import { useInstallTemplate } from "./use-install";

/** The small round-cornered logo of an app the agent works in, from the vendor's own artwork. */
function AppMark({ app, size = "size-5" }: { app: string; size?: string }) {
  return (
    <span className="inline-flex shrink-0" title={appLabel(app)}>
      <VendorMark className={size} id={app} name={appLabel(app)} />
    </span>
  );
}

/**
 * One ready-made agent as the CEO drew it: the apps it uses at the top, its name and what it does,
 * and at the foot how it was received (only once that exists). On hover or focus the border lights
 * and "Preview" and "Install" appear on the right; "Preview" turns the SAME card into an example run
 * of three steps, with "Back" and "Install". The card as a whole opens the agent's own page; the two
 * buttons sit above that link. Nothing is cut: names wrap, and so do the descriptions.
 *
 * On a touch screen there is no hover, so the two actions are always there.
 */
export function ReadyCard({
  template,
  search = { tab: "ready" },
}: {
  template: AgentTemplate;
  /** Where the card's page should return to: the ready tab, area and search it came from. */
  search?: { tab: "ready"; area?: string; q?: string };
}) {
  const { t } = useTranslation();
  const [previewing, setPreviewing] = useState(false);
  const { busy, failed, install } = useInstallTemplate(template);
  const headingId = `ready-${template.id}-name`;

  const installButton = (
    <Button
      className="rounded-xl"
      disabled={busy}
      onClick={() => void install()}
    >
      {busy ? t("Installing…") : t("Install")}
    </Button>
  );
  const failure = failed ? (
    <p className="text-destructive text-xs" role="alert">
      {t("Couldn't create this agent. Try again.")}
    </p>
  ) : null;

  if (previewing) {
    return (
      <article
        aria-labelledby={headingId}
        className="flex h-full min-h-44 flex-col gap-3 rounded-2xl border border-ring/70 bg-card p-4"
        data-template={template.id}
        data-view="preview"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="min-w-0 font-semibold text-sm" id={headingId}>
            {template.name}
          </h3>
          <span className="shrink-0 text-muted-foreground text-sm">
            {t("Example")}
          </span>
        </div>
        <ol className="flex flex-col gap-3">
          {template.sample.map((step) => (
            <li
              className="flex items-start gap-2.5 text-sm"
              key={`${step.app ?? "agent"}-${step.text}`}
            >
              <span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center">
                {step.app ? (
                  <AppMark app={step.app} size="size-[18px]" />
                ) : (
                  <IconSparkles
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                )}
              </span>
              <span className="min-w-0">{step.text}</span>
            </li>
          ))}
        </ol>
        {failure}
        <div className="mt-auto flex items-center justify-end gap-2">
          <Button
            className="rounded-xl text-muted-foreground"
            onClick={() => setPreviewing(false)}
            variant="ghost"
          >
            {t("Back")}
          </Button>
          {installButton}
        </div>
      </article>
    );
  }

  return (
    <article
      aria-labelledby={headingId}
      className="group relative flex h-full min-h-44 flex-col gap-2 rounded-2xl border border-border bg-card p-4 transition-colors hover:border-ring/70 focus-within:border-ring/70"
      data-template={template.id}
      data-view="card"
    >
      <ul aria-label={t("Apps")} className="flex min-h-5 items-center gap-2">
        {template.apps.map((app) => (
          /*
           * A FLEX ITEM, NOT A LINE. As a plain block the li put its mark on a text baseline: a logo
           * has none and sat on the bottom edge, an initial has one and dropped 4 px below the logos
           * beside it. Flex centres both in the same 20 px, and the step stays the 28 px of box plus gap.
           */
          <li className="flex" key={app}>
            <AppMark app={app} />
          </li>
        ))}
      </ul>
      <h3 className="font-semibold text-sm" id={headingId}>
        {/* The whole card is this link; the buttons below sit above it. */}
        <Link
          className="outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
          params={{ templateId: template.id }}
          search={search}
          to="/bots/ready/$templateId"
        >
          {template.name}
        </Link>
      </h3>
      <p className="text-muted-foreground text-sm leading-snug">
        <KeepHyphenated>{template.roleDescription}</KeepHyphenated>
      </p>
      {failure}
      <div className="mt-auto flex min-h-9 items-center justify-between gap-3 pt-2">
        <TemplateStatsRow stats={template.stats} />
        <div
          className={cn(
            "relative ml-auto flex items-center gap-2 transition-opacity",
            "md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100",
          )}
        >
          {template.sample.length > 0 ? (
            <Button
              className="rounded-xl text-muted-foreground hover:text-foreground"
              onClick={() => setPreviewing(true)}
              variant="ghost"
            >
              {t("Preview")}
            </Button>
          ) : null}
          {installButton}
        </div>
      </div>
    </article>
  );
}
