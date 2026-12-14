import { IconCheck, IconLock } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { projectErrorMessage } from "@/lib/projects/errors";
import {
  addProjectAgentMutationOptions,
  createProjectMutationOptions,
  updateProjectMutationOptions,
} from "@/lib/projects/mutations";
import type { ProjectIcon, ProjectSummary } from "@/lib/projects/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ProjectIconChoices, ProjectIconMark } from "./project-icon";

const DESCRIPTION_LIMIT = 300;
const NAME_LIMIT = 80;

/**
 * Create or rename a project (Figma 201:378361 / 209:401872).
 */
export function ProjectDialog({
  open,
  onOpenChange,
  project,
  onSaved,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project?: ProjectSummary;
  /** A new project's starting words, from an example on the empty page (Figma 201:377619). */
  initial?: { name: string; description: string };
  onSaved?: (project: ProjectSummary) => void;
}) {
  const { t } = useTranslation();
  const agentsQuery = useQuery({
    ...agentListQueryOptions(),
    enabled: open && !project,
  });
  const create = useMutation(createProjectMutationOptions(queryClient));
  const update = useMutation(
    updateProjectMutationOptions(queryClient, project?.id ?? ""),
  );
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<ProjectIcon | null>(null);
  const [pickingIcon, setPickingIcon] = useState(false);
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setName(project?.name ?? initial?.name ?? "");
      setIcon(project?.icon ?? null);
      setPickingIcon(false);
      setDescription(project?.description ?? initial?.description ?? "");
      setInstructions("");
      setSelectedAgents([]);
      setError(null);
      create.reset();
      update.reset();
    }
    wasOpen.current = open;
  }, [open, project, initial, create.reset, update.reset]);

  const toggleAgent = (agentId: string) => {
    setSelectedAgents((prev) =>
      prev.includes(agentId)
        ? prev.filter((id) => id !== agentId)
        : [...prev, agentId],
    );
  };

  const saving = create.isPending || update.isPending;
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setError(null);
    const input = {
      name: trimmed,
      icon,
      description: description.trim(),
      ...(!project && instructions.trim()
        ? { instructions: instructions.trim() }
        : {}),
    };
    const onError = (thrown: Error) => setError(projectErrorMessage(thrown, t));
    if (project) {
      update.mutate(input, {
        onSuccess: (saved) => {
          onOpenChange(false);
          onSaved?.(saved);
        },
        onError,
      });
    } else {
      create.mutate(input, {
        onSuccess: async (saved) => {
          if (selectedAgents.length > 0) {
            const addAgentOpts = addProjectAgentMutationOptions(
              queryClient,
              saved.id,
            );
            await Promise.allSettled(
              selectedAgents.map((agentId) =>
                addAgentOpts.mutationFn?.(agentId, {} as never),
              ),
            );
          }
          onOpenChange(false);
          onSaved?.(saved);
        },
        onError,
      });
    }
  };

  const agents = agentsQuery.data ?? [];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>
            {project ? t("Project settings") : t("New project")}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <DialogBody className="mt-4">
            <FieldGroup>
              <Field>
                <div className="flex items-end gap-2.5">
                  <button
                    aria-label={t("Icon")}
                    className="grid size-9 shrink-0 place-items-center rounded-lg border border-(--border-default) bg-muted/40 text-muted-foreground transition-colors hover:bg-muted"
                    disabled={saving}
                    onClick={() => setPickingIcon((prev) => !prev)}
                    type="button"
                  >
                    <ProjectIconMark className="size-4" icon={icon} />
                  </button>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <FieldLabel htmlFor="project-name">{t("Name")}</FieldLabel>
                    <Input
                      autoFocus
                      disabled={saving}
                      id="project-name"
                      maxLength={NAME_LIMIT}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={t("e.g., Client · Wellness")}
                      value={name}
                    />
                  </div>
                </div>
                {pickingIcon ? (
                  <div className="mt-2">
                    <ProjectIconChoices
                      disabled={saving}
                      onChange={(next) => {
                        setIcon(next);
                        setPickingIcon(false);
                      }}
                      value={icon}
                    />
                  </div>
                ) : null}
              </Field>

              <Field>
                <FieldLabel htmlFor="project-description">
                  {t("What it is for")}{" "}
                  <span className="font-normal text-muted-foreground">
                    {t("optional")}
                  </span>
                </FieldLabel>
                <Input
                  disabled={saving}
                  id="project-description"
                  maxLength={DESCRIPTION_LIMIT}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder={t("Proposal, contract and clinic deliverables.")}
                  value={description}
                />
              </Field>

              {!project && agents.length > 0 ? (
                <Field>
                  <FieldLabel>{t("Agents in this project")}</FieldLabel>
                  {/* Every agent of the person (CEO 14/12: eight left some out); a long list
                      scrolls inside the field instead of pushing the dialog off the screen. */}
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {agents.map((agent) => {
                      const active = selectedAgents.includes(agent.id);
                      return (
                        <button
                          aria-pressed={active}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px] transition-colors",
                            active
                              ? "border-foreground bg-foreground/5 font-medium text-foreground"
                              : "border-(--border-default) bg-background text-muted-foreground hover:border-border hover:text-foreground",
                          )}
                          disabled={saving}
                          key={agent.id}
                          onClick={() => toggleAgent(agent.id)}
                          type="button"
                        >
                          <AgentFace
                            imageUrl={agent.avatarImageUrl}
                            name={agent.name}
                            seed={agent.avatarSeed}
                            size={18}
                          />
                          <span>{agent.name}</span>
                          {active ? (
                            <IconCheck className="size-3.5 text-foreground" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    {t(
                      "They read the project's conversations and files. You can change this later.",
                    )}
                  </p>
                </Field>
              ) : null}

              {!project ? (
                <Field>
                  <FieldLabel htmlFor="project-instructions">
                    {t("Instructions")}{" "}
                    <span className="font-normal text-muted-foreground">
                      {t("optional")}
                    </span>
                  </FieldLabel>
                  <Textarea
                    disabled={saving}
                    id="project-instructions"
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder={t(
                      "e.g., always reply in Portuguese; proposals using the Templates folder.",
                    )}
                    rows={3}
                    value={instructions}
                  />
                </Field>
              ) : null}
            </FieldGroup>

            {project ? null : (
              <p className="mt-4 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground">
                <IconLock className="size-3.5 shrink-0" />
                <span>
                  {t(
                    "Only you and the chosen agents see it. People join later.",
                  )}
                </span>
              </p>
            )}
          </DialogBody>
          {error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              disabled={saving}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {t("Cancel")}
            </Button>
            <Button disabled={!name.trim() || saving} type="submit">
              {saving
                ? t("Saving…")
                : project
                  ? t("Save")
                  : t("Create project")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
