import type { Message } from "@ag-ui/core";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { BrandMark } from "@/components/brand/brand-mark";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  canSend,
  type Recipient,
  startsGroup,
  toFieldChange,
} from "@/components/channels/compose-state";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import {
  ConversationHeaderEnd,
  IntoConversationHeader,
} from "@/components/channels/conversation-header-slot";
import { ConversationView } from "@/components/channels/conversation-view";
import { seedMessage } from "@/components/channels/transcript-messages";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import {
  hasSeenTurnoWelcome,
  markTurnoWelcomeSeen,
  TurnoFirstMessageCard,
  TurnoOnboardingPills,
  useTurnoWelcome,
} from "@/components/starter-tour/turno-welcome";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentListQueryOptions,
  agentQueryOptions,
} from "@/lib/agents/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { lastUsedAgentId } from "@/lib/channels/recent-agent";
import { useStartChannel } from "@/lib/channels/start";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useDraftModel } from "@/lib/models/run-model";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { searchTextEntry } from "@/lib/search-text";
import { newId } from "../../../../lib/new-id";

/**
 * Creates the conversation on first send. One Bot in the To: field is an ordinary channel; two or
 * more are a group, answering in the order they were picked. The first Bot stays in the URL so
 * profile links and reloads preserve the pending recipient without creating an empty channel.
 */
/** What `GET /api/agents/:id` answers for a Bot this person cannot see. */
const AGENT_NOT_FOUND = "Couldn't find that agent.";

export const Route = createFileRoute("/_authed/_app/channel/new")({
  /*
   * The pending recipient's id, read as text whatever the router parsed it into (`searchText`):
   * search values are JSON-parsed, so a Bot id made of digits would otherwise arrive as a number
   * and the link would open an empty composer instead of the one it names.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; ask?: string } => ({
    ...searchTextEntry("agent", search.agent),
    // Words to start the box with, as first run hands over the request it wrote for a new agent.
    ...(typeof search.ask === "string" && search.ask.length <= 2000
      ? { ask: search.ask }
      : {}),
  }),
  /*
   * Which new conversation this is. Every arrival here that this page did not make itself is a
   * fresh one: the + button (pressed once or many times), a Bot's profile link, Back to an earlier
   * draft. Each is given its own id here, in history state. The page's own navigations (a Bot
   * picked or removed, a Bot made from the picker) carry the id forward, so they keep the draft
   * they belong to.
   *
   * WHY NOT JUST THE URL: the picked Bots and the typed message live in this page, not the URL, and
   * a second visit to the same route does not remount it. Pressing + while a Bot was already picked
   * dropped `?agent=` from the URL but left the Bot in To: and the message in the box, so the screen
   * and the URL disagreed and a reload changed who the message would go to.
   *
   * WHY NOT THE HISTORY ENTRY'S OWN KEY: the router makes no history entry for a navigation to the
   * location it is already on. A second press of + on an untouched new conversation was exactly
   * that, so nothing remounted, and the first press had already closed the To: picker as a click
   * outside it and left focus on +. An arrival without an id is now always a different location
   * from one with an id, so every press is a new entry and a fresh page.
   *
   * WHY CONTEXT AND NOT THE LOCATION: the router publishes a new location before the route's search
   * catches up, so a page keyed on the location remounted once with the new key and the old
   * `?agent=`, and handed the caret to the composer. Context commits with the search.
   */
  beforeLoad: ({ location }) => {
    const composition = location.state.newConversation;
    if (!composition) {
      throw redirect({
        replace: true,
        search: location.search,
        state: ownedBy(newId()),
        to: "/channel/new",
      });
    }
    return { composition };
  },
  component: RouteComponent,
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set by `/channel/new` on its own navigations: which new conversation they belong to. */
    newConversation?: string;
  }
}

/** History state marking a navigation as this page's own. */
function ownedBy(composition: string) {
  return { newConversation: composition };
}

function RouteComponent() {
  const { composition } = Route.useRouteContext();
  return <NewConversation composition={composition} key={composition} />;
}

function NewConversation({ composition }: { composition: string }) {
  const { t } = useTranslation();
  const { agent, ask } = Route.useSearch();
  // Read once, as the box reads its words once when it mounts.
  const [asked] = useState(ask);
  const queryClient = useQueryClient();
  const [creatingBot, setCreatingBot] = useState(false);
  const [pickerOpen, setPickerOpen] = useState<boolean | undefined>(undefined);
  const navigate = Route.useNavigate();
  const { startChosen, startGroup, startWithFiles, pending } =
    useStartChannel();
  const { data: profiles, isError: rosterError } = useQuery(
    agentListQueryOptions(),
  );
  /*
   * The roster a new conversation opens on. "Last used" is read from the same conversation list
   * the sidebar draws, so opening + twice in a row remembers the Bot the person just wrote to;
   * somebody with no history gets the roster's own default.
   */
  const channels = useInfiniteQuery({
    ...channelListQueryOptions(),
    // A link that already names its Bot needs no history to choose one.
    enabled: !agent,
  });

  const [error, setError] = useState<string | null>(null);
  /** Enter or Send was pressed with nobody in To:. Said until a Bot is chosen. */
  const [askedForBot, setAskedForBot] = useState(false);
  const pickerInput = useRef<HTMLInputElement>(null);
  // Optimistic seed shown before the first channel record exists.
  const [sent, setSent] = useState<Message | null>(null);

  // Stale or private `?agent=` values are ignored because the roster is permission-filtered.
  const listed = profiles?.find((profile) => profile.id === agent);
  /**
   * Hidden coworkers are omitted from the roster but may still be valid recipients from a profile
   * link, so fetch the URL-selected coworker when it is absent from the visible list.
   */
  const {
    data: fetched,
    isError: detailError,
    error: detailFailure,
    isPending: detailPending,
  } = useQuery({
    ...agentQueryOptions(agent ?? ""),
    enabled: Boolean(agent) && profiles !== undefined && !listed,
    retry: false,
  });
  /*
   * The URL names a recipient up front (a Bot's own Message link). Without one, the conversation
   * starts with the Bot the person used last, or the roster's default when they have no history.
   * The picker stays right there in To:, so that choice is visible and can be changed before the
   * first word — a fresh page that asked "who is this for?" before taking any words was the dead
   * end this replaced.
   *
   * FOUND ON WINDOWS: a message typed with nobody in To: once went nowhere. Removing every Bot is
   * still allowed, and then the picker opens and Send says "Choose a Bot first." with the words
   * kept.
   */
  const remembered = profiles?.find(
    (profile) => profile.id === lastUsedAgentId(channels.data),
  );
  const defaultAgent = remembered ?? defaultAgentProfile(profiles);
  const chosen =
    listed ??
    (fetched?.id === agent ? fetched : undefined) ??
    (agent ? undefined : defaultAgent);
  /** What a new conversation opens with, once; a Bot the person removes is not put back. */
  const openingAgentId = agent ? undefined : defaultAgent?.id;
  const needsUrlAgentDetail =
    Boolean(agent) && profiles !== undefined && !listed;
  const waitingForUrlAgent =
    needsUrlAgentDetail && detailPending && !detailError;
  const urlAgentDetailFailed = needsUrlAgentDetail && detailError && !fetched;
  const loadError =
    rosterError && profiles === undefined
      ? "Couldn't load your agents. Reload the page."
      : urlAgentDetailFailed
        ? /*
           * The server's 404 sentence (agents/routes.ts `mapStoreError`) means this person cannot see
           * the Bot: a shared Team Bot link lands here once it is unpublished or undescribed. Any
           * other failure is a load that can be retried, and says so.
           */
          detailFailure?.message === AGENT_NOT_FOUND
          ? "This agent isn't available to you. It may be unpublished or not shared with you."
          : "Couldn't load that agent. Reload the page."
        : null;
  /** Bots picked in the To: field, in the order they will answer; the URL's Bot until one is picked. */
  const [picked, setPicked] = useState<AgentProfile[] | null>(null);
  /*
   * The opening Bot is written into the URL once the choice is known, so a reload keeps it, the
   * skin's coworker home names it, and Back returns to the same conversation. The page's own
   * navigations carry the composition id, so this is not mistaken for a fresh + press.
   *
   * `picked === null` is the guard that keeps a removed Bot removed: choosing nobody is a pick too.
   */
  useEffect(() => {
    if (!openingAgentId || picked !== null || channels.isPending) return;
    void navigate({
      replace: true,
      search: { agent: openingAgentId },
      state: ownedBy(composition),
    });
  }, [openingAgentId, picked, channels.isPending, navigate, composition]);
  const selected = picked ?? (chosen ? [chosen] : []);
  const anchor = useComboboxAnchor();
  const recipients: Recipient[] = selected.map((profile) => ({
    id: profile.id,
    name: profile.name,
  }));
  const group = startsGroup(recipients);
  /*
   * A model can be picked before the first message when the conversation is with one Bot that runs
   * on OpenBot's own model. The pick is saved with the conversation, before the message runs.
   */
  const pickable =
    !group && selected.length === 1 && selected[0]?.runsOnOpenBotModel === true;
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: pickable,
  });
  /*
   * THE MODEL THE BOT RUNS ON (#544). A new conversation starts on the agent's saved model and
   * account, not on the catalogue default; the detail is where the server publishes that pick.
   */
  const selectedAgent = useQuery({
    ...agentQueryOptions(pickable ? (selected[0]?.id ?? "") : ""),
    enabled: pickable,
  });
  const draftModel = useDraftModel(
    pickable ? models.data : undefined,
    selectedAgent.data?.model ?? null,
  );
  // A group's first message goes to all of its Bots, so no one Bot's commands are offered.
  const skillCommands = useSkillCommands(
    group ? "" : (recipients[0]?.id ?? ""),
  );
  // The installation's own agent, by its marker: each package gives it its own id. A person's own
  // agent can hold the marker too (it leads their Home), and it never speaks as the Turno.
  const isTurnoSolo =
    !group &&
    ((selected[0]?.guide === true && selected[0].systemOwned) ||
      selected[0]?.id === "personal-assistant");
  const turnoWelcome = useTurnoWelcome(isTurnoSolo && !sent);
  const [welcomeAlreadySeen] = useState(() =>
    hasSeenTurnoWelcome(turnoWelcome.userId),
  );
  const showTurnoWelcome =
    isTurnoSolo &&
    !sent &&
    !welcomeAlreadySeen &&
    !hasSeenTurnoWelcome(turnoWelcome.userId);

  const attachFiles = async (files: File[], text: string) => {
    const recipient = recipients[0];
    if (!recipient) {
      setAskedForBot(true);
      setPickerOpen(true);
      pickerInput.current?.focus();
      throw new Error(t("Choose an agent first."));
    }
    if (group) {
      setError(
        t("Attachments are available in a conversation with one agent."),
      );
      throw new Error(
        t("Attachments are available in a conversation with one agent."),
      );
    }
    setError(null);
    try {
      await startWithFiles(recipient.id, text, files, draftModel.requested);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t("Couldn't attach that file. Try again."),
      );
      throw caught;
    }
  };

  const submit = async (draft: ComposerDraft) => {
    const recipient = recipients[0];
    if (!recipient || !canSend(recipients, draft.text)) return;
    if (group) {
      setError(null);
      try {
        // An `@` addresses one Bot, as it does in every later message of the group.
        await startGroup(
          recipients.map((entry) => entry.id),
          draft.text,
          draft.agentId,
        );
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Couldn't start the group. Try again.",
        );
        throw caught;
      }
      return;
    }

    setError(null);
    if (isTurnoSolo) markTurnoWelcomeSeen(turnoWelcome.userId);
    setSent(seedMessage(draft.text, newId()));

    try {
      // Recorded, then started: a coworker picked here is as much a choice as an `@` on the
      // home screen, and the trail has to say so for both.
      // A `/` skill stays at the start of the words, where the server finds it, as it does for
      // every later message.
      await startChosen(recipient.id, draft.text, draftModel.requested);
    } catch (caught) {
      // Preserve the unsent draft when channel creation fails.
      setSent(null);
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn't start the conversation. Try again.",
      );
      throw caught;
    }
  };

  /*
   * A fresh conversation waits for the history that decides who it opens with, so it never draws
   * one Bot and replaces it with another a beat later. A link that names its Bot needs no history.
   */
  if (profiles === undefined && !rosterError) return null;
  if (!agent && channels.isPending) return null;

  return (
    <div className="flex h-full flex-col">
      {/*
       * THE PAGE'S TITLE, for a screen reader and for the axe rule (Prisma, #133).
       *
       * This screen draws no visible heading: the To: field is the title a sighted person reads, and
       * a second, larger line above it would be furniture. But a page with no `h1` at all is a page a
       * screen reader cannot name and cannot jump to, which is what `page-has-heading-one` reports
       * (4 nodes: 1440 and 390, light and dark). The heading is therefore present and not drawn, in
       * the same way the browser screen carries its own (`browser-screen.tsx`).
       *
       * It says "New conversation" and not the Bot's name: this conversation has no Bot yet — To:
       * may still be empty, or hold several for a group — and the conversation that is created gets
       * the Bot's name as its own title from `ConversationIntro`.
       */}
      <h1 className="sr-only">{t("New conversation")}</h1>
      <div
        className="h-12 border-b border-border sticky top-0 flex flex-row px-2 items-center"
        data-new-conversation=""
        data-slot="conversation-header"
      >
        <SidebarToggle className="mr-1" />
        <span className="text-sm text-muted-foreground">{t("To:")}</span>
        <Combobox
          // Do not auto-open when a recipient is already chosen; the field is already answered.
          open={
            pickerOpen ??
            (selected.length === 0 && !loadError && !waitingForUrlAgent)
          }
          onOpenChange={setPickerOpen}
          autoHighlight
          multiple
          items={profiles ?? []}
          isItemEqualToValue={(item: AgentProfile, value: AgentProfile) =>
            item.id === value.id
          }
          itemToStringLabel={(item: AgentProfile) => item.name}
          itemToStringValue={(item: AgentProfile) => item.id}
          onValueChange={(next: AgentProfile[], details) => {
            const kept = toFieldChange(selected, next, details.reason);
            setPicked(kept);
            setAskedForBot(false);
            // Removing the last Bot asks the question again: the field cannot stay empty silently.
            if (kept.length === 0) setPickerOpen(true);
            // The first Bot stays in the URL so a reload keeps the conversation's recipient; the
            // rest of a group lives in the page. Not a separate navigation history entry.
            void navigate({
              replace: true,
              search: kept[0] ? { agent: kept[0].id } : {},
              state: ownedBy(composition),
            });
          }}
          value={selected}
        >
          <ComboboxChips
            ref={anchor}
            className="flex-1 border-none bg-transparent! focus-within:ring-0 dark:bg-transparent!"
          >
            {selected.map((profile) => (
              <ComboboxChip
                className="h-7! gap-1.5 pl-1"
                key={profile.id}
                removeLabel={t("Remove {{name}}", { name: profile.name })}
              >
                <ChannelAvatar participantIds={[profile.id]} size={24} />
                {profile.name}
              </ComboboxChip>
            ))}
            <ComboboxChipsInput
              ref={pickerInput}
              // The popup opening is not enough on its own: typing filters through this input, so
              // the caret starts here whenever the recipient question is still open. A recipient
              // already chosen means the composer takes focus instead.
              autoFocus={selected.length === 0}
              placeholder={
                selected.length
                  ? t("Add another agent for a group…")
                  : t("Choose an agent…")
              }
            />
          </ComboboxChips>
          {/* Allow max-w to constrain the popup even though its anchor is full-width. */}
          <ComboboxContent
            anchor={anchor}
            className="flex min-w-0 max-w-lg flex-col"
            sideOffset={12}
          >
            <div className="shrink-0 border-b p-1">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setPickerOpen(false);
                  setCreatingBot(true);
                }}
              >
                {/* O logo desta instalação, como no alto do formulário de Novo agente. */}
                <BrandMark size={24} />
                <span className="font-medium">{t("New agent")}</span>
                <span className="text-muted-foreground">
                  {t("Create a new agent")}
                </span>
              </button>
            </div>
            <ComboboxEmpty>{t("No agents found.")}</ComboboxEmpty>
            <ComboboxList className="min-h-0">
              {(item: AgentProfile) => (
                <ComboboxItem key={item.id} value={item} className="h-10">
                  <ChannelAvatar participantIds={[item.id]} size={24} />
                  {item.name}
                  <span className="truncate text-muted-foreground ml-1">
                    {item.title}
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        {/*
         * The model at the right end of the top bar, as in a conversation (CEO, 13/11): never beside
         * Send. Picked before the first message and saved with the conversation it starts. A skin
         * whose frame draws its own top bar takes it there instead.
         */}
        <ConversationHeaderEnd className="ml-1 flex shrink-0 items-center empty:hidden" />
      </div>
      <IntoConversationHeader>
        <ModelPicker
          catalogue={pickable ? models.data : undefined}
          onChange={draftModel.choose}
          onConnect={() => void navigate({ to: "/settings/ai" })}
          value={draftModel.value}
        />
      </IntoConversationHeader>
      <NewBotSheet
        open={creatingBot}
        onClose={() => setCreatingBot(false)}
        onCreated={(agentId) => {
          setCreatingBot(false);
          void queryClient
            .fetchQuery(agentQueryOptions(agentId))
            .then((profile) => {
              setPicked((current) => {
                const existing = current ?? selected;
                return existing.some((bot) => bot.id === profile.id)
                  ? existing
                  : [...existing, profile];
              });
              if (selected.length === 0)
                void navigate({
                  replace: true,
                  search: { agent: agentId },
                  state: ownedBy(composition),
                });
            })
            .catch(() => {
              setError(
                "Your agent was created, but could not be selected. Choose it from the recipient list.",
              );
            });
        }}
      />
      <ConversationView
        /*
         * `@` offers the Bots in To:. The conversation does not exist until the first message is
         * sent, so the people it is with are the ones picked here, and a first message can address
         * one of them as every later one can.
         */
        agents={toAgentOptions(selected)}
        // Choosing a coworker answers the "To:" field, so the message is what remains: the caret
        // lands in the composer the moment a recipient exists, whether picked here or in the URL.
        // Not before: an empty To: keeps the caret, even though the composer below takes words.
        autoFocus={recipients.length > 0}
        {...(asked ? { initialValue: asked } : {})}
        // Commands must be loaded before the first channel message is sent.
        commands={skillCommands}
        disabled={Boolean(loadError) || waitingForUrlAgent}
        onAttachFiles={attachFiles}
        /*
         * WRITING FIRST IS FINE; SENDING WAITS FOR A BOT. The composer used to be disabled until To:
         * had somebody in it, and a disabled composer is a dead end: it took a paste but no typing,
         * no caret, and an Enter that went nowhere with nothing said. Now it takes words as home's
         * does, and Enter or Send with nobody chosen opens To: and says why. The words stay put, and
         * the caret comes back to them once a Bot is picked.
         */
        {...(recipients.length === 0
          ? {
              onSendHeld: () => {
                setAskedForBot(true);
                setPickerOpen(true);
                pickerInput.current?.focus();
              },
            }
          : {})}
        welcome={
          showTurnoWelcome ? (
            <TurnoFirstMessageCard
              about={turnoWelcome.about}
              activeReply={turnoWelcome.activeReply}
              connectedApps={turnoWelcome.connectedApps}
              onConnectApp={turnoWelcome.openConnect}
              unconnectedApps={turnoWelcome.unconnectedApps}
            />
          ) : undefined
        }
        messages={sent ? [sent] : []}
        starterSuggestions={
          !group && !sent ? (
            showTurnoWelcome ? (
              // The pills step aside once one is answered, as the approved frames show (v4).
              turnoWelcome.activeReply ? null : (
                <TurnoOnboardingPills
                  disabled={pending || Boolean(loadError) || waitingForUrlAgent}
                  onSelectPill={turnoWelcome.selectPill}
                />
              )
            ) : (
              <StarterSuggestions
                agentId={recipients[0]?.id}
                disabled={pending || Boolean(loadError) || waitingForUrlAgent}
                onSelect={(text) =>
                  submit({
                    text,
                    commandIds: [],
                    connectionKeys: [],
                    attachments: [],
                    agentId: recipients[0]?.id ?? null,
                    isEmpty: false,
                  })
                }
              />
            )
          ) : undefined
        }
        notice={
          loadError || error ? (
            <p className="px-3.5 pb-2 text-sm text-destructive" role="alert">
              {loadError ?? error}
            </p>
          ) : askedForBot && recipients.length === 0 ? (
            <p
              className="px-3.5 pb-2 text-sm text-muted-foreground"
              role="status"
            >
              Choose an agent first.
            </p>
          ) : null
        }
        onSubmit={submit}
        pending={pending}
      />
      {turnoWelcome.connectDialog}
    </div>
  );
}
