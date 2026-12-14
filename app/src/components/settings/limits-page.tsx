import {
  IconChevronRight,
  IconListSearch,
  IconPlus,
  IconShieldX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { UnavailableState } from "@/components/layout/unavailable";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ruleLabel } from "@/lib/boundaries/rules";
import { isServiceUnavailable } from "@/lib/client";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import { actionPolicyQueryOptions } from "@/lib/computers/queries";

const DESCRIPTION =
  "Define actions that agents must never take. Turno checks these rules before an agent acts on its computer or in a connected app.";

/**
 * The deployment's boundaries, read as a list of things Bots may never do.
 *
 * It used to be one screen that was also the editor: the rule language explained in a paragraph of
 * attribute names, rules shown as raw CEL, and ready-made rules drawn as buttons. Nobody could tell
 * from it what the page was for. Now each rule is a row with a name, adding one is its own screen
 * (`boundaries_.new.tsx`) and a rule opens to what it has stopped (`boundaries_.$index.tsx`).
 */
export function LimitsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const stored = useQuery(actionPolicyQueryOptions());
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  /* What the server stored wins once a save lands: it normalises what it keeps. */
  const policy = savePolicy.data ?? stored.data ?? null;

  const addRule = (
    <Button
      render={(props) => <Link {...props} to="/admin/boundaries/new" />}
      size="sm"
      variant="default"
    >
      <IconPlus />
      {t("Add rule")}
    </Button>
  );

  if (!policy) {
    return (
      <SettingsPage description={t(DESCRIPTION)} title={t("Limits")}>
        {stored.isPending ? (
          <LoadingRows rows={3} />
        ) : isServiceUnavailable(stored.error) ? (
          <UnavailableState title={t("Boundaries are unavailable")}>
            {t(
              "This installation doesn't run the computer policy service, so rules can't be read or added here.",
            )}
          </UnavailableState>
        ) : stored.error ? (
          <LoadError
            message={stored.error.message}
            onRetry={() => void stored.refetch()}
            retrying={stored.isFetching}
          />
        ) : null}
      </SettingsPage>
    );
  }

  const trial = policy.mode === "dry-run";
  const allowsEverythingElse =
    policy.allow.length === 1 && policy.allow[0] === "true";

  return (
    <SettingsPage description={t(DESCRIPTION)} title={t("Limits")}>
      <PageSection action={addRule} title={t("Agents may never")}>
        {policy.deny.length === 0 ? (
          <PageEmpty icon={IconShieldX} title={t("No rules yet")}>
            {t("Agents can do anything their own permissions allow.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {policy.deny.map((rule, index) => {
              const label = ruleLabel(policy, rule);
              return (
                <StaggerItem index={index} key={rule}>
                  <Item
                    render={(props) => (
                      <Link
                        {...props}
                        params={{ index: String(index) }}
                        to="/admin/boundaries/$index"
                      />
                    )}
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconShieldX />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle>{t(label.name)}</ItemTitle>
                      {label.description ? (
                        <ItemDescription>
                          {t(label.description)}
                        </ItemDescription>
                      ) : (
                        // A rule nobody named is still told apart from the next by what it says.
                        <ItemDescription className="line-clamp-1 font-mono">
                          {rule}
                        </ItemDescription>
                      )}
                    </ItemContent>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </Item>
                  {index !== policy.deny.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      <PageSection title={t("How rules apply")}>
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{t("Trial mode")}</ItemTitle>
              <ItemDescription>
                {trial
                  ? t(
                      "On. A matching action goes ahead and is recorded in Audit, so you can see what a rule catches before it stops anything.",
                    )
                  : t(
                      "Off. A matching action is stopped, and the agent is told which rule stopped it.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Trial mode")}
                checked={trial}
                disabled={savePolicy.isPending}
                onCheckedChange={(checked) =>
                  savePolicy.mutate({
                    ...policy,
                    mode: checked ? "dry-run" : "enforce",
                  })
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item
            render={(props) => <Link {...props} to="/admin/audit" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconListSearch />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Stopped actions")}</ItemTitle>
              <ItemDescription>
                {t(
                  "In Audit, choose Blocked to see every action a rule stopped and which rule it was.",
                )}
              </ItemDescription>
            </ItemContent>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Item>
          <Separator />
          {/*
           * Read-only, and only interesting when it is not the default. Allow rules are checked after
           * the list above and an empty list refuses everything, so a deployment that narrowed them
           * in configuration needs to see that here rather than wonder why every action is refused.
           */}
          <Item size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle>{t("Everything else")}</ItemTitle>
              <ItemDescription
                className={allowsEverythingElse ? undefined : "font-mono"}
              >
                {allowsEverythingElse
                  ? t(
                      "Allowed. An agent can do anything no rule above stops, within its own permissions.",
                    )
                  : policy.allow.length === 0
                    ? t("Nothing else is allowed. Every action is refused.")
                    : t("Only what these allow: {{rules}}", {
                        rules: policy.allow.join(" · "),
                      })}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
        {savePolicy.error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {savePolicy.error.message}
          </p>
        ) : null}
      </PageSection>
    </SettingsPage>
  );
}
