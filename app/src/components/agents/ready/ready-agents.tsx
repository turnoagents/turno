import { IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { agentTemplatesQueryOptions } from "@/lib/agents/templates";
import { cn } from "@/lib/utils";
import {
  AREA_NAME,
  areaOf,
  areasWith,
  matchesSearch,
  OTHER_AREA,
} from "./areas";
import { ReadyCard } from "./ready-card";

/**
 * "Agentes prontos", inside Agents (the CEO took it off the home page, 17/11): a title and a line
 * under it, the search on the right, a tab per area, and the cards two to a row (one on a phone).
 *
 * A search looks across every area and leaves no tab selected, because "no match in Sales" for
 * something that lives in Support is the wrong answer; pressing a tab clears it.
 */
export function ReadyAgents({
  initialArea,
  initialQuery,
}: {
  /** The area and search a returning card came from. */
  initialArea?: string;
  initialQuery?: string;
} = {}) {
  const { t, i18n } = useTranslation();
  const templates = useQuery(agentTemplatesQueryOptions(i18n.language));
  const [picked, setPicked] = useState<string | null>(initialArea ?? null);
  const [query, setQuery] = useState(initialQuery ?? "");
  const all = templates.data ?? [];
  const areas = areasWith(all);
  const searching = query.trim() !== "";
  const area = picked && areas.includes(picked) ? picked : areas[0];
  const shown = searching
    ? all.filter((template) => matchesSearch(template, query))
    : all.filter((template) => areaOf(template) === area);
  const cardSearch = {
    tab: "ready" as const,
    ...(area ? { area } : {}),
    ...(query.trim() ? { q: query.trim() } : {}),
  };

  if (templates.isPending) return null;
  if (templates.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {t("Couldn't load the ready-made agents.")}
      </p>
    );
  if (all.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        {t("There are no ready-made agents here yet.")}
      </p>
    );

  return (
    <section
      aria-labelledby="ready-agents-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-semibold text-base" id="ready-agents-heading">
            {t("Ready-made agents")}
          </h2>
          <p className="mt-0.5 text-muted-foreground text-sm">
            {t(
              "Ready-made agents that work in the tools your team already uses.",
            )}
          </p>
        </div>
        <div className="relative w-full sm:w-64 sm:shrink-0">
          <IconSearch
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("Search agents or apps")}
            className="h-10 rounded-xl pl-9"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search agents or apps")}
            type="search"
            value={query}
          />
        </div>
      </div>

      <div
        aria-label={t("Areas")}
        className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1"
        role="tablist"
      >
        {areas.map((key) => {
          const selected = !searching && key === area;
          return (
            <button
              aria-selected={selected}
              className={cn(
                "h-9 shrink-0 rounded-full px-4 text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                selected
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              key={key}
              onClick={() => {
                setQuery("");
                setPicked(key);
              }}
              role="tab"
              type="button"
            >
              {key === OTHER_AREA ? t("Other") : t(AREA_NAME[key] ?? "Other")}
            </button>
          );
        })}
      </div>

      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("No agent or app matches “{{query}}”.", { query: query.trim() })}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {shown.map((template) => (
            <li className="min-w-0" key={template.id}>
              <ReadyCard search={cardSearch} template={template} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
