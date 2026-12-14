import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageSection } from "@/components/layout/page-shell";
import { UnavailableState } from "@/components/layout/unavailable";
import { HermesLearningPage } from "@/components/learning/hermes-learning";
import { LearningReview } from "@/components/settings/learning-review";
import { LearningSharing } from "@/components/settings/learning-sharing";
import { SettingsPage } from "@/components/settings/settings-page";
import { InfoTip } from "@/components/ui/info-tip";
import { isServiceUnavailable } from "@/lib/client";
import {
  deploymentCapabilitiesQueryOptions,
  offersHermesLearning,
  offersIntelligence,
} from "@/lib/deployment/queries";
import { personalLearningQueryOptions } from "@/lib/learning/queries";

export function LearningSettingsPage() {
  const { t } = useTranslation();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const learning = useQuery(personalLearningQueryOptions());
  // Nothing is drawn until the capabilities answer: the main page below assumes them, and the
  // first paint used to fall through to it with empty data.
  if (!capabilities) return null;
  // Hermes learning is its own screen: suggestions per Bot, held until approved. It stands in for
  // Intelligence's Learning on a deployment that has no Intelligence.
  if (capabilities && !offersIntelligence(capabilities)) {
    if (offersHermesLearning(capabilities)) return <HermesLearningPage />;
    /*
     * A deployment that runs neither Intelligence nor Hermes has no learning to show, but the
     * tab still belongs to this page: bouncing to /settings closed the page and left the menu on
     * Profile, which read as a broken tab. The tab says what is missing, in place.
     */
    return (
      <SettingsPage
        title={t("What I learned from you")}
        description={t(
          "Your conversations can help your agents learn new skills.",
        )}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not have automatic learning turned on. Nothing is learned from conversations and no skill is suggested here. When it is available, you can review and approve everything before anything changes.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  const personal = capabilities?.edition === "personal";
  // The server answers 200 with `unavailable` when Intelligence did not deliver Learning: the
  // page is then about a feature this installation does not run, not a read that failed.
  if (
    isServiceUnavailable(learning.error) ||
    learning.data?.unavailable === "unavailable"
  ) {
    return (
      <SettingsPage
        title={t("What I learned from you")}
        description={t(
          "Your conversations can help your agents learn new skills.",
        )}
      >
        <UnavailableState title={t("Automatic learning is not available")}>
          {t(
            "This installation does not have automatic learning turned on. Nothing is learned from conversations and no skill is suggested here. When it is available, you can review and approve everything before anything changes.",
          )}
        </UnavailableState>
      </SettingsPage>
    );
  }
  return (
    <SettingsPage
      title={t("What I learned from you")}
      description={
        personal
          ? t(
              "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for your approval.",
            )
          : t(
              "Your agent learns from your conversations and suggests new or improved skills. By default, each suggestion waits for your approval. You choose whether your skills stay with your agents or also reach the company's.",
            )
      }
    >
      <PageSection
        action={
          <div className="flex items-center gap-1">
            <InfoTip
              label={t("What is kept, and who sees it")}
              text={t(
                "Automatic learning reads your conversations and suggests new or improved skills. By default, each suggestion waits for approval from you or an administrator.",
              )}
            />
            <InfoTip
              label={t("Automatic approval")}
              text={t(
                "With automatic approval on, suggestions are applied without asking, including those already waiting.",
              )}
            />
          </div>
        }
        title={t("What is kept, and who sees it")}
      >
        <div className="mt-3 space-y-2 text-sm">
          <p>
            {t(
              "What is kept is what was learned from your conversations: the proposed and approved skills, your sharing choice, and the record of who approved what.",
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              "You see everything learned from your conversations. When an administrator is the one who approves, they see the proposals before they are published. Sharing a skill lets other people's agents use the skill itself; the list of your conversations is not shared.",
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              "Turning automatic learning off stops new suggestions. What was already approved keeps working, and your sharing choices are kept.",
            )}
          </p>
        </div>
      </PageSection>
      <LearningReview />
      <LearningSharing />
    </SettingsPage>
  );
}
