import { IconLayoutDashboard, IconPuzzle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import { AboutPage } from "@/components/settings/about-page";
import {
  EmbeddedSettings,
  SettingsPage,
} from "@/components/settings/settings-page";
import { SettingsSection } from "@/components/settings/settings-template";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { componentTitle } from "@/lib/components/component-words";
import { componentListQueryOptions } from "@/lib/components/queries";
import { galleryComponent } from "@/lib/copilot/gallery-registry";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";

/**
 * About {{product}} (/settings/about): version, updates, and (in development builds only) the
 * published components gallery as a titled section below.
 */
export function AboutSettingsPage() {
  const { t } = useTranslation();
  const development = import.meta.env?.DEV === true;

  return (
    <SettingsPage
      pageId="about"
      title={t("About {{product}}", { product: appConfig.brand.productName })}
    >
      <div id="sobre">
        <EmbeddedSettings>
          <AboutPage />
        </EmbeddedSettings>
      </div>
      {development ? (
        <SettingsSection
          description={t("Only appears in development.")}
          id="desenvolvimento"
          title={t("Development")}
        >
          <EmbeddedSettings>
            <DevelopmentTab />
          </EmbeddedSettings>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

/** The gallery rendered in development builds: published components, one per row. */
export function DevelopmentTab() {
  const { t } = useTranslation();
  const components = useQuery(componentListQueryOptions());
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";
  const published = components.data?.filter((component) => component.published);
  return (
    <PageSection
      description={t("Only appears in development.")}
      title={t("Components gallery")}
    >
      {components.isPending ? (
        <LoadingRows className="mt-4" rows={3} />
      ) : components.error ? (
        <LoadError
          className="mt-4"
          message={t("Couldn't load components.")}
          onRetry={() => void components.refetch()}
          retrying={components.isFetching}
        />
      ) : published?.length === 0 ? (
        <PageEmpty
          icon={IconPuzzle}
          title={
            edition === "personal"
              ? t("No components yet")
              : t("Nothing published yet")
          }
        >
          {edition === "personal"
            ? t(
                "Components show up here once Turno has loaded them. Reload the page if this stays empty.",
              )
            : t("When an admin publishes a component, it will show up here.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {published?.map((component, index) => (
            <div data-testid={`gallery-${component.name}`} key={component.name}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <RowMark>
                  <IconLayoutDashboard className="size-4" />
                </RowMark>
                <ItemContent>
                  <ItemTitle>
                    {componentTitle(component.name, component.title)}
                  </ItemTitle>
                  <ItemDescription>
                    {galleryComponent(component.name)?.summary
                      ? t(galleryComponent(component.name)?.summary as string)
                      : component.publishedDescription}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    render={(props) => (
                      <Link
                        {...props}
                        params={{ name: component.name }}
                        to="/settings/components-gallery/$name"
                      />
                    )}
                    size="sm"
                    variant="ghost"
                  >
                    {t("Open")}
                  </Button>
                </ItemActions>
              </Item>
            </div>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
