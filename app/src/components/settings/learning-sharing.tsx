import type {
  LearningSharingMode,
  PersonalLearningSharing,
} from "@openbot/shared/learning";
import {
  IconCheck,
  IconChevronRight,
  IconListCheck,
  IconLock,
  IconSparkles,
  IconUsersGroup,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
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
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { skillTitle } from "@/lib/learning/display";
import {
  requestSkillSharingMutationOptions,
  setLearnedSkillOpenMutationOptions,
  setLearningSharingModeMutationOptions,
} from "@/lib/learning/mutations";
import { personalLearningQueryOptions } from "@/lib/learning/queries";
import { queryClient } from "@/query-client";

/** The three choices, each with the one plain line that says who sees what. */
export const SHARING_CHOICES: {
  mode: LearningSharingMode;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}[] = [
  {
    mode: "closed",
    icon: IconLock,
    title: "Only my agents",
    description: "Only your agents use your skills.",
  },
  {
    mode: "open",
    icon: IconUsersGroup,
    title: "Everyone's agents",
    description: "Every agent in the company draws on all of your skills.",
  },
  {
    mode: "choose",
    icon: IconListCheck,
    title: "The skills I choose",
    description:
      "Every agent in the company draws on the skills you open below; your own agents use all of them.",
  },
];

/**
 * What the choice says above its rows. While an administrator has not turned on Skill sharing, plainly that, and, when
 * the person chose to share before it was turned off, that their choice is kept for when it is on again.
 */
function choiceSentence(data: PersonalLearningSharing, t: TFunction): string {
  if (data.sharingAllowed)
    return t(
      "Your own agents always use every skill learned from your conversations.",
    );
  const off = t(
    "An administrator has not turned on sharing skills with the company, so only your agents use them.",
  );
  return data.mode === "closed"
    ? off
    : `${off} ${t("Your choice below applies again if an administrator turns it on.")}`;
}

/** What the Skills list says when it has none to show. */
function emptySentence(
  data: PersonalLearningSharing,
  mode: LearningSharingMode,
  personal: boolean,
  t: TFunction,
): string {
  if (personal) {
    return data.skills === null
      ? t("Could not read your skills just now. Reload the page to try again.")
      : t(
          "No skills learned from your conversations yet. When there are, they show up here.",
        );
  }
  if (data.unavailable === "off")
    return t(
      "An administrator turned off automatic learning, so no skills are learned from your conversations.",
    );
  if (data.skills === null)
    return t(
      "Could not read your skills just now. Your choice above still applies to them.",
    );
  return mode === "choose"
    ? t(
        "No skills learned from your conversations yet. When there are, each one you open here reaches every agent in the company.",
      )
    : t(
        "No skills learned from your conversations yet. When there are, they show up here.",
      );
}

/** What the Your Skills section says about who draws on them, in the mode chosen. */
function skillsDescription(mode: LearningSharingMode, t: TFunction): string {
  switch (mode) {
    case "closed":
      return t("Only your agents use these skills.");
    case "open":
      return t("Every agent in the company draws on these skills.");
    case "choose":
      return t("Open a skill to let every agent in the company use it.");
  }
}

/**
 * Settings, Learning: every recording a person makes goes into their own Learning space, and the Skills learned there
 * reach every Bot they use. Here they choose who else's Bots may draw on them: none (the default), all, or the Skills
 * they open one by one. Each change takes effect when it is made; there is no save. Sharing waits for an administrator
 * (Admin, Automatic learning, Skill sharing): until then nothing can be opened, and what was opened can still be closed.
 */
export function LearningSharing() {
  const { t } = useTranslation();
  const sharing = useQuery(personalLearningQueryOptions());
  const setMode = useMutation(
    setLearningSharingModeMutationOptions(queryClient),
  );
  const setOpen = useMutation(setLearnedSkillOpenMutationOptions(queryClient));
  const requestShare = useMutation(
    requestSkillSharingMutationOptions(queryClient),
  );
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const [reading, setReading] = React.useState<string | null>(null);
  if (sharing.isPending || capabilities.isPending) {
    return <LoadingRows className="mt-6" rows={3} />;
  }
  const personal = capabilities.data?.edition === "personal";
  if (sharing.error) {
    return (
      <LoadError
        className="mt-6"
        message={sharing.error.message}
        onRetry={() => void sharing.refetch()}
        retrying={sharing.isFetching}
      />
    );
  }
  const data = sharing.data;
  // Shown at once while the save is on its way, as a switch is.
  const mode = (setMode.isPending ? setMode.variables : undefined) ?? data.mode;
  const failure = setMode.error ?? setOpen.error ?? requestShare.error;
  // The dialog shows the title its row did.
  const readingSkill = data.skills?.find((skill) => skill.name === reading);
  const readingTitle = readingSkill
    ? skillTitle(readingSkill.name, readingSkill.description)
    : undefined;

  if (personal) {
    // One person, one computer: nobody to share with, so every row simply opens its Skill.
    const none = data.skills === null || data.skills.length === 0;
    return (
      <PageSection
        title={t("Your skills")}
        // Said only over skills to open: above the empty state it would point at nothing.
        description={
          none
            ? undefined
            : t("Open a skill to read what it does and where it is used.")
        }
      >
        {data.skills === null || data.skills.length === 0 ? (
          <PageEmpty>{emptySentence(data, mode, true, t)}</PageEmpty>
        ) : (
          <PageRows>
            {data.skills.map((skill, index) => (
              <React.Fragment key={skill.name}>
                {index > 0 ? <Separator /> : null}
                <Item
                  size="sm"
                  render={
                    <button
                      onClick={() => setReading(skill.name)}
                      type="button"
                    />
                  }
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
              </React.Fragment>
            ))}
          </PageRows>
        )}
        <LearnedSkillDialog
          name={reading}
          title={readingTitle}
          onClose={() => setReading(null)}
          source={{ kind: "personal" }}
        />
      </PageSection>
    );
  }

  return (
    <>
      <PageSection
        action={
          <InfoTip
            label={t("Who else's agents use your skills")}
            text={t(
              "Choosing who else's agents use your skills changes who can use what was learned from your conversations. Your own agents always use everything learned from you.",
            )}
          />
        }
        title={t("Who else's agents use your skills")}
        description={choiceSentence(data, t)}
      >
        <PageRows>
          {/* One pressed button of three, as Admin, Boundaries draws its enforcement choice. */}
          {SHARING_CHOICES.map((choice, index) => (
            <React.Fragment key={choice.mode}>
              {index > 0 ? <Separator /> : null}
              <Item
                size="sm"
                render={
                  <button
                    aria-pressed={mode === choice.mode}
                    disabled={
                      setMode.isPending ||
                      (!data.sharingAllowed && choice.mode !== "closed")
                    }
                    onClick={() => {
                      if (mode !== choice.mode) setMode.mutate(choice.mode);
                    }}
                    type="button"
                  />
                }
              >
                <ItemMedia variant="icon">
                  <choice.icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t(choice.title)}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {t(choice.description)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {mode === choice.mode ? (
                    <IconCheck
                      aria-hidden="true"
                      className="size-4 text-foreground"
                    />
                  ) : null}
                </ItemActions>
              </Item>
            </React.Fragment>
          ))}
        </PageRows>
      </PageSection>
      <PageSection
        action={
          <InfoTip
            label={t("Your skills")}
            text={t(
              "These are the skills learned from your conversations. Open one to read what it does. Sharing only changes who may use it.",
            )}
          />
        }
        title={t("Your skills")}
        description={skillsDescription(
          data.sharingAllowed ? mode : "closed",
          t,
        )}
      >
        {data.skills === null || data.skills.length === 0 ? (
          <PageEmpty>{emptySentence(data, mode, false, t)}</PageEmpty>
        ) : (
          <PageRows>
            {data.skills.map((skill, index) => {
              const open =
                (setOpen.isPending && setOpen.variables?.name === skill.name
                  ? setOpen.variables.open
                  : undefined) ?? skill.open;
              // A skill the person approved reaches other Bots only once an admin approves sharing it.
              const needsAdmin =
                mode !== "closed" &&
                skill.approvedBy === "person" &&
                skill.sharing !== "approved";
              return (
                <React.Fragment key={skill.name}>
                  {index > 0 ? <Separator /> : null}
                  {mode === "choose" || needsAdmin ? (
                    // The row opens the Skill; the Switch sits beside that button, not inside it.
                    <Item size="sm">
                      <button
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        onClick={() => setReading(skill.name)}
                        type="button"
                      >
                        <ItemMedia variant="icon">
                          <IconSparkles />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>
                            {skillTitle(skill.name, skill.description)}
                          </ItemTitle>
                          <ItemDescription>
                            {[
                              needsAdmin ||
                              (mode === "choose" &&
                                !(open && data.sharingAllowed))
                                ? t("Only your agents use it.")
                                : mode === "choose"
                                  ? t("Every agent in the company may use it.")
                                  : null,
                              skill.description,
                            ]
                              .filter(Boolean)
                              .join(" ")}
                          </ItemDescription>
                        </ItemContent>
                      </button>
                      <ItemActions>
                        {mode === "choose" ? (
                          <>
                            {needsAdmin && skill.sharing === "requested" ? (
                              <span className="text-muted-foreground text-sm">
                                {t("Asked to share")}
                              </span>
                            ) : null}
                            <Switch
                              aria-label={t("Open {{name}} to everyone", {
                                name: skillTitle(skill.name, skill.description),
                              })}
                              checked={open}
                              // An open Skill can always be closed; opening one waits for an admin.
                              disabled={
                                setOpen.isPending ||
                                requestShare.isPending ||
                                (!data.sharingAllowed && !open)
                              }
                              onCheckedChange={(checked) => {
                                if (
                                  checked &&
                                  needsAdmin &&
                                  skill.sharing !== "requested"
                                ) {
                                  // Switching on a skill an admin has yet to approve also asks for that approval.
                                  setOpen
                                    .mutateAsync({
                                      name: skill.name,
                                      open: true,
                                    })
                                    .then(() => requestShare.mutate(skill.name))
                                    .catch(() => {});
                                  return;
                                }
                                setOpen.mutate({
                                  name: skill.name,
                                  open: checked,
                                });
                              }}
                            />
                          </>
                        ) : skill.sharing === "requested" ? (
                          <span className="text-muted-foreground text-sm">
                            {t("Asked to share")}
                          </span>
                        ) : (
                          <Button
                            disabled={requestShare.isPending}
                            onClick={() => requestShare.mutate(skill.name)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {t("Ask to share")}
                          </Button>
                        )}
                      </ItemActions>
                    </Item>
                  ) : (
                    // No switch here, so the whole row opens the Skill.
                    <Item
                      size="sm"
                      render={
                        <button
                          onClick={() => setReading(skill.name)}
                          type="button"
                        />
                      }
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
                  )}
                </React.Fragment>
              );
            })}
          </PageRows>
        )}
        <LearnedSkillDialog
          name={reading}
          title={readingTitle}
          onClose={() => setReading(null)}
          source={{ kind: "personal" }}
        />
      </PageSection>
      {failure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failure.message}
        </p>
      ) : null}
    </>
  );
}
