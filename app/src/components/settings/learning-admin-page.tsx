import type {
  LearningAutoAssignState,
  LearningProposal,
  LearningRunSummary,
  LearningSettings,
  LearningTarget,
} from "@openbot/shared/learning";
import {
  IconChevronRight,
  IconHistory,
  IconSparkles,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PeopleProposalsSection,
  SharingRequestsSection,
  WhoApprovesSection,
} from "@/components/admin/controls/people-learning";
import { SkillSharingSection } from "@/components/admin/controls/skill-sharing-section";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { UnavailableState } from "@/components/layout/unavailable";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { isServiceUnavailable } from "@/lib/client";
import {
  deploymentCapabilitiesQueryOptions,
  offersIntelligence,
} from "@/lib/deployment/queries";
import { skillTitle } from "@/lib/learning/display";
import {
  reviewLearningProposalMutationOptions,
  startLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import {
  createLearningContainer,
  learnedSkillsQueryOptions,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOverviewQueryOptions,
  learningProposalQueryOptions,
  learningProposalsQueryOptions,
  learningRunsQueryOptions,
  learningSettingsQueryOptions,
  saveLearningSettings,
} from "@/lib/learning/queries";
import { queryClient as appQueryClient } from "@/query-client";

const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

/** What automatic assignment found, in words, or nothing when there is nothing to say. */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningSettings,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return i18n.t(
      'The assistant created the "{{id}}" learning space for this project automatically. You can change it here.',
      { id: automatic.containerId },
    );
  if (automatic.state === "absent")
    return i18n.t(
      'This project has no "{{id}}" learning space yet. Nothing is collected.',
      { id: automatic.containerId },
    );
  if (automatic.state === "not_entitled")
    return i18n.t(
      "This project's plan does not include automatic learning. No space was created.",
    );
  if (automatic.state === "learning_off")
    return i18n.t(
      "Automatic learning is turned off on the server. Nothing is collected until it is turned on there.",
    );
  return undefined;
}

function TargetFields({
  target,
  onChange,
  label,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const containerLabel = t("{{label}} learning space ID", { label });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-container`}>
        {containerLabel}
        <Input
          id={`${fieldId}-container`}
          aria-label={containerLabel}
          value={target?.containerId ?? ""}
          maxLength={64}
          placeholder="support-learning"
          onChange={(event) =>
            onChange(
              event.target.value
                ? { ...target, containerId: event.target.value }
                : null,
            )
          }
        />
      </label>
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-revision`}>
        {t("Exact version (optional)")}
        <Input
          id={`${fieldId}-revision`}
          aria-label={t("{{label}} revision", { label })}
          value={target?.revision ?? ""}
          disabled={!target}
          placeholder={t("Latest published")}
          maxLength={256}
          onChange={(event) => {
            if (target)
              onChange({
                containerId: target.containerId,
                ...(event.target.value ? { revision: event.target.value } : {}),
              });
          }}
        />
      </label>
    </div>
  );
}

/**
 * The missing container, and how it gets made: a button when this deployment holds a credential that
 * can create it, and always the exact steps for an operator, since the runtime key cannot.
 */
function ContainerSetup({
  automatic,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: createLearningContainer,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.automatic, next);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      {automatic.canCreate && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending
              ? t("Creating…")
              : t("Create the {{container}} learning space", {
                  container: automatic.containerId,
                })}
          </Button>
          <span className="text-muted-foreground">
            {t("Uses this installation's server credentials.")}
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <p role="alert" className="text-destructive">
          {create.error?.message ?? automatic.createError}
        </p>
      )}
      {automatic.instructions && (
        <p>
          <span className="font-medium">{t("To create it:")} </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

/**
 * Who approves is saved from its own dialog. A Participation draft copied the
 * whole object earlier, so sending those two keys back would overwrite a
 * newer choice; PUT /settings keeps the stored value when they are omitted.
 */
function withoutReviewKeys(settings: LearningSettings): LearningSettings {
  const { personalReview: _review, autoApprove: _auto, ...rest } = settings;
  return rest;
}

export function LearningPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const roster = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const [draft, setDraft] = useState<LearningSettings | null>(null);
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  const settings = draft ?? settingsQuery.data;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settingsQuery.data && !draft
      ? automaticMessage(automatic.data, settingsQuery.data)
      : undefined;
  const save = useMutation({
    mutationFn: saveLearningSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.settings, next);
      setDraft(null);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  function change(next: LearningSettings) {
    setDraft(next);
    setSaved(false);
    save.reset();
  }
  /*
   * A DEPLOYMENT WITHOUT INTELLIGENCE SAYS SO, instead of sending the person back to the overview
   * (#384, N8). Nothing is drawn until the answer arrives, so the page never flashes a form for a
   * feature that is not here.
   */
  if (
    capabilities.data !== undefined &&
    !offersIntelligence(capabilities.data)
  ) {
    return (
      <SettingsPage
        description={t(
          "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
        )}
        title={t("Automatic learning")}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not run automatic learning, so there are no settings, suggestions or skills to show here. Nothing is learned from conversations.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  if (isServiceUnavailable(settingsQuery.error)) {
    return (
      <SettingsPage
        description={t(
          "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
        )}
        title={t("Automatic learning")}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not have automatic learning turned on. Settings, suggestions and skills cannot be shown here. Nothing is learned from conversations.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  /*
   * The settings store answers even where Learning itself does not: its routes are gone (503). The
   * page then says Learning is not enabled, instead of offering a container to fill in and sections
   * that can only read as "no container".
   */
  if (isServiceUnavailable(overview.error)) {
    return (
      <SettingsPage
        description={t(
          "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
        )}
        title={t("Automatic learning")}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not have automatic learning turned on. Suggestions, analyses and published skills cannot be shown here. Nothing is learned from conversations.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  /*
   * The server knows the settings, but could not reach Learning to find this project's space. The
   * whole page is then about a feature that cannot work: a form would offer a space to fill in and
   * a save that collects nothing, and the note explaining it would sit in the middle of that form.
   */
  if (automatic.data?.state === "unavailable") {
    return (
      <SettingsPage
        description={t(
          "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
        )}
        title={t("Automatic learning")}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not have automatic learning turned on. Settings, suggestions and skills cannot be shown here. Nothing is learned from conversations.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  const botIds = [
    ...new Set([
      ...roster.map((agent) => agent.id),
      ...Object.keys(settings?.agents ?? {}),
    ]),
  ];
  const nameFor = (id: string) =>
    roster.find((agent) => agent.id === id)?.name ?? id;
  const snapshot = overview.data;

  return (
    <SettingsPage
      title={t("Automatic learning")}
      description={t(
        "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
      )}
    >
      <PageSection
        action={
          <InfoTip
            label={t("Participation")}
            text={t(
              "Automatic learning reads finished conversations and suggests new or improved skills. By default, each suggestion waits for approval.",
            )}
          />
        }
        title={t("Participation")}
        description={t(
          "Changes apply to new conversations. Conversations already started keep the space they began in. The space must already exist in this project. Until you save, the assistant uses the project's default space.",
        )}
      >
        {settingsQuery.isPending && (
          <p role="status">{t("Loading automatic learning settings…")}</p>
        )}
        {settingsQuery.error && (
          <p role="alert" className="text-destructive">
            {settingsQuery.error.message}
          </p>
        )}
        {settings && (
          <form
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate(withoutReviewKeys(settings));
            }}
          >
            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(event) =>
                    change({ ...settings, enabled: event.target.checked })
                  }
                />
                {t("Turn on automatic learning and skill delivery")}
              </label>
              <InfoTip
                label={t("Turn off automatic learning")}
                text={t(
                  "Turning it off stops new suggestions. What was already approved keeps working, and the sharing choices are kept.",
                )}
              />
            </div>
            <TargetFields
              label={t("Default")}
              target={settings.defaultTarget}
              onChange={(defaultTarget) =>
                change({ ...settings, defaultTarget })
              }
            />
            {automaticNote && (
              <p role="status" className="text-sm">
                {automaticNote}
              </p>
            )}
            {!draft && automatic.data?.state === "absent" && (
              <ContainerSetup automatic={automatic.data} />
            )}
            <p className="text-muted-foreground text-sm">
              {t(
                "With no default, agents without their own container are left out. IDs are 1 to 64 lowercase letters, numbers and single hyphens. Leave revision empty to use the latest published skills.",
              )}
            </p>
            <fieldset className="grid gap-4">
              <legend className="mb-3 font-medium">
                {t("Participation by agent")}
              </legend>
              {(agents.error || hiddenAgents.error) && (
                <p role="alert" className="text-destructive">
                  {t(
                    "Couldn't load the agent list. Saved settings for each agent are below.",
                  )}
                </p>
              )}
              {botIds.map((id) => {
                const override = settings.agents[id];
                const mode = !Object.hasOwn(settings.agents, id)
                  ? "inherit"
                  : override === null
                    ? "exclude"
                    : "container";
                return (
                  <div key={id} className="grid gap-3 rounded-lg border p-4">
                    <label className="grid gap-2 text-sm font-medium">
                      {nameFor(id)}
                      <select
                        className={selectClass}
                        aria-label={t("{{name}} participation", {
                          name: nameFor(id),
                        })}
                        value={mode}
                        onChange={(event) => {
                          const mappings = { ...settings.agents };
                          if (event.target.value === "inherit")
                            delete mappings[id];
                          else
                            mappings[id] =
                              event.target.value === "exclude"
                                ? null
                                : {
                                    containerId:
                                      settings.defaultTarget?.containerId ?? "",
                                  };
                          change({ ...settings, agents: mappings });
                        }}
                      >
                        <option value="inherit">
                          {t("Use the installation default")}
                        </option>
                        <option value="exclude">
                          {t("Leave out of automatic learning")}
                        </option>
                        <option value="container">
                          {t("Use a specific space")}
                        </option>
                      </select>
                    </label>
                    {mode === "container" && (
                      <TargetFields
                        label={nameFor(id)}
                        target={override ?? null}
                        onChange={(target) =>
                          change({
                            ...settings,
                            agents: {
                              ...settings.agents,
                              [id]: target ?? { containerId: "" },
                            },
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
            </fieldset>
            <div className="flex items-center justify-end gap-3">
              {saved && (
                <p role="status" className="text-sm">
                  {t("Settings saved.")}
                </p>
              )}
              <Button type="submit" disabled={save.isPending}>
                {save.isPending
                  ? t("Saving…")
                  : t("Save automatic learning settings")}
              </Button>
            </div>
            {save.error && (
              <p role="alert" className="text-destructive">
                {save.error.message}
              </p>
            )}
          </form>
        )}
      </PageSection>
      <PageSection
        action={
          <InfoTip
            label={t("Review and publish")}
            text={t(
              "The assistant proposes skills from finished conversations. A skill is only used after someone approves and publishes it.",
            )}
          />
        }
        title={t("Review and publish")}
        description={t(
          "The assistant studies finished conversations and proposes skills. Review and publish them below. Agents only use published skills.",
        )}
      >
        <div className="grid gap-4">
          <label className="grid gap-2 text-sm">
            {t("Show the space for")}
            <select
              className={selectClass}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">{t("Installation default")}</option>
              {botIds.map((id) => (
                <option key={id} value={id}>
                  {nameFor(id)}
                </option>
              ))}
            </select>
          </label>
          {overview.isPending && (
            <p role="status">{t("Checking the server…")}</p>
          )}
          {overview.error && (
            <p role="alert" className="text-destructive">
              {overview.error.message}
            </p>
          )}
          {snapshot && (
            <>
              <p className="text-sm">
                {snapshot.configuration === "configured"
                  ? `${snapshot.container?.name} (${snapshot.container?.id})`
                  : snapshot.configuration === "invalid"
                    ? t(
                        "The selected container or its instrumentation isn't available.",
                      )
                    : snapshot.configuration === "selection_required"
                      ? t("Choose an agent, or set a default space.")
                      : t("No learning space is assigned.")}
              </p>
              {snapshot.modelProblem && (
                <p role="alert" className="text-destructive text-sm">
                  {snapshot.modelProblem}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
                {(
                  [
                    [t("Conversations ready"), snapshot.pendingThreadCount],
                    [
                      t("Suggestions to review"),
                      snapshot.pendingCandidateCount,
                    ],
                    [t("Published skills"), snapshot.publishedSkillCount],
                    [t("Notes"), snapshot.insightCount],
                  ] as const
                ).map(([label, count]) =>
                  // An older Intelligence with no dashboard does not count these for a project key.
                  count === null ? null : (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-semibold text-xl">{count}</dd>
                    </div>
                  ),
                )}
              </dl>
              <p className="text-sm">
                {snapshot.hasActiveRun
                  ? t("An analysis is running.")
                  : snapshot.latestRunStatus
                    ? t("Latest analysis: {{status}}.", {
                        status: snapshot.latestRunStatus,
                      })
                    : t("No analysis has run yet.")}
              </p>
              {/* Links into Intelligence's dashboard, where there is one to link to. */}
              {(snapshot.links.learning || snapshot.links.candidates) && (
                <div className="flex flex-wrap gap-4 text-sm underline">
                  {snapshot.links.learning && (
                    <a
                      href={snapshot.links.learning}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t("Manage automatic learning in the server dashboard")}
                    </a>
                  )}
                  {snapshot.links.candidates && (
                    <a
                      href={snapshot.links.candidates}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t("Review skill suggestions")}
                    </a>
                  )}
                </div>
              )}
            </>
          )}
          {selected && (
            <div className="grid gap-2 rounded-lg border p-4 text-sm">
              <h3 className="font-medium">{t("Skill delivery")}</h3>
              {delivery.isPending ? (
                <p>{t("Checking delivery…")}</p>
              ) : delivery.error ? (
                <p role="alert">{delivery.error.message}</p>
              ) : (
                delivery.data && (
                  <>
                    <p>
                      {!delivery.data.configured
                        ? t("Delivery is off for this agent.")
                        : !delivery.data.initialized
                          ? t(
                              "Waiting for the first verified version of the skills.",
                            )
                          : delivery.data.stale
                            ? t(
                                "Using the last verified version. An update is pending.",
                              )
                            : t("A verified version is available.")}
                    </p>
                    {delivery.data.revision && (
                      <p>
                        {t("Loaded version: {{revision}}", {
                          revision: delivery.data.revision,
                        })}
                      </p>
                    )}
                    {delivery.data.lastCheckedAt && (
                      <p>
                        {t("Last checked: {{when}}", {
                          when: new Date(
                            delivery.data.lastCheckedAt,
                          ).toLocaleString(),
                        })}
                      </p>
                    )}
                    {delivery.data.error && (
                      <p role="alert">{delivery.data.error.message}</p>
                    )}
                  </>
                )
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={overview.isFetching || delivery.isFetching}
            onClick={() => {
              void overview.refetch();
              if (selected) void delivery.refetch();
              // The sections below read the same container, and a run only moves on when read again.
              for (const key of [
                learningKeys.proposals(selected || undefined),
                learningKeys.runs(selected || undefined),
                learningKeys.skills(selected || undefined),
              ])
                void queryClient.invalidateQueries({ queryKey: key });
            }}
          >
            {t("Refresh status")}
          </Button>
          <p className="text-muted-foreground text-sm">
            {t(
              "The assistant keeps the project credentials on the server. Turning automatic learning off here keeps the settings and the conversation assignments. Schedules stay on the server.",
            )}
          </p>
        </div>
      </PageSection>
      <ProposedSkills agentId={selected || undefined} />
      <AnalysisRuns agentId={selected || undefined} />
      <PublishedSkills agentId={selected || undefined} />
      <WhoApprovesSection />
      <PeopleProposalsSection />
      <SharingRequestsSection />
      <SkillSharingSection />
      <PageSection title={t("What is kept, and who sees it")}>
        <div className="mt-3 space-y-2 text-sm">
          <p>
            {t(
              "What is kept is what was learned: the proposed and approved skills, the sharing choices, and the record of who approved what.",
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              "People see what was learned from their own conversations. An administrator sees the proposals when approval is theirs. Sharing a skill lets other agents use the skill itself; the list of conversations is not shared.",
            )}
          </p>
        </div>
      </PageSection>
    </SettingsPage>
  );
}

const STATUS: Record<LearningProposal["status"], string> = {
  pending_review: "To review",
  approved: "Published",
  rejected: "Rejected",
};

/**
 * The skills Intelligence proposed for the container shown above, to approve (which publishes it to
 * that container's Bots) or reject, and Learn now. Here because a bundled Intelligence has no
 * dashboard of its own to do it in.
 */
function ProposedSkills({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const proposals = useQuery(learningProposalsQueryOptions(agentId));
  const learnNow = useMutation(startLearningRunMutationOptions(appQueryClient));
  const review = useMutation(
    reviewLearningProposalMutationOptions(appQueryClient),
  );
  const [open, setOpen] = useState<string | null>(null);
  const containerId = proposals.data?.containerId ?? null;
  return (
    <PageSection
      title={t("Proposed skills")}
      description={t(
        "Approve a skill to publish it to the agents that use this space. Each decision is recorded in the history.",
      )}
      action={
        <div className="flex flex-col items-end gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!containerId || learnNow.isPending}
            onClick={() => learnNow.mutate(agentId)}
          >
            {learnNow.isPending ? t("Starting…") : t("Learn now")}
          </Button>
          {!containerId && !proposals.isPending ? (
            <span className="text-muted-foreground text-xs">
              {proposals.error
                ? t("Learn now is available once the suggestions load.")
                : t("Learn now needs a space. Choose one under Participation.")}
            </span>
          ) : null}
        </div>
      }
    >
      {learnNow.isSuccess && (
        <p role="status" className="mt-4 text-sm">
          {t("Learning started. New skills appear here when it finishes.")}
        </p>
      )}
      {learnNow.error && (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {learnNow.error.message}
        </p>
      )}
      {proposals.isPending ? null : proposals.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {proposals.error.message}
        </p>
      ) : !containerId ? (
        <PageEmpty icon={IconSparkles} title={t("No space")}>
          {t(
            "Choose a space under Participation to see the skills the assistant suggests for it.",
          )}
        </PageEmpty>
      ) : proposals.data.proposals.length === 0 ? (
        <PageEmpty icon={IconSparkles} title={t("No proposed skills yet")}>
          {t(
            "The assistant suggests skills after learning from finished conversations. Learn now starts it.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {proposals.data.proposals.map((proposal, index) => (
            <Fragment key={proposal.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(proposal.id)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(proposal.title, proposal.description)}
                  </ItemTitle>
                  <ItemDescription>{proposal.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">
                    {t(STATUS[proposal.status])}
                  </span>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {open && (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={learningProposalQueryOptions(open, agentId)}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) =>
            review.mutate({
              proposalId: open,
              decision,
              ...(agentId ? { agentId } : {}),
            })
          }
        />
      )}
    </PageSection>
  );
}

const RUN_STATUS: Record<LearningRunSummary["status"], string> = {
  queued: "Queued",
  freezing: "Starting",
  batching: "Analyzing",
  reducing: "Analyzing",
  finalizing: "Finishing",
  succeeded: "Finished",
  failed: "Failed",
};

const FAILURES: Record<string, string> = {
  LEARNING_MODEL_NOT_CONFIGURED:
    "The server has no AI model set up for automatic learning yet.",
  LEARNING_NOT_ENABLED: "Automatic learning is not turned on on the server.",
  LEARNING_CONTAINER_NOT_FOUND: "The server no longer has this space.",
};

/** What an admin reads for a failed run. The code itself stays in the row's title. */
function failureSentence(code: string | null): string {
  return (
    (code && FAILURES[code] ? i18n.t(FAILURES[code]) : null) ||
    i18n.t("The run failed.")
  );
}

const RUN_POLL_MS = 10_000;

/** Re-read the runs every few seconds while one is still going, so Queued does not outlive the run. */
export function runPollInterval(
  runs: Pick<LearningRunSummary, "status">[] | undefined,
): number | false {
  return runs?.some(
    (run) => run.status !== "succeeded" && run.status !== "failed",
  )
    ? RUN_POLL_MS
    : false;
}

/** One line saying how many skills and insights a run produced, for the counts it has. */
function runCounts(run: LearningRunSummary): string | null {
  const counts = [
    run.proposals !== null
      ? i18n.t(
          run.proposals === 1 ? "{{count}} proposal" : "{{count}} proposals",
          { count: run.proposals },
        )
      : null,
    run.insights !== null
      ? i18n.t(
          run.insights === 1 ? "{{count}} insight" : "{{count}} insights",
          { count: run.insights },
        )
      : null,
  ].filter((count) => count !== null);
  return counts.length > 0 ? counts.join(", ") : null;
}

/** The times a run started and finished, as the reader's local time. */
function runTimes(run: LearningRunSummary): string | null {
  const times = [
    run.startedAt
      ? i18n.t("Started {{when}}", {
          when: new Date(run.startedAt).toLocaleString(),
        })
      : null,
    run.completedAt
      ? i18n.t("Finished {{when}}", {
          when: new Date(run.completedAt).toLocaleString(),
        })
      : null,
  ].filter((time) => time !== null);
  return times.length > 0 ? times.join(". ") : null;
}

/** The analysis runs of the container shown above, newest first, so no dashboard is needed to see one fail. */
function AnalysisRuns({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const runs = useQuery({
    ...learningRunsQueryOptions(agentId),
    refetchInterval: (query) => runPollInterval(query.state.data?.runs),
  });
  return (
    <PageSection
      title={t("Analysis runs")}
      description={t(
        "Each run looks at finished conversations and proposes skills.",
      )}
    >
      {runs.isPending ? null : runs.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {runs.error.message}
        </p>
      ) : !runs.data.containerId ? (
        <PageEmpty icon={IconHistory} title={t("No container")}>
          {t(
            "Choose a container under Participation to see its analysis runs.",
          )}
        </PageEmpty>
      ) : runs.data.runs.length === 0 ? (
        <PageEmpty icon={IconHistory} title={t("No analysis runs yet")}>
          {t(
            "An analysis appears here after the assistant studies conversations.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {runs.data.runs.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconHistory />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t(RUN_STATUS[run.status])} ·{" "}
                    {run.trigger === "manual" ? t("Manual") : t("Automatic")}
                  </ItemTitle>
                  {[runTimes(run), runCounts(run)]
                    .filter((line) => line !== null)
                    .map((line) => (
                      <ItemDescription key={line}>{line}</ItemDescription>
                    ))}
                  {run.status === "failed" ? (
                    <ItemDescription title={run.failureCode ?? undefined}>
                      {failureSentence(run.failureCode)}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** The skills published in the container shown above, each opening to its files. */
function PublishedSkills({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const skills = useQuery(learnedSkillsQueryOptions(agentId));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <PageSection
      title={t("Published skills")}
      description={t(
        "Agents in this space use these skills. Open one to read it.",
      )}
    >
      {skills.isPending ? null : isServiceUnavailable(skills.error) ? (
        <UnavailableState title={t("Published skills are not available")}>
          {t(
            "This installation does not have automatic learning turned on, so published skills cannot be shown here.",
          )}
        </UnavailableState>
      ) : skills.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {skills.error.message}
        </p>
      ) : !skills.data.containerId ? (
        <PageEmpty icon={IconSparkles} title={t("No space")}>
          {t("Choose a space under Participation to see its published skills.")}
        </PageEmpty>
      ) : skills.data.skills.length === 0 ? (
        <PageEmpty icon={IconSparkles} title={t("No published skills yet")}>
          {t("Skills you approve above appear here.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {skills.data.skills.map((skill, index) => (
            <Fragment key={skill.name}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(skill.name)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(skill.name, skill.description)}
                  </ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <LearnedSkillDialog
        name={open}
        title={(() => {
          // The title its row showed.
          const shown = skills.data?.skills.find(
            (skill) => skill.name === open,
          );
          return shown ? skillTitle(shown.name, shown.description) : undefined;
        })()}
        onClose={() => setOpen(null)}
        source={{ kind: "admin", agentId }}
      />
    </PageSection>
  );
}
