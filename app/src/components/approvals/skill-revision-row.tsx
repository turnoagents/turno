import { IconRefresh } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  saveUserPreferencesMutationOptions,
  userPreferencesQueryOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { skillRevisionApprovalRequiredQueryOptions } from "@/lib/skills/approval";
import { ApprovalHelp, SlimRowTitle } from "./approval-help";

/**
 * "Pedir aprovação antes de um agente revisar uma habilidade" (`SKILL-AUTO`).
 *
 * IN SETTINGS › APPROVALS BECAUSE THAT IS WHERE A PERSON LOOKS FOR "when does my Bot ask me?". The
 * preference is the person's own (`skillsReviseRequiresApproval`, off by default) and saves through
 * `/api/settings/preferences`, the same route the narration and check-in switches use.
 *
 * AN ADMINISTRATOR CAN MAKE IT ALWAYS ON, and then the switch reads on and cannot be turned off, and
 * says who decided it. That is the same rule the check-in switch follows: their own choice is kept
 * underneath, so turning the ceiling off restores it.
 */
export function SkillRevisionApprovalRow({
  compact = false,
  slim = false,
}: {
  compact?: boolean;
  /** Settings' quieter row (#595): the icon, the title, a "?" with the sentence and the switch. */
  slim?: boolean;
}) {
  const { t } = useTranslation();
  const preferences = useUserPreferences();
  /*
   * THE PROVIDER'S CLIENT, NOT THE MODULE ONE. A screen reading the global client cannot be drawn
   * with its own in a test, and any component that caches through the global one leaks that cache
   * into whatever runs next in the same process.
   */
  const queryClient = useQueryClient();
  /*
   * The ceiling is an administrator's enterprise setting. The personal edition has no enterprise
   * routes, so asking there took a 404 on every Approvals load; the edition already says whether
   * there is an administrator above this person.
   */
  const team =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "team";
  const required = useQuery({
    ...skillRevisionApprovalRequiredQueryOptions(),
    enabled: team,
  });
  // The same id the read used, so the save writes to the cache entry the screen is reading: taking it
  // from a second query of the same person twice let the two disagree on the first render.
  const save = useMutation({
    ...saveUserPreferencesMutationOptions(queryClient, preferences.userId),
    /*
     * THE SWITCH FOLLOWS THE STORED ANSWER, and the stored answer is the server's. `setQueryData`
     * from the save seeds it, and this re-reads it: a deployment that refuses part of the patch (an
     * administrator's ceiling) answers with what it kept, and the switch has to show that rather
     * than what was pressed.
     */
    onSuccess: (...args) => {
      saveUserPreferencesMutationOptions(
        queryClient,
        preferences.userId,
      ).onSuccess?.(...args);
      void queryClient.invalidateQueries({
        queryKey: userPreferencesQueryOptions(preferences.userId).queryKey,
      });
    },
  });

  const stored = preferences.data?.skillsReviseRequiresApproval ?? false;
  // The switch follows the press while the save is out, and the stored answer after.
  const chosen =
    (save.isPending
      ? save.variables?.skillsReviseRequiresApproval
      : undefined) ?? stored;
  const byAdmin = required.data === true;

  if (preferences.isPending) return null;
  const description = (
    <>
      {byAdmin ? `${t("An admin requires this.")} ` : ""}
      {t(
        "When an agent improves one of your skills, you see the change in the conversation and can undo it there. With this on, the agent asks before applying it.",
      )}
    </>
  );

  return (
    <>
      <Item size="sm" className={compact ? "p-0" : undefined}>
        {!compact ? (
          <ItemMedia variant={slim ? "default" : "icon"}>
            <IconRefresh className={slim ? "size-5" : undefined} />
          </ItemMedia>
        ) : null}
        <ItemContent>
          {slim ? (
            <SlimRowTitle
              help={
                <ApprovalHelp title={t("Review skills before a revision")}>
                  {description}
                </ApprovalHelp>
              }
            >
              {t("Review skills before a revision")}
            </SlimRowTitle>
          ) : (
            <ItemTitle id="skill-revisions-title">
              {t("Review skills before a revision")}
            </ItemTitle>
          )}
          <ItemDescription
            className={compact || slim ? "sr-only" : "line-clamp-none"}
            id="skill-revisions-description"
          >
            {description}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-describedby="skill-revisions-description"
            aria-labelledby="skill-revisions-title"
            checked={byAdmin || chosen === true}
            disabled={byAdmin || save.isPending}
            onCheckedChange={(skillsReviseRequiresApproval) =>
              save.mutate({ skillsReviseRequiresApproval })
            }
          />
        </ItemActions>
      </Item>
      {save.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {save.error.message}
        </p>
      ) : null}
    </>
  );
}
