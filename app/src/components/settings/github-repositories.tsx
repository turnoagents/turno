import { IconBrandGithub, IconLock, IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import {
  type GithubRepositoriesView,
  githubRepositoriesQueryOptions,
} from "@/lib/identity/queries";

/**
 * What the deployment's GitHub App actually reaches, on the person's GitHub page.
 *
 * WHY THIS SECTION EXISTS. Approving the app and installing it are two different acts, and only the
 * second gives it any repository. The screen used to show the account name and a Disconnect button,
 * so a person who had done the first and not the second read it as connected — while every call the
 * agent made came back 404. The empty state below is therefore the most important part of this
 * component, not a fallback: it is the only place that says "nothing is reachable yet", and a test
 * fails if it goes away.
 *
 * WHY THE TITLE IS THIS LONG. The page already has a "Repositories" section, the webhooks whose
 * events start work. Two sections called the same thing, one after the other, read as one list with
 * a bug. This one is about permission ("which repositories may the agents touch"), so its title and
 * its description say that; the webhook one keeps its own.
 *
 * The list is what the installation exposes, which is what an agent can use — not everything the
 * person can see. Changing it is done on GitHub, through the same button, because the choice belongs
 * to the installation and is a permission decision this screen cannot make for it.
 */
export function GithubRepositories({ appName }: { appName: string }) {
  const { t } = useTranslation();
  const query = useQuery(githubRepositoriesQueryOptions());
  const [filter, setFilter] = useState("");

  // No deployment GitHub App: there is nothing to install, so the section is not drawn at all.
  if (query.data === null) return null;
  if (query.isPending) return null;
  if (query.error) {
    return (
      <PageSection title={t("Repositories your agents can reach")}>
        <p className="text-destructive text-sm" role="alert">
          {t("Couldn't read your GitHub repositories: {{reason}}", {
            reason: query.error.message,
          })}
        </p>
      </PageSection>
    );
  }

  const view = query.data as GithubRepositoriesView;
  const repositories = view.repositories.filter((repository) =>
    repository.fullName.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  if (!view.installed) {
    return (
      <PageSection title={t("Repositories your agents can reach")}>
        <PageEmpty
          action={
            <Button
              render={
                <a href={view.installUrl} rel="noreferrer" target="_blank" />
              }
              size="sm"
              variant="outline"
            >
              {t("Install on GitHub")}
            </Button>
          }
          icon={IconBrandGithub}
          title={t("{{app}} isn't installed on any repository yet", {
            app: appName,
          })}
        >
          {t(
            "Your agents can't read or write on GitHub until you install it. You choose there which repositories they may use.",
          )}
        </PageEmpty>
      </PageSection>
    );
  }

  return (
    <PageSection
      action={
        <Button
          render={<a href={view.installUrl} rel="noreferrer" target="_blank" />}
          size="sm"
          variant="outline"
        >
          {t("Choose repositories")}
        </Button>
      }
      description={t(
        "Which repositories the agents may use: only those where the {{app}} app is installed. The section below is something else — GitHub events that start work.",
        { app: appName },
      )}
      title={t("Repositories your agents can reach")}
    >
      <div className="relative mb-2">
        <IconSearch
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label={t("Filter repositories")}
          className="pl-8"
          onChange={(event) => setFilter(event.target.value)}
          placeholder={
            view.repositories.length === 1
              ? t("Filter 1 repository")
              : t("Filter {{count}} repositories", {
                  count: view.repositories.length,
                })
          }
          type="search"
          value={filter}
        />
      </div>
      {repositories.length === 0 ? (
        <p className="px-1 py-3 text-muted-foreground text-sm">
          {view.repositories.length === 0
            ? t("The app is installed, but no repository was given to it.")
            : t("No repository by that name.")}
        </p>
      ) : (
        <PageRows>
          {repositories.map((repository) => (
            <Item key={repository.fullName} size="sm">
              <ItemContent>
                <ItemTitle>{repository.fullName}</ItemTitle>
              </ItemContent>
              {repository.private ? (
                <ItemActions>
                  <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
                    <IconLock aria-hidden="true" className="size-3.5" />
                    {t("Private")}
                  </span>
                </ItemActions>
              ) : null}
            </Item>
          ))}
        </PageRows>
      )}
      {view.truncated ? (
        <p className="mt-2 text-muted-foreground text-xs">
          {t("Showing the first {{count}} of {{total}}.", {
            count: view.repositories.length,
            total: view.total,
          })}
        </p>
      ) : null}
    </PageSection>
  );
}
