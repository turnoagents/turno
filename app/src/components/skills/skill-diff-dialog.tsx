import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SkillDiffRows } from "@/components/skills/skill-diff-rows";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { icons } from "@/lib/icons";
import { skillRevisionQueryOptions } from "@/lib/skills/revisions";

/**
 * "Ver o que mudou": the two texts this revision sits between, in the app's own diff pattern.
 *
 * THE TEXTS ARE FETCHED, NOT CARRIED BY THE LINE. The part names two versions; the words live in the
 * server's revision history (`GET /api/plugins/skills/:slug/revisions/:version`, Nexus). Keeping them
 * out of the message is what stops every conversation row from growing with a whole skill.
 *
 * A REVISION THAT CREATED THE SKILL has a null `previousVersion`, and the route refuses it (there is
 * nothing before). The dialog then says which case it is instead of drawing a comparison against
 * nothing.
 */
export function SkillDiffDialog({
  after,
  before,
  onClose,
  open,
  slug,
  title,
}: {
  /** The version this revision produced. */
  after: string;
  /** The version it replaced, or null when it created the skill. */
  before: string | null;
  onClose: () => void;
  open: boolean;
  slug: string;
  title: string;
}) {
  const { t } = useTranslation();
  const revision = useQuery({
    ...skillRevisionQueryOptions(slug, after),
    enabled: before !== null,
  });

  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open={open}>
      <DialogContent className="max-h-[80svh] gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="border-b border-border p-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Icon
              className="text-muted-foreground"
              icon={icons.navigation.skills}
              size={18}
            />
            {t("What changed in {{title}}", { title })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {before === null
              ? t("Created in this revision")
              : t("The skill's instructions before and after this revision")}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          {before === null ? (
            <p className="p-4 text-muted-foreground text-sm" role="status">
              {t(
                "This revision created the skill, so there is no earlier text to compare. Undo removes it from your skills.",
              )}
            </p>
          ) : revision.isPending ? (
            <p className="p-4 text-muted-foreground text-sm" role="status">
              {t("Loading…")}
            </p>
          ) : revision.isError || !revision.data ? (
            <p className="p-4 text-destructive text-sm" role="alert">
              {t(
                "Couldn't load this revision. It may belong to somebody else, or no longer be available.",
              )}
            </p>
          ) : (
            <SkillDiffRows
              after={revision.data.current.instructions}
              before={revision.data.previous.instructions}
              context={20}
            />
          )}
        </div>
        <DialogFooter className="border-t border-border p-3">
          <DialogClose
            render={
              <button
                className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted"
                type="button"
              />
            }
          >
            {t("Close")}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
