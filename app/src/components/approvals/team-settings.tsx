import {
  IconChecklist,
  IconChevronRight,
  IconCreditCard,
  IconEyeCheck,
  IconKey,
  IconLock,
  IconNotes,
  IconSend,
  IconShare,
  IconSparkles,
  IconSpeakerphone,
  IconTerminal2,
  IconTrash,
  IconUserCog,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
import {
  type ActionKind,
  type ActionKindPolicy,
  type ApprovalMode,
  approvalInboxOptions,
  createTeamApprovalRuleMutationOptions,
  revokeTeamApprovalRuleMutationOptions,
  teamApprovalSettingsMutationOptions,
  updateTeamApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { reviewerGuidanceQueryOptions } from "@/lib/reviewer-guidance/queries";
import { queryClient } from "@/query-client";
import { HOST_LABELS, LabelSelect, RuleForm, RuleRow } from "./rules";
import { SharedUseRequests } from "./shared-use-requests";

/** The kinds of action Bots ask about by name, in the order members meet them. */
const ACTION_KIND_ROWS: {
  kind: ActionKind;
  title: string;
  icon: typeof IconSend;
}[] = [
  { kind: "sending", title: "Sending to other people", icon: IconSend },
  { kind: "deleting", title: "Deleting", icon: IconTrash },
  { kind: "sharing", title: "Sharing", icon: IconShare },
  {
    kind: "publishing",
    title: "Posting and publishing",
    icon: IconSpeakerphone,
  },
  { kind: "payments", title: "Paying and buying", icon: IconCreditCard },
  {
    kind: "security_settings",
    title: "Security and access settings",
    icon: IconLock,
  },
  {
    kind: "credentials",
    title: "Passwords and sign-in details",
    icon: IconKey,
  },
];

/** What members can do about one kind of action. Open unless the admin closes it. */
const ACTION_KIND_LABELS: Record<ActionKindPolicy, string> = {
  open: "Members choose",
  ask: "Ask every time",
  hand_off: "Members do it themselves",
};

/**
 * What every member's Bots must do, set by an administrator: the team-wide controls, the rules that
 * apply to everyone, and requests to use a shared account. Members read the team rules, locked, in
 * Settings → Approvals.
 */
export function TeamApprovalSettings() {
  const { t } = useTranslation();
  const inbox = useQuery(approvalInboxOptions());
  const guidance = useQuery(reviewerGuidanceQueryOptions());
  const team = useMutation(teamApprovalSettingsMutationOptions(queryClient));
  const addTeamRule = useMutation(
    createTeamApprovalRuleMutationOptions(queryClient),
  );
  const changeTeamRule = useMutation(
    updateTeamApprovalRuleMutationOptions(queryClient),
  );
  const revokeTeam = useMutation(
    revokeTeamApprovalRuleMutationOptions(queryClient),
  );
  const error =
    inbox.error ?? team.error ?? changeTeamRule.error ?? revokeTeam.error;
  if (inbox.isPending && !error) return <LoadingRows rows={4} />;
  const settings = inbox.data?.team;
  const teamRules = inbox.data?.teamRules ?? [];
  const hostLabels = Object.fromEntries(
    Object.entries(HOST_LABELS).map(([key, label]) => [key, t(label)]),
  ) as typeof HOST_LABELS;
  const actionKindLabels = Object.fromEntries(
    Object.entries(ACTION_KIND_LABELS).map(([key, label]) => [key, t(label)]),
  ) as Record<ActionKindPolicy, string>;

  return (
    <>
      {inbox.error ? (
        <LoadError
          className="mt-6"
          message={inbox.error.message}
          onRetry={() => void inbox.refetch()}
          retrying={inbox.isFetching}
        />
      ) : error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      {settings ? (
        <PageSection title={t("Team settings")}>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconLock />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Most permissive mode")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "The highest access a member may choose for any agent. A team rule still applies.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect<ApprovalMode>
                  disabled={team.isPending}
                  label={t("Most permissive mode")}
                  labels={{
                    manual: t("Manual"),
                    auto: t("Auto"),
                    full: t("Full access"),
                  }}
                  onChange={(modeCap) => team.mutate({ modeCap })}
                  value={settings.modeCap ?? "full"}
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconEyeCheck />
              </ItemMedia>
              <ItemContent>
                <ItemTitle id="enforce-auto-review-title">
                  {t("Require auto-review for everyone")}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="enforce-auto-review-title"
                  checked={settings.enforceAutoReview}
                  disabled={team.isPending}
                  onCheckedChange={(enforceAutoReview) =>
                    team.mutate({ enforceAutoReview })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item render={<Link to="/admin/approvals/guidance" />} size="sm">
              <ItemMedia variant="icon">
                <IconNotes />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Guidance for auto-review")}</ItemTitle>
                <ItemDescription>
                  {guidance.isPending
                    ? null
                    : guidance.error
                      ? t("Couldn't load the guidance.")
                      : (guidance.data ??
                        t(
                          "None. Tell the reviewer what your organization needs a person for.",
                        ))}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconUserCog />
              </ItemMedia>
              <ItemContent>
                <ItemTitle id="custom-rules-title">
                  {t("Let members set personal rules")}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="custom-rules-title"
                  checked={settings.customRulesEnabled}
                  disabled={team.isPending}
                  onCheckedChange={(customRulesEnabled) =>
                    team.mutate({ customRulesEnabled })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconTerminal2 />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t("Commands on members' computers, at most")}
                </ItemTitle>
                <ItemDescription>
                  {t("A member's own stricter setting still applies.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect
                  disabled={team.isPending}
                  label={t("Commands on members' computers, at most")}
                  labels={hostLabels}
                  onChange={(hostCommandsCap) =>
                    team.mutate({ hostCommandsCap })
                  }
                  value={settings.hostCommandsCap}
                />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
      {settings ? (
        <PageSection
          description={t(
            "Agents ask before these. With Members choose, a member can allow one once, for a conversation, or always. Ask every time leaves only Allow once and Deny.",
          )}
          title={t("Actions that ask first")}
        >
          <PageRows>
            {ACTION_KIND_ROWS.map(({ kind, title, icon: Icon }, index) => (
              <Fragment key={kind}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <Icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{t(title)}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={team.isPending}
                      label={t(title)}
                      labels={actionKindLabels}
                      onChange={(policy) =>
                        team.mutate({ actionKinds: { [kind]: policy } })
                      }
                      value={settings.actionKinds?.[kind] ?? "open"}
                    />
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        description={t(
          "These apply to every member's agents. Members can't change them.",
        )}
        title={t("Team rules")}
      >
        {teamRules.length === 0 ? (
          <PageEmpty icon={IconChecklist} title={t("No team rules")} />
        ) : null}
        <PageRows>
          {teamRules.map((rule) => (
            <Fragment key={rule.id}>
              <RuleRow
                disabled={revokeTeam.isPending || changeTeamRule.isPending}
                onChange={(behaviour) =>
                  changeTeamRule.mutate({ id: rule.id, behaviour })
                }
                onRevoke={() => revokeTeam.mutate(rule.id)}
                rule={rule}
                team
              />
              <Separator />
            </Fragment>
          ))}
          <Item render={<Link to="/admin/approvals/describe" />} size="sm">
            <ItemMedia variant="icon">
              <IconSparkles />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Describe it in words")}</ItemTitle>
              <ItemDescription>
                {t(
                  "Say what agents should do, and your model writes the rules.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
          <Separator />
          <RuleForm label={t("Add a team rule")} save={addTeamRule} />
        </PageRows>
      </PageSection>
      <SharedUseRequests />
    </>
  );
}
