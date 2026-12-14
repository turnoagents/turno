import { IconBrain, IconPlus, IconRobot, IconUser } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  MemoryAgentPicker,
  useMemoryAgentChoice,
} from "@/components/memory/agent-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import i18n from "@/i18n";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { appConfig } from "@/lib/generated/application-config";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  type MemoryRecord,
  memoriesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

/**
 * A fact the person tells their Bots directly. It reaches every one of them.
 *
 * The page's one primary verb, so it is a button for `PageShell`'s `action` that opens a dialog,
 * rather than a form standing above the list somebody came to read.
 */
export function RememberFact({
  variant = "ghost",
}: {
  /** The Knowledge bar draws it as its primary verb (Figma 188:328357). */
  variant?: "ghost" | "default" | "outline";
} = {}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  return (
    <>
      <Button
        onClick={() => {
          // Opening starts clean: no draft or failure left from an earlier attempt.
          setContent("");
          remember.reset();
          setOpen(true);
        }}
        size="sm"
        variant={variant}
      >
        {variant === "default" ? null : <IconPlus />}
        {i18n.t("Remember a fact")}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{i18n.t("Remember a fact")}</DialogTitle>
            <DialogDescription>
              {i18n.t("All your agents will know it.")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                remember.mutate(content, {
                  onSuccess: () => {
                    setContent("");
                    setOpen(false);
                  },
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-content`}>
                  {i18n.t("Something you want your agents to know")}
                </FieldLabel>
                <Textarea
                  id={`${formId}-content`}
                  required
                  maxLength={6000}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={i18n.t("I prefer meetings in the morning.")}
                />
              </Field>
            </form>
            {remember.error ? (
              <p role="alert" className="text-destructive text-sm">
                {remember.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setOpen(false)} size="sm" variant="outline">
              {i18n.t("Cancel")}
            </Button>
            <Button
              disabled={remember.isPending || !content.trim()}
              form={formId}
              size="sm"
              type="submit"
            >
              {i18n.t("Remember")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The first page of the list; the rest comes in batches so 542 rows stay quick to open. */
const PAGE_SIZE = 30;

/**
 * Everything the person's Bots remember about them, with who formed each memory. `action` and
 * `description` belong to the section, since the page heading above it is the whole Plugins screen.
 */
export function MemoryList({
  action,
  description,
}: {
  action?: ReactNode;
  description?: ReactNode;
} = {}) {
  const { t } = useTranslation();
  const memories = useQuery(memoriesQueryOptions());
  const agentsQuery = useQuery(agentListQueryOptions());
  const agents = agentsQuery.data ?? [];
  const [storedAgent, chooseAgent] = useMemoryAgentChoice();
  const counts = useMemo(() => {
    const next = new Map<string, number>();
    for (const agent of agents) next.set(agent.id, 0);
    for (const memory of memories.data ?? []) {
      if (memory.formedByAgentId && next.has(memory.formedByAgentId))
        next.set(
          memory.formedByAgentId,
          (next.get(memory.formedByAgentId) ?? 0) + 1,
        );
    }
    return next;
  }, [agents, memories.data]);
  // The main list offers only agents that formed at least one fact; an empty agent adds noise.
  const selectableAgents = agents.filter(
    (agent) => (counts.get(agent.id) ?? 0) > 0,
  );
  const selected =
    storedAgent && selectableAgents.some((agent) => agent.id === storedAgent)
      ? storedAgent
      : null;
  const all = memories.data ?? [];
  const filtered = selected
    ? all.filter((memory) => memory.formedByAgentId === selected)
    : all;
  const [limit, setLimit] = useState(PAGE_SIZE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new agent starts on the first page.
  useEffect(() => setLimit(PAGE_SIZE), [selected]);
  const visible = filtered.slice(0, limit);

  return (
    <PageSection
      action={action}
      description={description}
      title={i18n.t("Your memories")}
    >
      {all.length > 0 ? (
        <div className="mt-4">
          <MemoryAgentPicker
            agents={selectableAgents}
            counts={counts}
            onChange={chooseAgent}
            selected={selected}
            testId="memory-agent-filter"
            totalCount={all.length}
          />
        </div>
      ) : null}
      {memories.isPending ? null : memories.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {memories.error.message}
        </p>
      ) : all.length === 0 ? (
        <PageEmpty icon={IconBrain} title={t("No memories yet")}>
          {t("Add a memory to get started.")}
        </PageEmpty>
      ) : filtered.length === 0 ? (
        <PageEmpty icon={IconBrain} title={t("No memories for this agent")}>
          {t("No memory was formed by this agent.")}
        </PageEmpty>
      ) : (
        <>
          <PageRows>
            {visible.map((memory, index) => (
              <Fragment key={memory.id}>
                {index > 0 ? <Separator /> : null}
                <MemoryRow
                  agent={agents.find(
                    (candidate) => candidate.id === memory.formedByAgentId,
                  )}
                  memory={memory}
                />
              </Fragment>
            ))}
          </PageRows>
          {filtered.length > limit ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs">
                {t("Showing {{shown}} of {{total}}", {
                  shown: visible.length,
                  total: filtered.length,
                })}
              </span>
              <Button
                data-testid="memory-load-more"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Load more")}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </PageSection>
  );
}

/**
 * One memory: the fact itself, then where it came from. Whether Bots use it is a switch; editing
 * its words opens a dialog, and confirming or forgetting it are the buttons beneath.
 */
function MemoryRow({
  agent,
  memory,
}: {
  /** The agent that formed the memory, when it still exists in the roster. */
  agent?: AgentProfile;
  memory: MemoryRecord;
}) {
  const [editing, setEditing] = useState(false);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: {
    content?: string;
    enabled?: boolean;
    reviewState?: "confirmed";
  }) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
  /*
   * THE ORIGIN IS A WORD, NOT A FIELD NAME (#325). The API's `provenance` can be the literal
   * "person", and the row printed it raw beside the state. A Bot-formed fact names the Bot and is
   * "Learned"; a person's raw provenance is "You"; an import keeps its readable source when the
   * server sent one.
   */
  const botName = agent?.name ?? i18n.t("your agent");
  const origin =
    memory.formedBy === "bot"
      ? botName
      : memory.provenance === "person" || memory.provenance === "You"
        ? i18n.t("You")
        : memory.provenance === "import"
          ? i18n.t("Imported")
          : memory.provenance;
  const status = heldByIntelligence
    ? i18n.t("Kept in the back end")
    : !memory.enabled
      ? i18n.t("Turned off")
      : memory.formedBy === "bot"
        ? `${i18n.t("Learned")}${
            memory.reviewState === "unreviewed"
              ? ` · ${i18n.t("needs review")}`
              : ""
          }`
        : memory.reviewState === "unreviewed"
          ? i18n.t("Imported · needs review")
          : i18n.t("Reviewed");
  return (
    <Item data-testid="memory-row" size="sm">
      {memory.formedBy === "bot" && agent ? (
        <ItemMedia className="size-8">
          <AgentFace
            imageUrl={agent.avatarImageUrl}
            name={agent.name}
            seed={agent.avatarSeed ?? agent.id}
            size={24}
          />
        </ItemMedia>
      ) : (
        <ItemMedia variant="icon">
          {memory.formedBy === "bot" ? <IconRobot /> : <IconUser />}
        </ItemMedia>
      )}
      <ItemContent className="max-w-[70ch]">
        <ItemTitle className="line-clamp-none whitespace-pre-wrap">
          {memory.content}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {origin} · {status}
        </ItemDescription>
        {memory.formedBy === "bot" && (
          <ItemDescription className="line-clamp-none">
            {memory.sourceApp === "conversation" ||
            memory.sourceApp === "This conversation"
              ? i18n.t("From this conversation")
              : i18n.t("From {{source}}", {
                  source: /^openbot$/i.test(memory.sourceApp ?? "")
                    ? appConfig.brand.productName
                    : (memory.sourceApp ?? i18n.t("a conversation")),
                })}
            {memory.observedAt
              ? `, ${i18n.t("read {{date}}", {
                  date: new Date(memory.observedAt).toLocaleString(),
                })}`
              : ""}
            {memory.sourceLink && (
              <>
                {" · "}
                <a href={memory.sourceLink} target="_blank" rel="noreferrer">
                  {i18n.t("Open record")}
                </a>
              </>
            )}
          </ItemDescription>
        )}
        {/* A set, so it wraps onto its own line rather than crowding the fact. */}
        <ItemFooter>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                save.reset();
                setEditing(true);
              }}
              size="sm"
              variant="outline"
            >
              {i18n.t("Edit")}
            </Button>
            {memory.reviewState === "unreviewed" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => update({ reviewState: "confirmed" })}
              >
                {i18n.t("Confirm")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={forget.isPending}
              onClick={() => forget.mutate(memory.id)}
            >
              {i18n.t("Forget")}
            </Button>
          </div>
        </ItemFooter>
        {!editing && (save.error || forget.error) && (
          <p role="alert" className="text-destructive text-sm">
            {save.error?.message || forget.error?.message}
          </p>
        )}
      </ItemContent>
      {heldByIntelligence ? null : (
        <ItemActions>
          {/* Binary and immediate: Bots stop or start using it when switched. */}
          <Switch
            aria-label={`Use this memory: ${clip(memory.content)}`}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </ItemActions>
      )}
      {editing ? (
        <EditMemoryDialog
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          error={save.error?.message ?? null}
          saving={save.isPending}
        />
      ) : null}
    </Item>
  );
}

/** A memory's words, cut short enough to name the switch beside them. */
function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The memory's words in a dialog. Saving rewrites them; the server records it as edited. */
export function EditMemoryDialog({
  memory,
  saving,
  error,
  onSave,
  onClose,
}: {
  memory: MemoryRecord;
  saving: boolean;
  error: string | null;
  onSave: (content: string) => void;
  onClose: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const id = useId();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{i18n.t("Edit memory")}</DialogTitle>
          <DialogDescription>{memory.provenance}</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field>
            <FieldLabel className="sr-only" htmlFor={id}>
              {i18n.t("Memory")}
            </FieldLabel>
            <Textarea
              autoFocus
              id={id}
              maxLength={6000}
              onChange={(event) => setContent(event.target.value)}
              rows={5}
              value={content}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            {i18n.t("Cancel")}
          </Button>
          <Button
            disabled={saving || !content.trim()}
            onClick={() => onSave(content)}
            size="sm"
          >
            {i18n.t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
