import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SkillFields } from "@/components/skills/skill-fields";
import { Button } from "@/components/ui/button";
import {
  SkillConflictError,
  saveSkillMutationOptions,
} from "@/lib/plugins/mutations";
import {
  type PluginSkill,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import type { SkillFormValues } from "@/lib/skills/form";

/**
 * Editing a skill, in the same panel that writes one.
 *
 * THERE IS NO EDIT ENDPOINT, AND NONE IS NEEDED. `POST /api/plugins/skills` upserts on the slug:
 * `installSkill` does `onConflictDoUpdate` and deliberately leaves `owner_user_id` alone, so a
 * re-save changes the words and never quietly changes whose skill it is. The route has already
 * refused anyone editing a skill that is not theirs before it gets that far.
 *
 * OPTIMISTIC CONCURRENCY (#824): we capture the revision that was loaded when the editor opened
 * and send it as `expectedRevision`. If another tab or person saved in the meantime, the server
 * answers 409 with the latest version and we keep the user's typed text intact while offering
 * "View the other version" and "Keep mine".
 */
export function EditSkill({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data, isPending } = useQuery(pluginsPageQueryOptions());

  /*
   * Read from the list already on screen rather than fetched again. It is the same request the page
   * behind this panel just made, so react-query serves it from cache and the form is filled on the
   * first frame instead of flashing empty fields at somebody who came here to change one word.
   */
  const skill = data?.skills.find((candidate) => candidate.slug === slug);

  const [baseRevision, setBaseRevision] = useState<string | undefined>(
    undefined,
  );
  const [conflict, setConflict] = useState<{
    current: PluginSkill | null;
    pendingValues: SkillFormValues;
    showOther: boolean;
  } | null>(null);

  const loadedRevision = baseRevision ?? skill?.revision;

  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));

  /* Nothing while it loads. "Missing" and "not yet arrived" must not read the same. */
  if (isPending) return null;

  /*
   * No list is not a missing skill. `isPending` goes false on a failed read too, and the sentence
   * below tells somebody their skill is gone, or was never theirs, on no evidence at all.
   */
  if (!data) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        <p className="text-destructive text-sm" role="alert">
          {t("Couldn't load this skill. Reload the page.")}
        </p>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        {/*
         * Said plainly rather than shown as an empty form. A skill can be missing because it was
         * deleted in another tab, or because the link names one that is somebody else's — and an
         * empty form here would invite them to write it back into existence under a slug they may
         * not own.
         */}
        <p className="text-muted-foreground text-sm">
          {t("This skill was deleted, or it isn't yours to edit.")}
        </p>
      </div>
    );
  }

  const handleSave = async (
    values: SkillFormValues,
    expectedRevision: string | undefined,
  ) => {
    try {
      await saveSkill.mutateAsync({
        ...values,
        ...(expectedRevision ? { expectedRevision } : {}),
      });
      setConflict(null);
      await navigate({ search: {}, to: "/skills" });
    } catch (error) {
      if (error instanceof SkillConflictError) {
        if (error.current?.revision) setBaseRevision(error.current.revision);
        setConflict({
          current: error.current,
          pendingValues: values,
          showOther: false,
        });
        return;
      }
      throw error;
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
      <header>
        <h1 className="text-2xl font-semibold">{t("Edit skill")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            "Changes apply the next time someone uses {{title}}. Agents that have it keep it.",
            { title: skill.title },
          )}
        </p>
      </header>

      {conflict ? (
        <div
          className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
          data-testid="skill-conflict-banner"
          role="alert"
        >
          <p className="font-medium">
            {t(
              "Someone else saved a newer version of this skill while you were editing.",
            )}
          </p>
          <p className="text-muted-foreground text-xs">
            {t(
              "Your text is still in the form below. You can view the other version or keep yours.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            {conflict.current ? (
              <Button
                onClick={() =>
                  setConflict((prev) =>
                    prev ? { ...prev, showOther: !prev.showOther } : null,
                  )
                }
                size="sm"
                type="button"
                variant="outline"
              >
                {conflict.showOther
                  ? t("Hide the other version")
                  : t("View the other version")}
              </Button>
            ) : null}
            <Button
              disabled={saveSkill.isPending}
              onClick={() =>
                handleSave(
                  conflict.pendingValues,
                  conflict.current?.revision ?? undefined,
                )
              }
              size="sm"
              type="button"
            >
              {t("Keep mine")}
            </Button>
          </div>
          {conflict.showOther && conflict.current ? (
            <div
              className="mt-1 flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-xs"
              data-testid="skill-conflict-other-version"
            >
              <div>
                <span className="font-medium text-muted-foreground">
                  {t("Title")}:
                </span>{" "}
                <span>{conflict.current.title}</span>
              </div>
              {conflict.current.summary ? (
                <div>
                  <span className="font-medium text-muted-foreground">
                    {t("Summary")}:
                  </span>{" "}
                  <span>{conflict.current.summary}</span>
                </div>
              ) : null}
              <div>
                <p className="mb-1 font-medium text-muted-foreground">
                  {t("Instructions")}:
                </p>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-sans text-xs">
                  {conflict.current.instructions}
                </pre>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <SkillFields
        defaultValues={{
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary ?? "",
          instructions: skill.instructions,
          // Defaulted, so a skill written before this field existed opens with nothing ticked rather
          // than with an undefined the form would refuse to submit.
          tools: skill.tools ?? [],
        }}
        error={
          saveSkill.error instanceof SkillConflictError ? null : saveSkill.error
        }
        /*
         * Passed down rather than rendered after the form, so it lands above Save changes. Granting
         * still saves on its own the instant a button is pressed — `SkillFields` keeps it out of the
         * form's state and only decides where it sits.
         */
        footer={
          <SkillAgents
            grantedTo={skill.grantedTo}
            shared={skill.ownerUserId === null}
            slug={skill.slug}
            title={skill.title}
          />
        }
        onCancel={() => navigate({ search: {}, to: "/skills" })}
        onSubmit={async (values) => {
          await handleSave(values, loadedRevision);
        }}
        slugLocked
        submitLabel={t("Save changes")}
      />
    </div>
  );
}
