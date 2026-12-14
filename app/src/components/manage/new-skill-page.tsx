import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SkillFields } from "@/components/skills/skill-fields";
import { Button } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { saveSkillMutationOptions } from "@/lib/plugins/mutations";
import { emptySkillForm } from "@/lib/skills/form";
import { SettingsPage } from "@/components/settings/settings-page";

/**
 * Writing a skill for the whole deployment, on a screen of its own rather than in a dialog over the
 * list, as every other screen that adds something does (`new-credential-page.tsx`).
 *
 * Saving opens the skill's own page, because a skill no Bot offers does nothing yet: choosing the
 * Bots is the step that makes it work. In the personal edition every Bot already offers a new skill
 * (the server grants it, `personal-defaults.ts`), so there the page is where to turn one off.
 */
export function NewSkillPage() {
  const paths = useManagePaths();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";

  return (
    <SettingsPage
      backButton={{ label: t("Skills"), linkProps: paths.skills() }}
      description={
        personal
          ? t(
              "Write instructions an agent follows when you pick the skill from the / menu. Your agents offer it as soon as you save.",
            )
          : t(
              "Write instructions an agent follows when someone picks the skill from the / menu. After saving, choose which agents offer it.",
            )
      }
      title={t("New skill")}
    >
      <SkillFields
        sections={{
          flush: true,
          cancel: (
            <Button
              render={(props) => <Link {...props} {...paths.skills()} />}
              variant="outline"
            >
              {t("Cancel")}
            </Button>
          ),
        }}
        defaultValues={emptySkillForm}
        error={saveSkill.error}
        onSubmit={async (values) => {
          // Admin-authored skills are the deployment's; a person's own are made on Capabilities.
          await saveSkill.mutateAsync({ ...values, global: true });
          await navigate(paths.skill(values.slug.trim()));
        }}
        submitLabel={t("Save skill")}
      />
    </SettingsPage>
  );
}
