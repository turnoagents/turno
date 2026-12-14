import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createFileRoute,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { z } from "zod";
import { HomeAgents } from "@/components/agents/home-agents";
import type { ProviderMark } from "@/components/brand/provider-icons";
import {
  Composer,
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { WorkingNow } from "@/components/channels/working-now";
import {
  BusinessLink,
  useBusinessLink,
} from "@/components/edition/business-link";
import {
  BusinessStrip,
  HomeOpening,
  ReadyPanel,
  TodayPanel,
  useHomeV2Data,
  WaitingPanel,
  WorkingPanel,
} from "@/components/home/home-v2";
import { MobileConversationsHome } from "@/components/home/mobile-conversations-home";
import { usePhonePrimaryActionSlot } from "@/components/layout/phone-primary-action";
import {
  type CelebrationAgent,
  type CelebrationPhone,
  type CelebrationProvider,
  OnboardingCelebration,
} from "@/components/onboarding/celebration";
import { HomeTour } from "@/components/onboarding/home-tour";
import { StartCard } from "@/components/start/start-card";
import { NoAiNote, StartWelcome } from "@/components/start/start-welcome";
import { useStartProgress } from "@/components/start/use-start-progress";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { LoadError } from "@/components/ui/load-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import {
  accountNeedsReconnect,
  type ModelAccount,
} from "@/lib/accounts/catalogue";
import { accountsQueryOptions } from "@/lib/accounts/queries";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  beginPendingStart,
  endPendingStart,
  onFailedStart,
  pendingStartPath,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { channelKeys, channelListQueryOptions } from "@/lib/channels/queries";
import {
  CoworkerRoutingRefusedError,
  routeMessage,
} from "@/lib/channels/route";
import { useStartChannel } from "@/lib/channels/start";
import { editionOf } from "@/lib/edition-guard";
import { appConfig } from "@/lib/generated/application-config";
import { useAiReadiness } from "@/lib/models/readiness";
import { newId } from "@/lib/new-id";
import { celebrateOnboardingMutationOptions } from "@/lib/onboarding/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { useAnyBotSkillCommands } from "@/lib/plugins/skill-commands";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/_app/")({
  /*
   * `ask`: words to start the box with, as Teach a Bot's Try it hands over a task a Bot just learned. Only put in the
   * box: nothing is sent until the person sends it.
   *
   * `connection`: the app those words are about, as the app's page puts it there when a person picks
   * an example. It becomes a chip in the box, which is deleted like any other and said in words on
   * send; nothing is connected or authorized by arriving with it.
   */
  validateSearch: z.object({
    ask: z.string().max(2000).optional(),
    connection: z.string().max(120).optional(),
    /** Set by Settings › First steps to replay the tour; the Home consumes it once. */
    tour: z.literal("1").optional(),
    /** Optional override to show the Home overview on a phone instead of Conversations. */
    view: z.literal("home").optional(),
  }),
  // The edition decides whether there is an Explore section at all, so it is read before the page draws and the
  // composer never moves when it arrives.
  beforeLoad: async ({ context }) => {
    await editionOf(context.queryClient);
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { data: user } = useQuery(currentUserQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const queryClient = useQueryClient();
  /*
   * THE FIRST-RUN CELEBRATION (#504). It opens when the third step of the card is resolved, writes
   * that fact to the server once, and hides the card for the rest of this visit. A reload or
   * another device reads `celebratedAt` and does not repeat it.
   */
  const [celebrating, setCelebrating] = useState<CelebrationPhone | null>(null);
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const celebrationOpened = useRef(false);
  const celebrate = useMutation(
    celebrateOnboardingMutationOptions(queryClient),
  );
  // The home dot means "not read yet": a conversation read a moment ago must lose it when the
  // person comes back here, not when the roster's 30 s freshness happens to expire.
  useEffect(() => {
    const refresh = () =>
      void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
    refresh();
    // A read that was still reaching the server when the page came back would otherwise leave the
    // roster's copy of `lastReadAt` stale and the dot lit. One short second read settles it.
    const timers = [800, 2_500, 5_000].map((delay) =>
      window.setTimeout(refresh, delay),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [queryClient]);
  // The phone's list owns the first screen when three cards fit; a short phone falls back to the
  // page itself (#492), and the numbers and panels continue below the list (#498).
  const [viewportHeight, setViewportHeight] = useState(
    () => window.innerHeight,
  );
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const {
    data: agents,
    isError: failed,
    isFetching: agentsFetching,
    refetch: refetchAgents,
  } = useQuery(agentListQueryOptions());
  const { start, startChosen, startWithFiles, pending } = useStartChannel();
  const router = useRouter();
  const navigate = useNavigate();
  // A start that failed behind its placeholder comes back here: its words in the box, its reason
  // under it, the way a failed send always left them. Taken on mount, and again whenever one fails
  // while this page is open (somebody who came back here before it failed is looking at it).
  const [restored, setRestored] = useState(takeFailedStart);
  // Read once, as the box reads its words once: the words a link handed over (`ask`).
  const ask = useSearch({ strict: false }).ask;
  const [asked] = useState(ask);
  /** Settings › First steps asks for the tour once, then the address is cleaned (#504). */
  const tourRequested = useSearch({ strict: false }).tour;
  const viewRequested = useSearch({ strict: false }).view;
  /*
   * The app the words are about, also read once. The name comes from the catalogue the app's page
   * already read, so the chip says "Google Sheets" rather than its key; until that arrives the key
   * stands in until the catalogue arrives.
   */
  const connection = useSearch({ strict: false }).connection;
  const [connected] = useState(connection);
  const pluginCatalogue = useQuery({
    ...pluginsPageQueryOptions(),
    enabled: connected !== undefined,
  });
  const connectionEntry = connected
    ? pluginCatalogue.data?.catalogue.find((entry) => entry.key === connected)
    : undefined;
  const [restores, setRestores] = useState(0);
  const [error, setError] = useState<string | null>(restored?.error ?? null);
  /*
   * Whether the person has typed in the box since it was last filled. A start that fails while they
   * are writing something else does not overwrite it: it stays stashed, for the next home page.
   */
  const typed = useRef(false);
  useEffect(
    () =>
      onFailedStart(() => {
        if (typed.current) return;
        const failed = takeFailedStart();
        if (!failed) return;
        setRestored(failed);
        setRestores((count) => count + 1);
        setError(failed.error);
      }),
    [],
  );

  /** Default recipient when the composer draft has no mention. */
  /*
   * Every skill any of the person's Bots offers. The Bot is not known until it is chosen with `@` or
   * routed to after sending, so the menu offers them all and sending picks a Bot that has the one
   * used. Without this the box fell back to a placeholder command no Bot has.
   */
  const { commands: skillCommands } = useAnyBotSkillCommands(
    agents?.map((agent) => agent.id) ?? [],
  );
  const fallback = defaultAgentProfile(
    agents,
    agents?.find((agent) => agent.visibility === "public"),
  );

  /*
   * The first-run checklist (#262): until the person has told us about them, chosen agents and
   * connected an AI and their apps, the home opens with the leading agent's welcome and the card.
   * Once every step is done the card is gone and the home is the plain greeting again.
   */
  const { progress: checklist, noAi } = useStartProgress(fallback?.id);
  /*
   * Whether a model can actually run (#560). The checklist's `noAi` reads accounts alone and counts
   * an installation key as no AI; the composer needs the catalogue's own answer.
   */
  const readiness = useAiReadiness();
  /*
   * The first-run onboarding (#809) now connects the AI and picks the agents before the app opens,
   * and ends in the Turno's first conversation (#505). Whoever finished it gets the plain Home: the
   * old checklist card (#262) and its celebration (#504) only remain for an installation that does
   * not track onboarding. A skipped AI is still told by the "no AI account" notice.
   */
  const celebrated =
    onboardingDone ||
    Boolean(user?.onboarding?.celebratedAt) ||
    Boolean(user?.onboarding?.completedAt);
  const guided =
    checklist !== undefined &&
    !checklist.complete &&
    !celebrated &&
    fallback !== undefined;

  const openCelebration = useCallback(
    (choice: CelebrationPhone) => {
      if (celebrationOpened.current) return;
      celebrationOpened.current = true;
      setOnboardingDone(true);
      setCelebrating(choice);
      celebrate.mutate();
    },
    [celebrate],
  );

  /*
   * THE CARD CAN CLOSE WITHOUT THE PHONE (#503). It is optional, so agents + AI finish the
   * checklist and the card unmounts before anyone presses "Maybe later". The celebration belongs
   * to the checklist, not to that button: when the first-run checklist is complete and this person
   * has not seen it, the Home opens it once. A person who finished the checklist on another screen
   * or device gets the same one-time pop-up here.
   */
  useEffect(() => {
    if (!checklist?.complete || celebrated || !fallback) return;
    openCelebration({ kind: "later" });
  }, [checklist?.complete, celebrated, fallback, openCelebration]);

  // Settings › First steps hands the request over as `?tour=1`; it is read once.
  useEffect(() => {
    if (tourRequested !== "1") return;
    setTourOpen(true);
    void navigate({ to: "/", search: {}, replace: true });
  }, [navigate, tourRequested]);

  /**
   * Pick the Bot and make the channel behind the placeholder `pendingId`.
   *
   * A channel is pinned to one coworker for the life of its thread, so the coworker is chosen now,
   * before it is created. An `@` is an explicit choice and is honoured as-is. With no `@`, the
   * message is routed to the coworker it is for; if that routing cannot run, it falls back to the
   * same default the composer used to always use.
   *
   * Runs on after this page has unmounted, which is the point. A failure goes back to the home
   * composer with the words and the reason, and the person is taken there only if they are still
   * looking at the placeholder; otherwise the next home page they open shows it.
   */
  const startBehind = async (pendingId: string, draft: ComposerDraft) => {
    // A `/` skill stays at the start of the words, where the server finds it and gives the Bot its
    // instructions, only if the Bot holds it (server/src/plugins/picked-skill.ts).
    try {
      if (draft.agentId) {
        // Recorded and started as one sequence, shared with `/channel/new`: the person already
        // decided, and the trail has to say so wherever they decided it.
        await startChosen(draft.agentId, draft.text, undefined, pendingId);
        return;
      }
      let agentId: string | undefined;
      try {
        agentId = (await routeMessage(draft.text, undefined, draft.commandIds))
          .agentId;
      } catch (caught) {
        if (
          draft.commandIds.length ||
          caught instanceof CoworkerRoutingRefusedError
        )
          throw caught;
        agentId = fallback?.id;
      }
      if (!agentId)
        throw new Error("There's no agent to send this to. Reload the page.");
      await start(agentId, draft.text, undefined, pendingId);
    } catch (caught) {
      stashFailedStart({
        text: draft.text,
        error:
          caught instanceof Error
            ? caught.message
            : "Couldn't start the conversation. Try again.",
      });
      if (router.state.location.pathname === pendingStartPath(pendingId))
        await navigate({ replace: true, to: "/" });
    } finally {
      endPendingStart(pendingId);
    }
  };

  /**
   * A file picked on the home box, before there is a channel to upload it to. The conversation is
   * created with the default Bot, the file uploaded to it, and the first message carries both, the
   * same way `/channel/new` does it.
   */
  const attachFiles = async (files: File[], text: string, agentId?: string) => {
    const recipient = agentId ?? fallback?.id;
    if (!recipient) {
      setError("There's no agent to send this to. Reload the page.");
      throw new Error("There's no agent to send this to. Reload the page.");
    }
    setError(null);
    try {
      await startWithFiles(recipient, text, files);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn't attach that file. Try again.",
      );
      throw caught;
    }
  };

  const isMobile = useIsMobile();
  const desktop = !isMobile;
  const home = useHomeV2Data();
  /*
   * The phone's Home has no box (Início v2, note 6): a new conversation is the "+" on the top bar,
   * which the frame draws from this slot.
   */
  const setPhoneAction = usePhonePrimaryActionSlot()?.setAction;
  const phoneHome = !desktop && !guided;
  const newConversationLabel = t("New conversation");
  useEffect(() => {
    if (!setPhoneAction || !phoneHome) return;
    setPhoneAction({
      label: newConversationLabel,
      onClick: () => void navigate({ to: "/channel/new" }),
    });
    return () => setPhoneAction(null);
  }, [setPhoneAction, phoneHome, newConversationLabel, navigate]);
  /*
   * The phone's list fills the first screen and scrolls inside it (#492); the numbers and the
   * panels continue below it, so the page itself scrolls after the list (#498). A short screen, or
   * the start card, falls back to one scrolling page.
   */
  const fillList = !desktop && !guided && viewportHeight >= 560;
  const { visible: hasBusinessLink } = useBusinessLink();
  const agentsHere = agents?.length ?? 0;
  /*
   * THE CELEBRATION'S FACTS (#504): the people's agents, the account that answers, and the first
   * name the greeting already knows. The account query only runs while the pop-up is up.
   */
  const celebrationAccounts = useQuery({
    ...accountsQueryOptions("me"),
    enabled: celebrating !== null,
  });
  const celebrationTeam: CelebrationAgent[] = useMemo(
    () =>
      (agents ?? [])
        .filter((agent) => !agent.systemOwned && !agent.hidden)
        .slice(0, 4)
        .map((agent) => ({
          id: agent.id,
          name: agent.name,
          seed: agent.avatarSeed,
          imageUrl: agent.avatarImageUrl,
        })),
    [agents],
  );
  const celebrationNames = useMemo(
    () => celebrationTeam.map((agent) => agent.name),
    [celebrationTeam],
  );
  const closeTour = useCallback(() => setTourOpen(false), []);
  const openTour = useCallback(() => setTourOpen(true), []);
  const onCelebrationOpenChange = useCallback(
    (open: boolean) => {
      if (open) return;
      setCelebrating(null);
      // A write that failed is retried when the person closes it; the retry is idempotent.
      if (celebrate.isError) celebrate.mutate();
    },
    [celebrate],
  );
  const celebrationProvider = providerFor(
    celebrationAccounts.data?.accounts?.find(
      (account) => !accountNeedsReconnect(account),
    ),
  );
  const firstName = user?.name?.trim().split(/\s+/)[0] || null;

  // The first-run page's opening; after the steps the Home opens with `HomeOpening` (Início v2).
  const opening = guided ? (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
      <StartWelcome leader={fallback} />
      <div className="pl-12 max-sm:pl-0">
        <StartCard onResolved={openCelebration} progress={checklist} />
      </div>
    </div>
  ) : null;

  const homeDropArea = useRef<HTMLDivElement>(null);

  const composerBox = (
    <div
      className="flex w-full flex-col items-center"
      onKeyDownCapture={() => {
        typed.current = true;
      }}
      onPasteCapture={() => {
        typed.current = true;
      }}
    >
      {/* A full day has no room for suggestions (Início v2 frame 1); a calm one keeps them. */}
      {guided || !home.hasWaiting ? (
        <StarterSuggestions
          agentId={fallback?.id}
          disabled={pending}
          onSelect={async (message) => {
            if (!fallback) return;
            await startChosen(fallback.id, message);
          }}
        />
      ) : null}
      {connected && pluginCatalogue.isLoading ? (
        <div className="flex w-full justify-center" data-tour="compose">
          <Skeleton className="h-28 w-full max-w-2xl rounded-2xl" />
        </div>
      ) : (
        <div className="flex w-full justify-center" data-tour="compose">
          <Composer
            agents={toAgentOptions(agents)}
            commands={skillCommands}
            dropArea={homeDropArea}
            {...(connected
              ? {
                  initialConnection: {
                    key: connected,
                    name: connectionEntry?.title ?? connected,
                  },
                }
              : {})}
            className={guided ? "w-full max-w-2xl" : "w-full"}
            disabled={!fallback}
            noModel={readiness.missing}
            // Who answers here is the leading agent, who picks the right one: not "the group",
            // which is what the box says when it has several agents and no better word. Said
            // with the leader's own name (an agent can be renamed). A phone shortens it to
            // "Message" either way.
            {...(fallback
              ? {
                  // The "@" says how an agent is called (CEO 14/12): typing it lists the others.
                  recipient: t("Ask @{{name}} anything…", {
                    name: fallback.name,
                  }),
                }
              : {})}
            // The box reads its words once, when it mounts; a start that fails while this page is
            // open is a new box with them in it.
            key={restores}
            onAttachFiles={attachFiles}
            {...(restored
              ? { initialValue: restored.text }
              : asked
                ? { initialValue: asked, autoFocus: true }
                : {})}
            onSubmit={async (draft) => {
              // The conversation opens NOW, as a placeholder showing the message, and the Bot is
              // picked and the channel made behind it; see `pending-start.ts`. Waiting here for
              // both is what kept send looking dead for seconds.
              setError(null);
              const pendingId = newId();
              beginPendingStart(pendingId, {
                text: draft.text,
                agentId: draft.agentId,
              });
              await navigate({
                params: { startId: pendingId },
                to: "/start/$startId",
              });
              void startBehind(pendingId, draft);
            }}
          />
        </div>
      )}
      {guided && noAi ? <NoAiNote /> : null}
      {fallback && guided ? (
        // Said out loud: a message that silently reaches somebody you did not choose is the
        // kind of surprise that costs trust the first time it happens.
        <p className="mt-2 w-full max-w-2xl text-xs text-muted-foreground text-center">
          <Trans
            components={{ code: <code /> }}
            i18nKey="{{product}} picks the right agent. Type <code>@</code> to choose one."
            values={{ product: appConfig.brand.productName }}
          />
        </p>
      ) : null}
      {error ? (
        <p
          className="mt-2 w-full max-w-2xl text-sm text-destructive"
          role="alert"
        >
          {error}
        </p>
      ) : failed && agents === undefined ? (
        // The composer above is `disabled={!fallback}`, and a failed query does not by
        // itself mean `fallback` is undefined: TanStack Query keeps its last good `data`
        // across a failed background refetch, and `!fallback` alone is also true of a query
        // that loaded successfully and genuinely returned zero agents — a case where nobody
        // failed to load anything. `agents === undefined` is the one condition that is only
        // true when the query has never once returned successfully, so this alert can only
        // ever claim a load failure while that is actually what happened.
        <LoadError
          className="mt-2 w-full max-w-2xl"
          message={i18n.t(
            "Couldn't load your agents, so there's no one to send this to.",
          )}
          onRetry={() => void refetchAgents()}
          retrying={agentsFetching}
        />
      ) : null}
    </div>
  );

  /*
   * INÍCIO v2 (Figma 198:54397, approved 05/12): see `home-v2.tsx`. The first-run steps keep the
   * page they had; once the steps are done the Home is the opening, the box and the grid.
   */
  const desktopV2 = (
    <div
      className="@container flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
      data-testid="home-scroll"
      ref={homeDropArea}
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-[1104px] flex-1 flex-col gap-5 px-8 pt-7 pb-6",
          // A full day pins the grid to the window; a calm one sits in the middle (frame 2).
          home.hasWaiting ? "min-h-0" : "justify-center",
          "@max-[860px]:min-h-fit",
        )}
      >
        <HomeOpening
          failed={home.failed}
          ready={home.ready}
          today={home.today}
          user={user}
          waiting={home.waitingCount}
        />
        {composerBox}
        <div
          className={cn(
            "grid gap-4 @max-[860px]:grid-cols-1",
            home.hasWaiting || home.busy
              ? "grid-cols-[minmax(0,1fr)_344px]"
              : "grid-cols-[minmax(0,1fr)_344px] items-start",
            home.hasWaiting && "min-h-0 flex-1 @max-[860px]:flex-none",
          )}
        >
          {/*
            With nothing waiting and nothing ready, "Hoje" and "Trabalhando" take the left column
            rather than leaving it empty beside them (the opening above is left-aligned too).
          */}
          {home.hasWaiting || home.ready.length > 0 ? (
            <>
              <div className="flex min-h-0 flex-col gap-4">
                <WaitingPanel className="min-h-[170px] flex-1 @max-[860px]:max-h-[420px]" />
                <ReadyPanel className="shrink-0" tasks={home.ready} />
              </div>
              <div className="flex min-h-0 flex-col gap-4">
                <TodayPanel
                  className={
                    home.hasWaiting ? "min-h-[150px] shrink" : undefined
                  }
                  items={home.today}
                />
                <WorkingPanel channels={home.channels} className="shrink-0" />
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-col gap-4">
              <WorkingPanel channels={home.channels} className="shrink-0" />
              <TodayPanel items={home.today} />
            </div>
          )}
        </div>
        <BusinessStrip className="[@media(max-height:820px)]:hidden" />
      </div>
    </div>
  );

  const phoneV2 = (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
      data-testid="home-scroll"
    >
      <div className="flex w-full flex-col gap-4 px-4 pt-5 pb-[calc(var(--phone-tab-clear)+16px)]">
        <HomeOpening
          failed={home.failed}
          ready={home.ready}
          today={home.today}
          user={user}
          waiting={home.waitingCount}
        />
        <WaitingPanel phone />
        <TodayPanel items={home.today} />
        <ReadyPanel tasks={home.ready} />
        <WorkingPanel channels={home.channels} />
        <BusinessStrip />
      </div>
    </div>
  );

  return (
    <>
      {desktop && !guided ? (
        desktopV2
      ) : !desktop && !guided ? (
        viewRequested === "home" ? (
          phoneV2
        ) : (
          <MobileConversationsHome />
        )
      ) : desktop ? (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
          data-testid="home-scroll"
        >
          <div className="mx-auto flex w-full max-w-[1224px] flex-col gap-8 px-8 pt-6 pb-12">
            {opening}
            <div className="mx-auto flex w-full max-w-[640px] flex-col items-center">
              {composerBox}
            </div>
            <HomeAgents
              agents={agents ?? []}
              channels={channels.data}
              boxed
              loading={agents === undefined}
            />
            {hasBusinessLink ? (
              <div className="w-full empty:hidden">
                <BusinessLink />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain",
            // The page reaches under the floating bar so the list fills the first screen; the
            // numbers and the panels below start after it, and scroll up with the page (#498).
            fillList &&
              "-mb-[var(--phone-tab-clear)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
          data-testid="home-scroll"
        >
          <div
            className={
              fillList
                ? "flex h-full w-full shrink-0 flex-col items-center overflow-hidden p-4 pb-0"
                : "flex w-full flex-col items-center p-4"
            }
          >
            {opening}
            <div className={guided ? "mt-5 w-full" : "mt-8 w-full"}>
              {composerBox}
            </div>
            <div
              className={
                fillList
                  ? "mt-8 flex min-h-0 w-full flex-1 flex-col"
                  : "mt-8 w-full"
              }
            >
              <HomeAgents
                agents={agents ?? []}
                channels={channels.data}
                fill={fillList}
                loading={agents === undefined}
                footer={
                  fillList && hasBusinessLink && agentsHere > 0 ? (
                    <BusinessLink />
                  ) : undefined
                }
              />
            </div>
          </div>
          {(!fillList || agentsHere === 0) && hasBusinessLink ? (
            <div className="w-full px-4 pb-[calc(var(--phone-tab-clear)+16px)]">
              <BusinessLink />
            </div>
          ) : null}
        </div>
      )}
      {guided ? <WorkingNow channels={channels.data} /> : null}
      <OnboardingCelebration
        agents={celebrationTeam}
        name={firstName}
        onOpenChange={onCelebrationOpenChange}
        onTour={openTour}
        open={celebrating !== null}
        phone={celebrating ?? { kind: "later" }}
        provider={celebrationProvider}
      />
      <HomeTour agents={celebrationNames} onClose={closeTour} open={tourOpen} />
    </>
  );
}

/** The provider's own mark and brand, from the first account that works (#504). */
function providerFor(account: ModelAccount | undefined): CelebrationProvider {
  if (!account) return null;
  const vendor = account.vendor.toLowerCase();
  const known: {
    mark: ProviderMark;
    name: string;
    tone: string;
  } | null =
    vendor.includes("anthropic") || vendor.includes("claude")
      ? {
          mark: "anthropic",
          name: "Claude",
          tone: "text-[#d97757]",
        }
      : vendor.includes("openai") || vendor.includes("chatgpt")
        ? { mark: "openai", name: "OpenAI", tone: "text-foreground" }
        : vendor.includes("google") || vendor.includes("gemini")
          ? { mark: "google", name: "Gemini", tone: "text-[#4285f4]" }
          : null;
  if (!known) return null;
  return known;
}
