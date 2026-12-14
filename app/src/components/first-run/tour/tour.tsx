import { IconCheck, IconPlus, IconSearch, IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AddFlow } from "@/components/accounts/add-flow";
import { ProviderPicker } from "@/components/accounts/provider-picker";
import { ConnectWithAgentsDialog } from "@/components/connections/connect-with-agents-dialog";
import { IosInstallSteps } from "@/components/layout/install-steps";
import { BrandMark } from "@/components/marks/brand-mark";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  type AccountProvider,
  brandName,
  canSubscribe,
  usable,
} from "@/lib/accounts/catalogue";
import {
  accountKeys,
  accountProvidersQueryOptions,
  accountsQueryOptions,
} from "@/lib/accounts/queries";
import {
  type ApprovalMode,
  approvalInboxOptions,
  approvalMode,
  approvalPreferencesMutationOptions,
  modeWithinCap,
} from "@/lib/approvals";
import { deviceHere } from "@/lib/device";
import { TOUR_STEPS, type TourStep } from "@/lib/first-run/areas";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import { modelKeys } from "@/lib/models/queries";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { addCuratedServerMutationOptions } from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import { AboutYouStep } from "./about-step";
import {
  AlertsScene,
  AppsScene,
  DataScene,
  type ModelChoice,
  type ModelRowState,
  ModelsScene,
  type StarterApp,
  starterApps,
  TasksScene,
  TeamClockScene,
} from "./scenes";
import {
  TourActions,
  TourLater,
  TourLink,
  TourPrimary,
  TourShell,
} from "./tour-shell";

/** Sign-in is the first dash; the tour screens follow up through About you (#809, #505). */
const DASHES = 8;
const DASH_OF: Record<TourStep, number> = {
  team: 1,
  data: 2,
  models: 3,
  tasks: 4,
  apps: 5,
  alerts: 6,
  about: 7,
};

/** The vendor each featured row signs in to, as the server's provider list names it. */
const VENDOR: Record<Exclude<ModelChoice, "other">, string> = {
  claude: "anthropic",
  chatgpt: "openai",
  gemini: "gemini",
};

/** Apps whose connection is a page of its own, not the Connect window. */
const OWN_PAGE = new Set(["routines", "email-app-password"]);

/**
 * The tour that opens first run (#809). Seven screens after sign-in: the team that keeps going,
 * where the data stays (with the real approval mode), the AI account, a task start to finish, the
 * apps, the alerts, and "All set". The route owns the address and the saved step; this owns the
 * screens. Every real action here is the app's own flow: `AddFlow` for the AI, the Connect window
 * for the apps, the system's permission for alerts — never a second copy of any of them.
 */
export function Tour({
  step,
  onStep,
  onDone,
  leaving = false,
  leaveError = false,
}: {
  step: TourStep;
  onStep: (step: TourStep) => void;
  /** "Open Turno": on to Turno's conversation, or into the app. */
  onDone: () => void;
  leaving?: boolean;
  leaveError?: boolean;
}) {
  const at = TOUR_STEPS.indexOf(step);
  const next = () =>
    onStep(TOUR_STEPS[Math.min(at + 1, TOUR_STEPS.length - 1)]);
  const back =
    at > 0 ? () => onStep(TOUR_STEPS[Math.max(at - 1, 0)]) : undefined;
  const common = { index: DASH_OF[step], total: DASHES, onBack: back };

  if (step === "team") return <TeamStep {...common} onNext={next} />;
  if (step === "data") return <DataStep {...common} onNext={next} />;
  if (step === "models") return <ModelsStep {...common} onNext={next} />;
  if (step === "tasks") return <TasksStep {...common} onNext={next} />;
  if (step === "apps") return <AppsStep {...common} onNext={next} />;
  if (step === "alerts") return <AlertsStep {...common} onNext={next} />;
  return (
    <AboutYouStep
      {...common}
      leaveError={leaveError}
      leaving={leaving}
      onDone={onDone}
    />
  );
}

type StepProps = {
  index: number;
  total: number;
  onBack?: () => void;
  onNext: () => void;
};

function TeamStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  return (
    <TourShell
      {...shell}
      actions={
        <TourPrimary onClick={onNext}>
          {t("Continue (tour)", { defaultValue: "Continue" })}
        </TourPrimary>
      }
      fine={t("You set each agent's hours and limits in Settings › Agents.")}
      lede={t(
        "Mornings, nights or weekends: each agent looks after its own area and only calls you when it needs approval.",
      )}
      scene={<TeamClockScene />}
      stepKey="team"
      title={t("Your team keeps going when you stop.")}
    />
  );
}

function DataStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const inbox = useQuery(approvalInboxOptions());
  const save = useMutation(approvalPreferencesMutationOptions(queryClient));
  const saved = approvalMode(inbox.data);
  // The person's own answer is drawn from the moment they press it until the write fails; a failed
  // write falls back to what the server still has.
  const mode: ApprovalMode =
    (save.isPending || save.isSuccess) && save.variables?.mode
      ? save.variables.mode
      : saved;
  const cap = inbox.data?.team?.modeCap;
  return (
    <TourShell
      {...shell}
      actions={
        <TourPrimary onClick={onNext}>
          {t("Continue (tour)", { defaultValue: "Continue" })}
        </TourPrimary>
      }
      fine={t("See the Privacy Policy for how Turno handles personal data.")}
      lede={t(
        "Everything runs on your computer or your server. You decide what each agent can see and do.",
      )}
      scene={
        <DataScene
          capped={(candidate) => modeWithinCap(candidate, cap) !== candidate}
          failed={save.isError}
          mode={mode}
          onMode={(chosen) => {
            if (chosen !== mode) save.mutate({ mode: chosen });
          }}
          saving={save.isPending}
        />
      }
      stepKey="data"
      title={t("Your data stays with you.")}
    />
  );
}

type Signing =
  | { kind: "list" }
  | { kind: "pick-other" }
  | { kind: "flow"; provider: AccountProvider; choice: ModelChoice }
  | {
      kind: "connected";
      provider: AccountProvider;
      choice: ModelChoice;
      label: string;
    };

function ModelsStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const providers = useQuery(accountProvidersQueryOptions("me"));
  const accounts = useQuery(accountsQueryOptions("me"));
  const [selected, setSelected] = useState<ModelChoice>("claude");
  const [signing, setSigning] = useState<Signing>({ kind: "list" });

  const list = providers.data ?? [];
  const providerFor = (choice: ModelChoice) =>
    choice === "other"
      ? undefined
      : list.find((item) => item.vendor === VENDOR[choice] && usable(item));

  // Accounts already there light their row: a person who connected before sees it done.
  const states: Partial<Record<ModelChoice, ModelRowState>> = {};
  const connectedAs: Partial<Record<ModelChoice, string>> = {};
  for (const account of accounts.data?.accounts ?? []) {
    const choice = (Object.entries(VENDOR).find(
      ([, vendor]) => vendor === account.vendor,
    )?.[0] ?? "other") as ModelChoice;
    states[choice] = "connected";
    connectedAs[choice] = t("Connected · {{label}}", {
      label: account.accountIdentifier ?? account.label,
    });
  }
  if (signing.kind === "flow") states[signing.choice] = "waiting";
  if (signing.kind === "connected") {
    states[signing.choice] = "connected";
    connectedAs[signing.choice] = t("Connected · {{label}}", {
      label: signing.label,
    });
  }

  const others = list.filter(
    (item) => usable(item) && !Object.values(VENDOR).includes(item.vendor),
  );
  const chosenProvider = providerFor(selected);
  const chosenName =
    selected === "other"
      ? t("another provider")
      : chosenProvider
        ? brandName(chosenProvider, t)
        : { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini" }[selected];
  const providersFailed = providers.isError;
  const unavailable =
    !providersFailed &&
    !providers.isPending &&
    selected !== "other" &&
    !chosenProvider;
  const anyConnected = Object.values(states).includes("connected");

  const start = () => {
    if (selected === "other") {
      setSigning({ kind: "pick-other" });
      return;
    }
    if (!chosenProvider) return;
    setSigning({ kind: "flow", provider: chosenProvider, choice: selected });
  };

  const scene = (
    <ModelsScene
      connectedAs={connectedAs}
      locked={signing.kind === "flow"}
      onSelect={(choice) => {
        setSelected(choice);
        // "Another provider" is a question of its own, so the row opens it at once.
        setSigning({ kind: choice === "other" ? "pick-other" : "list" });
      }}
      selected={selected}
      states={states}
    />
  );
  const fine = t(
    "Without an AI account, Turno still opens and shows a notice until you connect one.",
  );

  if (signing.kind === "flow" || signing.kind === "pick-other") {
    return (
      <TourShell
        {...shell}
        // Back leaves the sign-in for the list it was opened from, not for the step before.
        onBack={() => setSigning({ kind: "list" })}
        actions={null}
        body={
          signing.kind === "pick-other" ? (
            <div>
              <h1 className="mb-3 text-[30px] leading-[36px] font-semibold lg:text-[42px] lg:leading-[48px]">
                {t("Which provider?")}
              </h1>
              {others.length > 0 ? (
                <ProviderPicker
                  onPick={(provider) =>
                    setSigning({ kind: "flow", provider, choice: "other" })
                  }
                  onSkip={() => setSigning({ kind: "list" })}
                  providers={others}
                  skipLabel={t("Cancel")}
                />
              ) : (
                <>
                  <p
                    className="text-[15px] leading-[23px] text-(--tour-muted)"
                    role="status"
                  >
                    {providers.isFetching
                      ? t("Loading providers…")
                      : providersFailed
                        ? t("Couldn't load AI providers right now.")
                        : t("No other provider is available on this server.")}
                  </p>
                  <div className="mt-5">
                    {providersFailed && !providers.isFetching ? (
                      <TourPrimary onClick={() => void providers.refetch()}>
                        {t("Try again")}
                      </TourPrimary>
                    ) : null}
                    <TourLink onClick={() => setSigning({ kind: "list" })}>
                      {t("Cancel")}
                    </TourLink>
                  </div>
                </>
              )}
            </div>
          ) : (
            <AddFlow
              heading={(text) => (
                <h1 className="mb-3 text-[30px] leading-[36px] font-semibold text-balance lg:text-[42px] lg:leading-[48px]">
                  {text}
                </h1>
              )}
              initialMode={canSubscribe(signing.provider) ? "plan" : undefined}
              key={signing.provider.vendor}
              onAdded={(label) => {
                void queryClient.invalidateQueries({ queryKey: modelKeys.all });
                void queryClient.invalidateQueries({
                  queryKey: accountKeys.all,
                });
                void queryClient.invalidateQueries({ queryKey: ["first-run"] });
                setSigning({
                  kind: "connected",
                  provider: signing.provider,
                  choice: signing.choice,
                  label,
                });
              }}
              onBack={() => setSigning({ kind: "list" })}
              provider={signing.provider}
              scope="me"
            />
          )
        }
        bodyKey={
          signing.kind === "flow" ? signing.provider.vendor : "pick-other"
        }
        fine={fine}
        lede=""
        scene={scene}
        stepKey="models"
        title=""
      />
    );
  }

  if (signing.kind === "connected") {
    const name = brandName(signing.provider, t);
    return (
      <TourShell
        {...shell}
        actions={<TourPrimary onClick={onNext}>{t("Continue")}</TourPrimary>}
        fine={fine}
        lede={t(
          "The team can start now. To add another account, pick it from the list or later in Settings.",
        )}
        scene={scene}
        stepKey="models-connected"
        title={t("{{name}} connected.", { name })}
      />
    );
  }

  return (
    <TourShell
      {...shell}
      actions={
        <TourActions>
          {anyConnected && states[selected] === "connected" ? (
            <TourPrimary onClick={onNext}>{t("Continue")}</TourPrimary>
          ) : (
            <TourPrimary
              disabled={
                selected !== "other" &&
                (providers.isPending || providersFailed || unavailable)
              }
              onClick={start}
            >
              {selected !== "other" ? (
                <ButtonMark
                  id={
                    { claude: "claude", chatgpt: "openai", gemini: "gemini" }[
                      selected
                    ]
                  }
                  name={chosenName}
                />
              ) : null}
              {selected === "other"
                ? t("Choose the provider")
                : t("Connect {{name}} (tour)", {
                    defaultValue: "Connect {{name}}",
                    name: chosenName,
                  })}
            </TourPrimary>
          )}
          <TourLink onClick={onNext}>
            {anyConnected ? t("Continue") : t("Not now")}
          </TourLink>
          <TourLater>
            {t("You can set this up later too, in Settings.")}
          </TourLater>
          {providersFailed ? (
            <p className="mt-2 text-xs text-(--tour-muted)" role="status">
              {t("Couldn't load AI providers right now.")}{" "}
              <button
                className="font-medium text-(--tour-ink) underline underline-offset-2"
                onClick={() => void providers.refetch()}
                type="button"
              >
                {t("Try again")}
              </button>
            </p>
          ) : unavailable ? (
            <p className="mt-2 text-xs text-(--tour-muted)">
              {t(
                "This server doesn't offer {{name}} yet. Pick another, or connect it later in Settings.",
                { name: chosenName },
              )}
            </p>
          ) : null}
        </TourActions>
      }
      fine={fine}
      lede={t(
        "Agents think with the subscription you already pay for. Turno charges nothing extra for it.",
      )}
      scene={scene}
      stepKey="models"
      title={t("Connect your AI account.")}
    />
  );
}

function TasksStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  return (
    <TourShell
      {...shell}
      actions={
        <TourPrimary onClick={onNext}>
          {t("Continue (tour)", { defaultValue: "Continue" })}
        </TourPrimary>
      }
      fine={t(
        "Sending, paying and posting through apps wait for your yes. Every step is kept in “See the work”.",
      )}
      lede={t(
        "Ask once. The agent splits the work into steps, uses your apps and calls you when it's time to approve.",
      )}
      scene={<TasksScene />}
      stepKey="tasks"
      title={t("Tasks done start to finish.")}
    />
  );
}

function AppsStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const identityProviders = useQuery(identityProvidersQueryOptions());
  const linkedAccounts = useQuery(linkedAccountsQueryOptions());
  const add = useMutation(addCuratedServerMutationOptions(queryClient));
  const [connecting, setConnecting] = useState<StarterApp | null>(null);
  const [showAllApps, setShowAllApps] = useState(false);
  const [appQuery, setAppQuery] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const personal = personalConnections(connections.data?.connections ?? []);
  const connected = new Set(
    personal.filter((row) => !row.revoked).map((row) => row.serverId),
  );
  const needsReconnect = new Set(
    personal.filter((row) => row.revoked === true).map((row) => row.serverId),
  );
  const accountByApp = new Map<string, string>();
  for (const row of personal) {
    if (!row.revoked && row.accountEmail) {
      accountByApp.set(row.serverId, row.accountEmail);
    }
  }
  const githubLink = (linkedAccounts.data ?? []).find(
    (account) => account.provider === "github",
  );
  if (githubLink) {
    if (githubLink.status === "needs_reconnect") {
      needsReconnect.add("github-mcp");
    } else {
      connected.add("github-mcp");
      if (githubLink.handle) {
        accountByApp.set("github-mcp", `@${githubLink.handle}`);
      }
    }
  }
  const githubDeviceEnabled = identityProviders.data?.githubDevice === true;
  const catalogue = new Map(
    (plugins.data?.catalogue ?? []).map((entry) => [entry.key, entry]),
  );
  const servers = new Map(
    (plugins.data?.servers ?? []).map((server) => [server.id, server]),
  );

  /*
   * ONLY WHAT CAN BE FINISHED HERE. An app that needs a client typed in, or that has a page of its
   * own, would send the person somewhere first run does not let them go, so it is not offered: it
   * waits in Connections. What is already connected stays, and nothing is hidden while loading.
   */
  const finishesHere = (key: string) => {
    if (connected.has(key) || needsReconnect.has(key)) return true;
    if (key === "github-mcp" && githubDeviceEnabled) return true;
    if (OWN_PAGE.has(key)) return false;
    const server = servers.get(key);
    return (
      catalogue.get(key)?.oneStep === true ||
      server?.hasCredential === true ||
      server?.dynamicClient === true
    );
  };
  const loading = plugins.isPending || identityProviders.isPending;
  const apps = starterApps(t).filter(
    (app) => loading || plugins.isError || finishesHere(app.key),
  );

  /*
   * THE CONNECT WINDOW'S OWN PREPARATION, WITHOUT LEAVING. Connections sends an app that still needs
   * a client typed in to its page; during first run every page but this one turns the person back,
   * so the same case says where to finish it instead.
   */
  const prepare = async (key: string): Promise<boolean> => {
    if (key === "github-mcp" && githubDeviceEnabled) return true;
    const freshPage = async () =>
      queryClient.fetchQuery({
        ...pluginsPageQueryOptions(),
        staleTime: 0,
      });
    try {
      let page = await freshPage();
      if (!page.servers.find((item) => item.id === key)) {
        await add.mutateAsync({ key });
        page = await freshPage();
      }
      const server = page.servers.find((item) => item.id === key);
      const entry = page.catalogue.find((item) => item.key === key);
      if (
        !server?.hasCredential &&
        !server?.dynamicClient &&
        entry?.oneStep !== true
      ) {
        setConnecting(null);
        setNote(
          t(
            "{{app}} needs a one-time setup. You'll find it in Connections once you're in.",
            { app: apps.find((item) => item.key === key)?.name ?? key },
          ),
        );
        return false;
      }
      return true;
    } catch (thrown) {
      setNote((thrown as Error).message);
      return false;
    }
  };

  const open = (app: StarterApp) => {
    setNote(null);
    if (app.key === "github-mcp" && githubDeviceEnabled) {
      setConnecting(app);
      return;
    }
    if (!catalogue.has(app.key)) {
      setNote(
        t("{{app}} isn't available on this server yet.", { app: app.name }),
      );
      return;
    }
    setConnecting(app);
  };
  const needle = appQuery.trim().toLocaleLowerCase();
  const allCatalogueApps = (plugins.data?.catalogue ?? []).filter(
    (entry) =>
      finishesHere(entry.key) &&
      (!needle ||
        entry.title.toLocaleLowerCase().includes(needle) ||
        entry.summary.toLocaleLowerCase().includes(needle) ||
        (entry.category?.toLocaleLowerCase().includes(needle) ?? false)),
  );

  const openFromCatalogue = (entry: {
    key: string;
    title: string;
    summary: string;
  }) => {
    setShowAllApps(false);
    open({
      key: entry.key,
      name: entry.title,
      hint: entry.summary,
      mark: entry.key,
      who: "gilbert",
      agent: "Gilbert",
    });
  };

  const first = apps[0];

  return (
    <>
      <TourShell
        {...shell}
        actions={
          <TourActions>
            {connected.size > 0 ? (
              <TourPrimary onClick={onNext}>{t("Continue")}</TourPrimary>
            ) : first ? (
              <TourPrimary onClick={() => open(first)}>
                <ButtonMark id={first.mark} name={first.name} />
                {t("Connect {{name}} (tour)", {
                  defaultValue: "Connect {{name}}",
                  name: first.name,
                })}
              </TourPrimary>
            ) : null}
            {connected.size > 0 ? null : (
              <TourLink onClick={onNext}>{t("Not now")}</TourLink>
            )}
            <TourLater>
              {t("You can set all of this up later too, in Connections.")}
            </TourLater>
          </TourActions>
        }
        fine={t(
          "You choose, app by app, which agents can use each connection.",
        )}
        lede={t(
          "Connect where your work already lives. Each agent uses only the apps you open to it.",
        )}
        scene={
          <AppsScene
            accountByApp={accountByApp}
            apps={apps}
            connected={connected}
            inlineNotice={note}
            needsReconnect={needsReconnect}
            onConnect={open}
            onSeeAll={() => {
              setNote(null);
              setAppQuery("");
              setShowAllApps(true);
            }}
          />
        }
        stepKey="apps"
        title={t("Your apps work with the team.")}
      />
      <Dialog onOpenChange={setShowAllApps} open={showAllApps}>
        <DialogContent
          className="flex max-h-[80vh] max-w-[480px] flex-col gap-4 rounded-2xl border-(--border-default) bg-(--bg-canvas) p-6 shadow-(--shadow-modal)"
          showCloseButton={false}
        >
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="font-semibold text-(--text-strong) text-[17px]">
              {t("All apps")}
            </DialogTitle>
            <DialogClose
              aria-label={t("Close")}
              className="shrink-0 text-(--text-faint) hover:text-(--text-strong)"
            >
              <IconX className="size-[18px]" />
            </DialogClose>
          </div>
          <label className="relative block">
            <IconSearch
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-(--text-faint)"
            />
            <input
              className="h-9 w-full rounded-lg border border-(--border-default) bg-(--bg-muted)/50 pr-3 pl-9 text-[13.5px] text-(--text-strong) outline-none placeholder:text-(--text-faint) focus:border-(--text-brand)"
              onChange={(event) => setAppQuery(event.target.value)}
              placeholder={t("Search apps…")}
              type="search"
              value={appQuery}
            />
          </label>
          <div className="-mx-1 flex-1 overflow-y-auto px-1">
            {plugins.isPending ? (
              <p className="py-8 text-center text-[13px] text-(--text-muted)">
                {t("Loading apps…")}
              </p>
            ) : allCatalogueApps.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-(--text-muted)">
                {t("No apps found.")}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {allCatalogueApps.map((entry) => {
                  const isConnected = connected.has(entry.key);
                  return (
                    <li key={entry.key}>
                      <button
                        className="flex w-full items-center gap-3 rounded-xl border border-transparent px-2.5 py-2 text-left transition-colors hover:border-(--border-default) hover:bg-(--bg-muted)/60 disabled:opacity-60"
                        disabled={isConnected}
                        onClick={() => openFromCatalogue(entry)}
                        type="button"
                      >
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black/[0.04] dark:bg-[#272727]">
                          <VendorMark
                            className="size-5"
                            id={entry.key}
                            name={entry.title}
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-(--text-strong) text-[14px]">
                            {entry.title}
                          </span>
                          <span className="block truncate text-(--text-muted) text-[12.5px]">
                            {entry.summary}
                          </span>
                        </span>
                        {isConnected ? (
                          <IconCheck
                            className="shrink-0 text-[#4fb286]"
                            size={16}
                            stroke={2}
                          />
                        ) : (
                          <IconPlus
                            className="shrink-0 text-(--text-faint)"
                            size={16}
                            stroke={1.75}
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <p className="text-[12px] text-(--text-muted)">
            {t("The rest of the apps are in Connections, once you're in.")}
          </p>
        </DialogContent>
      </Dialog>
      {connecting ? (
        <ConnectWithAgentsDialog
          appKey={connecting.key}
          catalogue={catalogue.get(connecting.key)}
          key={connecting.key}
          onOpenChange={(next) => {
            if (!next) setConnecting(null);
          }}
          open
          prepare={() => prepare(connecting.key)}
          server={servers.get(connecting.key)}
          summary={connecting.hint}
          title={connecting.name}
        />
      ) : null}
    </>
  );
}

function AlertsStep({ onNext, ...shell }: StepProps) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [showIosInstall, setShowIosInstall] = useState(false);
  const permission = useNotificationPermission();
  const device = deviceHere();
  const needsIosInstall =
    permission === "unsupported" &&
    device.family === "ios" &&
    device.install !== "installed";

  return (
    <>
      <TourShell
        {...shell}
        actions={
          <TourActions>
            {needsIosInstall ? (
              <>
                <TourPrimary onClick={() => setShowIosInstall(true)}>
                  {t("Add to Home Screen")}
                </TourPrimary>
                <TourLink onClick={onNext}>{t("Not now")}</TourLink>
              </>
            ) : (
              <>
                <TourPrimary
                  busy={asking}
                  disabled={asking}
                  onClick={() => {
                    setAsking(true);
                    // Whatever the system answers, the tour goes on: Settings › Notifications can change it.
                    void requestNotificationPermission()
                      .catch(() => undefined)
                      .finally(() => {
                        setAsking(false);
                        onNext();
                      });
                  }}
                >
                  {t("Turn on alerts")}
                </TourPrimary>
                <TourLink onClick={onNext}>{t("Not now")}</TourLink>
              </>
            )}
          </TourActions>
        }
        fine={
          needsIosInstall
            ? t(
                "On iPhone, alerts work once Turno is added to your Home Screen from Safari.",
              )
            : t(
                "Quiet hours and the morning recap are in Settings › Notifications.",
              )
        }
        lede={t(
          "We let you know when an agent needs you. Nothing rings during quiet hours, and the recap arrives in the morning.",
        )}
        scene={<AlertsScene />}
        stepKey="alerts"
        title={t("Alerts only when it matters.")}
      />
      {needsIosInstall ? (
        <Sheet onOpenChange={setShowIosInstall} open={showIosInstall}>
          <SheetContent
            className="max-h-[92dvh] pb-[env(safe-area-inset-bottom)]"
            data-testid="tour-ios-install-steps"
            side="bottom"
          >
            <SheetHeader className="pr-12">
              <SheetTitle className="text-balance">
                {t("Add to Home Screen")}
              </SheetTitle>
              <SheetDescription className="text-pretty">
                {t("Add Turno to your Home Screen, from Safari.")}
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 overflow-y-auto px-4 pb-1">
              <IosInstallSteps />
            </div>
            <SheetFooter>
              <p className="text-pretty text-center text-muted-foreground">
                {t(
                  "On iPhone, alerts work once Turno is added to your Home Screen from Safari.",
                )}
              </p>
              <Button
                onClick={() => {
                  setShowIosInstall(false);
                  onNext();
                }}
                size="lg"
              >
                {t("Got it")}
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  );
}

/**
 * A vendor's mark on the main pill. The pill is light on dark and dark on light, the opposite of
 * the page, so the mark sits on its own white disc and is always drawn for a white surface.
 */
function ButtonMark({ id, name }: { id: string; name: string }) {
  return (
    <span className="grid size-5 place-items-center rounded-full bg-white text-[#1b1b1b]">
      <BrandMark className="size-3.5" id={id} name={name} surface="light" />
    </span>
  );
}
