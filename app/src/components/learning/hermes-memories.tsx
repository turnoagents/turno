import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageSection } from "@/components/layout/page-shell";
import {
  MemoryAgentPicker,
  useMemoryAgentChoice,
} from "@/components/memory/agent-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  deleteHermesMemory,
  editHermesMemory,
  type HermesMemory,
  type HermesMemoryFile,
  hermesKeys,
  hermesMemoriesQueryOptions,
} from "@/lib/learning/hermes";

/** The two files a Bot keeps, with the names the person reads them by. */
const GROUPS: { file: HermesMemoryFile; title: string }[] = [
  { file: "USER.md", title: "About you" },
  { file: "MEMORY.md", title: "About the work" },
];

/**
 * What the chosen Bot remembers, from its Hermes profile. Shown as text, editable in place and
 * deletable after a confirmation. Memory ids are only good for the read they came from, so every
 * change refreshes the list.
 */
export function HermesMemories({
  agentId: fixedAgentId,
}: {
  agentId?: string;
} = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const agents = useQuery(agentListQueryOptions());
  /*
   * NO CHECK OF THE DEPLOYMENT HERE. Every caller already decided that this deployment has Hermes
   * learning before drawing this component (`MemorySources`, the Bot's own memory page, the
   * conversation's Agent tab, the profile's Memories row). A second check inside made the list wait
   * for an answer the caller had already given, and it stayed on "Loading…" whenever the capability
   * read had not run — so the read is asked for, and the caller decides (#376, D05).
   */
  const roster = agents.data ?? [];
  const [storedAgent, chooseAgent] = useMemoryAgentChoice();
  // A Bot's own panel passes its id: the Bot is fixed and the selector is not drawn.
  const agentId =
    fixedAgentId ??
    (storedAgent && roster.some((agent) => agent.id === storedAgent)
      ? storedAgent
      : (roster[0]?.id ?? ""));
  const memories = useQuery({
    ...hermesMemoriesQueryOptions(agentId),
    enabled: agentId !== "",
  });
  const [editing, setEditing] = useState<HermesMemory | null>(null);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState<HermesMemory | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: hermesKeys.all });
  // The text travels with the call, so the save always sends what the person last typed.
  const save = useMutation({
    mutationFn: (input: { memory: HermesMemory; text: string }) =>
      editHermesMemory(agentId, input.memory.id, input.text),
    onSuccess: () => setEditing(null),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (memory: HermesMemory) =>
      deleteHermesMemory(agentId, memory.id),
    onSuccess: () => setDeleting(null),
    onSettled: refresh,
  });

  const list = memories.data ?? [];
  return (
    <div className="mt-6">
      {fixedAgentId || roster.length === 0 ? null : (
        <MemoryAgentPicker
          agents={roster}
          allowAll={false}
          label={t("Agent")}
          onChange={(id) => {
            if (!id) return;
            setEditing(null);
            chooseAgent(id);
          }}
          selected={agentId || null}
          testId="hermes-agent-filter"
        />
      )}

      {memories.isPending && agentId ? (
        <p className="mt-6 text-muted-foreground text-sm" role="status">
          {t("Loading…")}
        </p>
      ) : memories.error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {t("Couldn't load what it remembers.")}
        </p>
      ) : list.length === 0 ? (
        <p className="mt-6 text-muted-foreground text-sm">
          {t("Nothing remembered yet.")}
        </p>
      ) : (
        GROUPS.map((group) => {
          const items = list.filter((memory) => memory.file === group.file);
          if (items.length === 0) return null;
          return (
            <PageSection key={group.file} title={t(group.title)}>
              <ul className="flex flex-col gap-3">
                {items.map((memory) =>
                  editing?.id === memory.id ? (
                    <li
                      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
                      key={memory.id}
                    >
                      <Textarea
                        aria-label={t("Memory text")}
                        onChange={(event) => setDraft(event.target.value)}
                        value={draft}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={save.isPending || draft.trim() === ""}
                          onClick={() => save.mutate({ memory, text: draft })}
                          size="sm"
                        >
                          {t("Save")}
                        </Button>
                        <Button
                          onClick={() => setEditing(null)}
                          size="sm"
                          variant="outline"
                        >
                          {t("Cancel")}
                        </Button>
                      </div>
                    </li>
                  ) : (
                    <li
                      className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-start sm:justify-between"
                      key={memory.id}
                    >
                      <p className="min-w-0 whitespace-pre-wrap break-words text-sm">
                        {memory.text}
                      </p>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          onClick={() => {
                            setDraft(memory.text);
                            setEditing(memory);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          {t("Edit")}
                        </Button>
                        <Button
                          onClick={() => setDeleting(memory)}
                          size="sm"
                          variant="destructive"
                        >
                          {t("Delete")}
                        </Button>
                      </div>
                    </li>
                  ),
                )}
              </ul>
            </PageSection>
          );
        })
      )}

      <Dialog
        onOpenChange={(open) => !open && setDeleting(null)}
        open={deleting !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Delete this memory?")}</DialogTitle>
            <DialogDescription>
              {t("It forgets this for good. This can't be undone.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setDeleting(null)} variant="outline">
              {t("Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting)}
              variant="destructive"
            >
              {t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
