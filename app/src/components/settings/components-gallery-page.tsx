import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AdminComponentPreview } from "@/components/component-preview";
import { SettingsItemBackground } from "@/components/settings/background";
import {
  SettingsPage,
  useEmbeddedSettings,
} from "@/components/settings/settings-page";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  componentDescription,
  componentTitle,
} from "@/lib/components/component-words";
import { componentListQueryOptions } from "@/lib/components/queries";
import { cn } from "@/lib/utils";

/**
 * The gallery of compiled components. Governance for any one of them is its own page, because a
 * component carries per-Bot grants, per-function grants and an editable description — more than a
 * tile can hold.
 */
export function ComponentsGalleryPage() {
  const { t } = useTranslation();
  const embedded = useEmbeddedSettings();
  const top = embedded ? "mt-0" : "mt-12";
  const components = useQuery(componentListQueryOptions());

  return (
    <SettingsPage
      description={t(
        "Choose which components each agent can display. Published components are available to all agents by default. Changes and blocked requests appear in Audit.",
      )}
      title={t("UI components")}
    >
      {/*
       * Pending, error, empty, rows — in that order. Pending draws nothing rather than a
       * placeholder, and it has to come first: the empty sentence would otherwise stand there
       * asserting there are no components for as long as the fetch takes.
       */}
      {components.isPending ? (
        <LoadingRows className={top} rows={4} />
      ) : components.error ? (
        <LoadError
          className={top}
          message={t("Couldn't load components.")}
          onRetry={() => void components.refetch()}
          retrying={components.isFetching}
        />
      ) : components.data?.length === 0 ? (
        <Empty className={`${top} min-h-[30dvh] border border-dashed`}>
          <EmptyHeader>
            <EmptyTitle>{t("No components yet")}</EmptyTitle>
            <EmptyDescription className="text-pretty">
              {t("Components your agents can use will show here.")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className={`${top} grid w-full grid-cols-1 gap-4 md:grid-cols-2`}>
          {components.data?.map((component) => (
            /*
             * A real link rather than a button, so a component can be opened in a new tab the way
             * anything else addressable can. Its name comes from the title and description below:
             * the preview is `aria-hidden`, so nothing inside it reaches the accessible name.
             */
            <Link
              className="flex aspect-square flex-col overflow-hidden rounded-lg border border-border bg-card text-left outline-none transition-colors hover:border-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              data-testid={`component-${component.name}`}
              key={component.name}
              params={{ name: component.name }}
              to="/admin/components/$name"
            >
              <div className="min-h-28 p-4">
                <div className="flex flex-row items-center gap-2">
                  <div
                    className={cn("inline-block size-1.5 rounded-full", {
                      "bg-muted-foreground": !component.published,
                      "bg-success": component.published,
                    })}
                  />
                  <h4 className="line-clamp-1 font-medium text-sm">
                    {componentTitle(component.name, component.title)}
                  </h4>
                </div>
                <p className="mt-2 line-clamp-2 text-muted-foreground text-xs">
                  {componentDescription(
                    component.name,
                    component.draftDescription,
                  )}
                </p>
              </div>
              <div className="relative flex-1">
                {/*
                 * The artwork is sized explicitly. Left to itself it carries a viewBox and no width
                 * or height, which resolves to the full width and a height derived from its 3:2
                 * ratio — taller than this box, and `overflow-hidden` clips at the border rather
                 * than the padding, so it escaped the inset and met the tile's corners square.
                 * `slice` crops it to whatever shape it is given instead.
                 */}
                <div className="absolute top-0 left-0 h-full w-full p-3">
                  <SettingsItemBackground className="h-full w-full rounded-md" />
                </div>
                <div className="absolute top-0 left-0 z-10 h-full w-full p-3">
                  <AdminComponentPreview
                    kind={component.kind}
                    name={component.name}
                  />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </SettingsPage>
  );
}
