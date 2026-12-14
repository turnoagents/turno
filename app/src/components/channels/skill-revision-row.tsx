import {
  isSkillRevisedPart,
  type SkillRevisedPart,
} from "@openbot/shared/skill-revised";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { SkillDiffDialog } from "@/components/skills/skill-diff-dialog";
import { Icon } from "@/components/ui/icon";
import i18n from "@/i18n";
import { icons } from "@/lib/icons";
import { pluginKeys, pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { skillMarkId } from "@/lib/skills/list";
import { undoSkillRevision } from "@/lib/skills/revisions";

export { isSkillRevisedPart };

/**
 * One line in the transcript: an agent revised a skill, and here is what it was.
 *
 * A LINE, NOT A CARD. This is a fact about the work, at the weight of "edited a file": the person
 * scrolls past it unless it matters, and it must not compete with the Bot's answer. The skill's own
 * mark sits at the left, so a list of revisions reads as a list of skills — it is the SKILL's mark
 * (`skillMarkId`), not a generic bot glyph.
 *
 * THE TWO ACTIONS ARE REVEALED, NOT BUILT ON DEMAND. "Ver o que mudou" and "Desfazer" are in the
 * document from the first paint and are shown by `group-hover` / `focus-within`, so a keyboard user
 * tabs onto them and a screen reader reads them like any other control. A tooltip carrying buttons
 * would be neither: a tooltip is a description, and one holding a destructive action is announced
 * late and unreliably.
 *
 * AFTER AN UNDO THE LINE STAYS AND SAYS SO. It is what happened in this conversation; the skill is
 * what changed back. A reader arriving later must not believe the revision still stands — that is
 * the UI decision the contract leaves open, and "Desfeita" beside the time is the smallest honest
 * way to make it.
 */
export function SkillRevisionRow({ revision }: { revision: SkillRevisedPart }) {
  const { t } = useTranslation();
  const [comparing, setComparing] = useState(false);
  const [undone, setUndone] = useState(false);
  // The provider's client, so a screen with its own (a test, a preview) caches there and not in the
  // module-wide one every other screen shares.
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const skill = plugins.data?.skills.find(
    (candidate) => candidate.slug === revision.slug,
  );
  const markId = skill ? skillMarkId(skill) : null;
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const undo = useMutation({
    mutationFn: () => undoSkillRevision(revision.slug, revision.version),
    onSuccess: () => {
      if (mounted.current) setUndone(true);
      void queryClient.invalidateQueries({ queryKey: pluginKeys.all });
    },
  });

  const time = new Date(revision.at).toLocaleTimeString(i18n.language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const title = revision.title || revision.slug;
  // A revision that created the skill has nothing to go back to.
  const canUndo = revision.previousVersion !== null && !undone;

  return (
    <>
      <div
        className="group/rev flex w-fit max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs"
        data-testid={`skill-revised-${revision.slug}`}
      >
        <span aria-hidden="true" className="shrink-0">
          {markId ? (
            <BrandMark className="size-3.5" id={markId} name={title} />
          ) : (
            <Icon
              className="text-muted-foreground"
              icon={icons.navigation.skills}
              size={14}
            />
          )}
        </span>
        <span className="shrink-0">{t("Skill revised")}</span>
        <span aria-hidden="true">·</span>
        <Link
          className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline"
          search={{ install: revision.slug }}
          to="/capabilities/skills"
        >
          {title}
        </Link>
        <span aria-hidden="true">·</span>
        <time className="shrink-0 tabular-nums" dateTime={revision.at}>
          {time}
        </time>
        {undone ? (
          <span className="shrink-0 italic">{t("Undone")}</span>
        ) : (
          <span className="flex items-center gap-2.5 opacity-0 transition-opacity group-hover/rev:opacity-100 group-focus-within/rev:opacity-100">
            <button
              className="underline-offset-2 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline"
              onClick={() => setComparing(true)}
              type="button"
            >
              {t("See what changed")}
            </button>
            <button
              className="underline-offset-2 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canUndo || undo.isPending}
              onClick={() => undo.mutate()}
              type="button"
            >
              {undo.isPending ? t("Undoing…") : t("Undo")}
            </button>
          </span>
        )}
        {undo.error ? (
          <span className="text-destructive" role="alert">
            {undo.error.message}
          </span>
        ) : null}
      </div>
      {comparing ? (
        <SkillDiffDialog
          after={revision.version}
          before={revision.previousVersion}
          onClose={() => setComparing(false)}
          open
          slug={revision.slug}
          title={title}
        />
      ) : null}
    </>
  );
}
