import { IconRobot } from "@tabler/icons-react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setAgentKnowledgeBasesMutationOptions } from "@/lib/knowledge/mutations";
import { agentKnowledgeBasesQueryOptions } from "@/lib/knowledge/queries";
import type { KnowledgeBase } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

/** "Atlas, Vega and Ledger" in the reader's language; names are never cut. */
function names(list: readonly string[], language: string): string {
  return new Intl.ListFormat(language, {
    style: "long",
    type: "conjunction",
  }).format(list);
}

/**
 * The "Who uses it" bar over a collection (Figma 190:357232, cases in 231:404805): the app writes
 * the sentence from the collection's access, with no AI. Up to three agents by name, then "and N
 * more"; with no one, the link becomes "Choose agents". A personal collection is read by the agents
 * of the person's own chats, so it only says so.
 *
 * The outside-channel half ("On WhatsApp and the website, only Vega") needs who answers on each
 * channel, which the knowledge API does not tell yet; the bar says what the access says.
 */
export function WhoConsultsBand({
  base,
  canManage,
}: {
  base: KnowledgeBase;
  canManage: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const company = base.scope === "company";
  const agents = useQuery({ ...agentListQueryOptions(), enabled: company });
  const list = (agents.data ?? []).filter((agent) => !agent.hidden);
  const grants = useQueries({
    queries: list.map((agent) => ({
      ...agentKnowledgeBasesQueryOptions(agent.id),
      enabled: company && canManage,
    })),
  });
  const known =
    company &&
    canManage &&
    grants.length > 0 &&
    grants.every((q) => q.isSuccess);
  const readers = known
    ? list.filter((_, index) => grants[index]?.data?.includes(base.id))
    : [];

  let sentence: string;
  let link: string | null = canManage ? t("Change") : null;
  if (!company) {
    sentence = t(
      "Personal collection: only the agents in your chats use it. No one else on the team sees it.",
    );
    link = null;
  } else if (!known) {
    return null;
  } else if (readers.length === 0) {
    sentence = t(
      "No agent uses this collection. The documents stay stored but are not used in answers.",
    );
    link = t("Choose agents");
  } else if (readers.length === list.length) {
    sentence = t("All team agents use this collection and cite the source.");
  } else if (readers.length <= 3) {
    sentence = t("Only {{names}} use this collection and cite the source.", {
      names: names(
        readers.map((agent) => agent.name),
        i18n.language,
      ),
    });
  } else {
    sentence = t(
      "{{names}} and {{count}} more agents use this collection and cite the source.",
      {
        names: readers
          .slice(0, 3)
          .map((agent) => agent.name)
          .join(", "),
        count: readers.length - 3,
      },
    );
  }

  return (
    <>
      <div
        className="mt-2 flex items-center gap-2 rounded-lg border border-(--border-default) bg-(--bg-sunken) px-3 py-2 max-sm:flex-col max-sm:items-start max-sm:gap-1"
        data-testid="knowledge-who-consults"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <IconRobot
            aria-hidden="true"
            className="size-3.5 shrink-0 text-(--text-muted) max-sm:hidden"
          />
          <span className="min-w-0 flex-1 text-(--text-default) text-[12px] leading-[15px]">
            {sentence}
          </span>
        </span>
        {link ? (
          <button
            className="shrink-0 font-medium text-(--text-strong) text-[12px] underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setChoosing(true)}
            type="button"
          >
            {link}
          </button>
        ) : null}
      </div>
      {choosing ? (
        <ChooseReaders
          base={base}
          current={new Set(readers.map((agent) => agent.id))}
          grants={Object.fromEntries(
            list.map((agent, index) => [agent.id, grants[index]?.data ?? []]),
          )}
          agents={list}
          onClose={() => setChoosing(false)}
        />
      ) : null}
    </>
  );
}

function ChooseReaders({
  agents,
  base,
  current,
  grants,
  onClose,
}: {
  agents: readonly {
    id: string;
    name: string;
    avatarSeed: string;
    avatarImageUrl?: string | null;
  }[];
  base: KnowledgeBase;
  current: ReadonlySet<string>;
  grants: Record<string, readonly string[]>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<ReadonlySet<string>>(current);
  const [saving, setSaving] = useState(false);
  const save = useMutation(setAgentKnowledgeBasesMutationOptions(queryClient));
  const submit = async () => {
    setSaving(true);
    try {
      for (const agent of agents) {
        const had = current.has(agent.id);
        const has = picked.has(agent.id);
        if (had === has) continue;
        const bases = grants[agent.id] ?? [];
        await save.mutateAsync({
          agentId: agent.id,
          baseIds: has
            ? [...bases, base.id]
            : bases.filter((id) => id !== base.id),
        });
      }
      onClose();
    } catch (error) {
      toast.add({
        title:
          error instanceof Error
            ? error.message
            : t("Couldn't save. Try again."),
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("Who uses “{{name}}”", { name: base.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "The agents you tick consult this collection in conversations and cite the source.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex max-h-80 flex-col overflow-y-auto">
            {agents.map((agent) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is the control.
              <label
                className="flex h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-(--bg-hover)"
                key={agent.id}
              >
                <Checkbox
                  aria-label={agent.name}
                  checked={picked.has(agent.id)}
                  onCheckedChange={(checked) => {
                    const next = new Set(picked);
                    if (checked === true) next.add(agent.id);
                    else next.delete(agent.id);
                    setPicked(next);
                  }}
                />
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed}
                  size={20}
                />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {agent.name}
                </span>
              </label>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            {t("Cancel")}
          </Button>
          <Button disabled={saving} onClick={submit} type="button">
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
