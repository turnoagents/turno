import {
  IconChecklist,
  IconLock,
  IconShieldCheck,
  IconTerminal2,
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
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalFloor,
  type ApprovalMode,
  approvalFloorsQueryOptions,
  approvalInboxOptions,
  approvalMode,
  approvalPreferencesMutationOptions,
  createApprovalRuleMutationOptions,
  type HostCommandPreference,
  hostCommandPreference,
  modeWithinCap,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { ApprovalHelp, SlimRowTitle } from "./approval-help";
import { DelegatedRoutineApprovalRow } from "./delegated-routine-approval-row";
import { LabelSelect, RuleForm, RuleRow } from "./rules";
import { SkillRevisionApprovalRow } from "./skill-revision-row";

/**
 * The person's own approval settings: whether their Bots ask before changing things, and the rules
 * that apply to every one of their Bots. Team rules are listed so the person can see them, locked;
 * administrators change them in Admin → Approvals. Rules for a single Bot are on that Bot's page.
 *
 * THE TEXT LIVES IN THE "?" (#595, CEO 30/11). The screen showed a paragraph under every title, and
 * the person read none of them after the first visit. Every sentence is still here, one press away,
 * and no rule changed: this is the same set of switches, selectors and saved rules in a quieter
 * layout.
 */
export function ApprovalSettings() {
  const { t } = useTranslation();
  const inbox = useQuery(approvalInboxOptions());
  const floors = useQuery(approvalFloorsQueryOptions());
  const me = useQuery(currentUserQueryOptions()).data;
  // The personal edition has no Admin to point at, and no team for team settings to govern.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const error =
    inbox.error ?? preferences.error ?? changeRule.error ?? revoke.error;
  if (inbox.isPending && !error) return <LoadingRows rows={4} />;
  const mode = approvalMode(inbox.data);
  const cap = inbox.data?.team?.modeCap;
  const modeOptions: { id: ApprovalMode; label: string }[] = [
    { id: "manual", label: t("Manual") },
    { id: "auto", label: t("Auto") },
    { id: "full", label: t("Full access") },
  ];
  const allowedModes = modeOptions.filter(
    (option) => modeWithinCap(option.id, cap) === option.id,
  );
  const commands = hostCommandPreference(inbox.data);
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  const everyBot = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId === "*",
  );
  /*
   * Rules that name no Bot this person can open — a Bot since deleted, or a name typed where an id
   * belonged. They are still enforced, so they are listed here where they can be removed.
   */
  const reachable = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const otherBots = (inbox.data?.rules ?? []).filter(
    (rule) =>
      rule.botId !== "*" &&
      (agents.data === undefined ||
        !reachable.some((agent) => ruleCoversBot(rule.botId, agent.id))),
  );
  const teamRules = inbox.data?.teamRules ?? [];
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = teamRules.length + everyBot.length;
  /*
   * The copy for the delete floor. The server still owns the list and the other floors; the CEO's
   * #625 r2 sentence was rewritten for the three modes of #645.
   */
  const floorTitle = (floor: ApprovalFloor) =>
    floor.id === "delete_for_good"
      ? t("Delete for good")
      : t(floor.title, { defaultValue: floor.title });
  const floorDescription = (floor: ApprovalFloor) =>
    floor.id === "delete_for_good"
      ? t(
          "In Manual, asks before deleting without the Trash. In Auto, with the computer's protection on, and in Full access, deleting inside the granted folder does not ask.",
        )
      : t(floor.description, { defaultValue: floor.description });

  return (
    <>
      {inbox.error ? (
        <LoadError
          message={inbox.error.message}
          onRetry={() => void inbox.refetch()}
          retrying={inbox.isFetching}
        />
      ) : error ? (
        <p className="text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      <PageSection
        compact
        help={
          <ApprovalHelp title={t("Before an agent acts")}>
            {t(
              "Auto lets the agent work on its own and stops only for what is risky. Manual asks the first time for each kind of action in a conversation. Some things always ask, whatever the mode.",
            )}
          </ApprovalHelp>
        }
        title={t("Before an agent acts")}
      >
        <PageRows compact>
          <Item size="sm">
            <ItemMedia variant="default">
              <IconShieldCheck className="size-5" />
            </ItemMedia>
            <ItemContent>
              <SlimRowTitle>{t("Approval mode")}</SlimRowTitle>
              <ItemDescription className="line-clamp-none text-muted-foreground text-xs">
                {t(
                  "Auto: the agent works on its own inside the granted folder and only stops for what is risky. Manual: asks the first time for each kind of action and remembers until the end of the conversation. Full access: the agent acts anywhere on this computer without asking, except team rules.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="max-sm:ml-0 max-sm:w-full max-sm:basis-full max-sm:justify-start max-sm:pl-8">
              <SegmentedControl
                aria-label={t("Approval mode")}
                onValueChange={(next) => preferences.mutate({ mode: next })}
                options={allowedModes}
                value={mode}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="default">
              <IconTerminal2 className="size-5" />
            </ItemMedia>
            <ItemContent>
              <SlimRowTitle>{t("Commands on your computer")}</SlimRowTitle>
              <ItemDescription className="line-clamp-none text-muted-foreground text-xs">
                {t('Or choose "Never run" to block all of them.')}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="max-sm:ml-0 max-sm:w-full max-sm:basis-full max-sm:justify-start max-sm:pl-8">
              <LabelSelect<HostCommandPreference>
                disabled={preferences.isPending}
                label={t("Commands on your computer")}
                labels={{
                  follow: t("Follow the mode"),
                  never: t("Never run"),
                }}
                onChange={(choice) =>
                  preferences.mutate({ hostCommands: choice })
                }
                value={commands}
              />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
      <PageSection compact title={t("What asks before it happens")}>
        {floors.isPending ? (
          <LoadingRows className="mt-3" rows={3} />
        ) : floors.error ? (
          <LoadError
            className="mt-3"
            message={floors.error.message}
            onRetry={() => void floors.refetch()}
            retrying={floors.isFetching}
          />
        ) : (
          <>
            <PageRows compact>
              {(floors.data ?? []).map((floor, index) => (
                <Fragment key={floor.id}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemMedia variant="default">
                      <IconLock className="size-5" />
                    </ItemMedia>
                    <ItemContent>
                      <SlimRowTitle>{floorTitle(floor)}</SlimRowTitle>
                      <ItemDescription className="line-clamp-none text-muted-foreground text-xs">
                        {floorDescription(floor)}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {floor.behaviour === "deny" ? (
                        <span className="rounded-md bg-(--tint-danger) px-2 py-0.5 font-medium text-(--text-danger) text-xs">
                          {t("Blocked")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          {t("Asks")}
                        </span>
                      )}
                    </ItemActions>
                  </Item>
                </Fragment>
              ))}
            </PageRows>
            <p className="mt-3 text-muted-foreground text-xs">
              {t(
                "Team rules and kinds closed by an admin appear here, locked.",
              )}
            </p>
          </>
        )}
      </PageSection>
      <PageSection compact title={t("Skills and routines")}>
        <PageRows compact>
          <SkillRevisionApprovalRow slim />
          <Separator />
          <DelegatedRoutineApprovalRow slim />
        </PageRows>
      </PageSection>
      <PageSection
        action={
          canAdd ? (
            <div className="hidden sm:block">
              <RuleForm
                botField={false}
                label={t("Add a rule")}
                save={addRule}
                trigger="button"
              />
            </div>
          ) : undefined
        }
        compact
        help={
          <ApprovalHelp title={t("Rules for every agent")}>
            {t(
              'The strictest matching rule wins. An "ask" rule beats an "allow" rule.',
            )}
            {personal ? " " : ` ${t("Team rules are locked.")} `}
            {t("Rules for one agent are on")}{" "}
            <Link className="underline underline-offset-4" to="/bots">
              {t("that agent's page")}
            </Link>
            .
            {rulesOff
              ? ` ${t("An admin has turned off personal rules. Yours are kept but don't apply.")}`
              : ""}
            {me?.role === "admin" && !personal ? (
              <>
                {" "}
                {t("Team settings and shared account requests are in")}{" "}
                <Link
                  className="underline underline-offset-4"
                  to="/admin/approvals"
                >
                  {t("Admin → Approvals")}
                </Link>
                .
              </>
            ) : null}
          </ApprovalHelp>
        }
        title={t("Rules for every agent")}
      >
        {saved === 0 ? (
          <PageEmpty icon={IconChecklist} title={t("No rules yet")} />
        ) : null}
        {saved > 0 ? (
          <PageRows compact>
            {teamRules.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled
                  locked
                  onChange={() => {}}
                  onRevoke={() => {}}
                  rule={rule}
                  team
                />
              </Fragment>
            ))}
            {everyBot.map((rule, index) => (
              <Fragment key={rule.id}>
                {teamRules.length + index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
          </PageRows>
        ) : null}
        {/*
         * On a phone the design puts "Add a rule" under the card, not in the title's line: the
         * title and the button do not share 390 px. A second form is drawn for that spot; both
         * open the same dialog, and only one is on screen.
         */}
        {canAdd ? (
          <div className="mt-3 sm:hidden">
            <RuleForm
              botField={false}
              label={t("Add a rule")}
              save={addRule}
              trigger="button"
            />
          </div>
        ) : null}
      </PageSection>
      {agents.data !== undefined && otherBots.length > 0 ? (
        <PageSection
          compact
          help={
            <ApprovalHelp title={t("Rules for other agents")}>
              {t(
                "These don't match an agent you can open. They still apply to any agent they match. Remove the ones you don't want.",
              )}
            </ApprovalHelp>
          }
          title={t("Rules for other agents")}
        >
          <PageRows compact>
            {otherBots.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
