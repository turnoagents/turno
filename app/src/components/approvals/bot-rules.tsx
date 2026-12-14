import { IconChecklist } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import {
  type ApprovalMode,
  approvalInboxOptions,
  approvalMode,
  approvalPreferencesMutationOptions,
  createApprovalRuleMutationOptions,
  modeWithinCap,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";
import { RuleForm, RuleRow } from "./rules";

/**
 * The person's approval rules for one Bot, and the team rules that reach it, locked, as one card of
 * rows ending in the row that adds one. Rules for every Bot are in Settings → Approvals. A rule's
 * `botId` is the Bot's id, or a pattern covering it.
 */
export function BotApprovalRules({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const inbox = useQuery(approvalInboxOptions());
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const error =
    inbox.error ?? changeRule.error ?? revoke.error ?? preferences.error;
  if (inbox.isPending && !error) return null;
  const mode = approvalMode(inbox.data, agentId);
  const cap = inbox.data?.team?.modeCap ?? "full";
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  // Rules naming this Bot, including a pattern that covers it; rules for every Bot are in Settings.
  const mine = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId !== "*" && ruleCoversBot(rule.botId, agentId),
  );
  const team = (inbox.data?.teamRules ?? []).filter(
    (rule) => rule.botId === "*" || rule.botId === agentId,
  );
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = team.length + mine.length;

  const modeOptions: { id: ApprovalMode; label: string }[] = [
    { id: "manual", label: t("Manual") },
    { id: "auto", label: t("Auto") },
    { id: "full", label: t("Full access") },
  ];
  const allowedModes = modeOptions.filter(
    (option) => modeWithinCap(option.id, cap) === option.id,
  );

  return (
    <>
      <PageSection
        compact
        description={t(
          "Automatic lets this agent act alone inside the folder it was given. Full access lets it act anywhere on this computer without asking; team rules still apply.",
        )}
        title={t("Access for this agent")}
      >
        <PageRows compact>
          <div className="flex flex-col gap-2 py-2">
            <SegmentedControl
              aria-label={t("Access for this agent")}
              onValueChange={(next) =>
                preferences.mutate({ botId: agentId, mode: next })
              }
              options={allowedModes}
              value={mode}
            />
            {mode === "full" ? (
              <p className="text-(--text-danger) text-xs">
                {t(
                  "This agent acts anywhere on this computer without asking. A team rule can still make it ask.",
                )}
              </p>
            ) : null}
          </div>
        </PageRows>
      </PageSection>
      <PageSection
        description={
          <>
            {t(
              'The strictest matching rule wins. An "ask" rule beats an "allow" rule.',
            )}{" "}
            {t("Rules for every agent are in")}{" "}
            <Link
              className="underline underline-offset-4"
              to="/settings/approvals"
            >
              {t("Settings → Approvals")}
            </Link>
            .
            {rulesOff
              ? ` ${t("An admin has turned off personal rules. Yours are kept but don't apply.")}`
              : ""}
          </>
        }
        title={t("Rules")}
      >
        {error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {error.message}
          </p>
        ) : null}
        {saved === 0 ? (
          <PageEmpty
            icon={IconChecklist}
            title={t("No rules for this agent")}
          />
        ) : null}
        {saved > 0 || canAdd ? (
          <PageRows>
            {team.map((rule, index) => (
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
            {mine.map((rule, index) => (
              <Fragment key={rule.id}>
                {team.length + index > 0 ? <Separator /> : null}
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
            {canAdd ? (
              <>
                {saved > 0 ? <Separator /> : null}
                <RuleForm
                  botField={false}
                  forBot={agentId}
                  label={t("Add a rule")}
                  save={addRule}
                />
              </>
            ) : null}
          </PageRows>
        ) : null}
      </PageSection>
    </>
  );
}
