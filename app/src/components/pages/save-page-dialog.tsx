/** "Salvar no projeto" (Figma Páginas 06): the name, the project, and whether tasks refresh it. */
import type { PageBlock, PageDocument } from "@openbot/shared/pages";
import { IconFileText } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { createPage, pageKeys } from "@/lib/pages";
import { saveDraftPage } from "@/lib/pages/queries";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { queryClient } from "@/query-client";

const readsTasks = (blocks: readonly PageBlock[]): boolean =>
  blocks.some((block) => block.dataSource || readsTasks(block.children ?? []));

export function SavePageDialog({
  open,
  onOpenChange,
  defaultTitle,
  defaultProjectId,
  document,
  draftId,
  agentId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTitle: string;
  /** The conversation's project, chosen already when it has one. */
  defaultProjectId?: string | null;
  document: PageDocument | null;
  /** A page that already exists as a draft is moved; without it a new page is made. */
  draftId?: string;
  agentId?: string;
  onSaved: (pageId: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [title, setTitle] = useState(defaultTitle);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [trackTasks, setTrackTasks] = useState(true);
  const projects = useQuery({ ...projectListQueryOptions(), enabled: open });
  const list = projects.data ?? [];

  // The dialog stays mounted while closed, so it reads its answers again each time it opens.
  useEffect(() => {
    if (!open) return;
    setTitle(defaultTitle);
    setProjectId(defaultProjectId ?? null);
    setTrackTasks(true);
  }, [open, defaultTitle, defaultProjectId]);
  const chosen =
    list.find((project) => project.id === projectId)?.id ??
    (list.length === 1 ? list[0].id : null);

  // Only a page with blocks that read the project's tasks can follow them, and only a draft's save
  // can turn it on: the switch is not offered where it would do nothing.
  const canTrack = Boolean(draftId && document && readsTasks(document.blocks));

  const save = useMutation({
    mutationFn: async () => {
      if (!chosen || !document) throw new Error(t("Couldn't save page."));
      const name = title.trim();
      if (draftId)
        return saveDraftPage(draftId, {
          title: name,
          projectId: chosen,
          trackTasks: canTrack && trackTasks,
        });
      return createPage({
        ownerScope: "project",
        projectId: chosen,
        title: name,
        document,
        ownerAgentId: agentId ?? null,
      });
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: pageKeys.all });
      toast.add({ title: t("Page saved.") });
      onOpenChange(false);
      onSaved(res.page.id);
    },
    onError: (error) =>
      toast.add({
        title:
          error instanceof Error ? error.message : t("Couldn't save page."),
        type: "error",
      }),
  });
  const ready = Boolean(title.trim() && chosen && document);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="gap-0 p-6 sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("Save to project")}</DialogTitle>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !save.isPending) save.mutate();
          }}
        >
          <DialogBody className="mt-[18px] gap-[18px]">
            <div className="flex items-end gap-2.5">
              <span
                aria-hidden
                className="grid size-9 shrink-0 place-items-center rounded-lg border border-(--border-default) bg-(--bg-muted) text-(--text-default)"
              >
                <IconFileText className="size-[18px]" />
              </span>
              <label
                className="flex min-w-0 flex-1 flex-col gap-1.5 font-medium text-(--text-strong) text-[13px] leading-4"
                htmlFor={`${id}-name`}
              >
                {t("Name")}
                <Input
                  className="h-9 font-normal"
                  id={`${id}-name`}
                  maxLength={200}
                  onChange={(event) => setTitle(event.target.value)}
                  value={title}
                />
              </label>
            </div>
            <div className="flex flex-col gap-1.5">
              <span
                className="font-medium text-(--text-strong) text-[13px] leading-4"
                id={`${id}-project`}
              >
                {t("Project")}
              </span>
              {projects.isPending ? (
                <LoadingRows className="px-0" rows={1} />
              ) : projects.isError ? (
                <LoadError
                  message={t("Couldn't load your projects.")}
                  onRetry={() => void projects.refetch()}
                  retrying={projects.isFetching}
                />
              ) : list.length === 0 ? (
                <p className="text-(--text-muted) text-[13px]">
                  {t("You have no project yet. Create one to keep this page.")}
                </p>
              ) : (
                <Select
                  items={list.map((project) => ({
                    value: project.id,
                    label: project.name,
                  }))}
                  onValueChange={(value) =>
                    setProjectId(value as string | null)
                  }
                  value={chosen}
                >
                  <SelectTrigger
                    aria-labelledby={`${id}-project`}
                    className="h-9 w-full"
                  >
                    <SelectValue placeholder={t("Choose a project")} />
                  </SelectTrigger>
                  <SelectContent>
                    {list.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {canTrack ? (
              // biome-ignore lint/a11y/noLabelWithoutControl: the Switch inside is the control.
              <label className="flex h-10 cursor-pointer items-center justify-between gap-3 rounded-lg bg-(--bg-muted) px-3 font-medium text-(--text-strong) text-[13px]">
                {t("Update when the tasks change")}
                <Switch checked={trackTasks} onCheckedChange={setTrackTasks} />
              </label>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-[22px]">
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {t("Cancel")}
            </Button>
            <Button disabled={!ready || save.isPending} type="submit">
              {save.isPending ? t("Saving…") : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
