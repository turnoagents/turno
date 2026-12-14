import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckForUpdates } from "./CheckForUpdates";
import {
  type ConnectionNotice,
  connectionInvoke,
  type TurnoConnection,
} from "./connection";
import { connectionPreviewState } from "./connection-preview";
import { sayAccountRequired } from "./entrada/gate";
import { DEFAULT_HARNESS, type HarnessChoice } from "./harness";
import { isHttpEndpointUrl } from "./http-endpoint-url";
import { LaunchScreen, LaunchStatus } from "./LaunchScreen";
import {
  LocalIntelligence,
  type LocalStartable,
  LocalStatus,
  type StartOutcome,
  useLocalSequence,
} from "./LocalIntelligence";
import {
  intelligenceStopProblem,
  offerLocalIntelligence,
  splitStopFailure,
} from "./localEvalCli";
import { PodmanGoAhead } from "./PodmanGoAhead";
import { PostgresSetup } from "./PostgresSetup";
import { PostgresWindowsGate } from "./PostgresWindowsGate";
import {
  AppTooOld,
  appTooOld,
  asProblem,
  Failure,
  InlineFailure,
  leftoverContainers as offeredContainers,
  leftoverVolumes as offeredVolumes,
  type Problem,
} from "./Problem";
import {
  type HeldConfiguration,
  type ModelChoice,
  ProviderPicker,
  recordedModel,
} from "./ProviderPicker";
import { Sections } from "./Sections";
import {
  BehindSlot,
  engineNow,
  goAheadNow,
  installingBehind,
  PreparingScreen,
  type Progress,
  SetupProgress,
  StatusLine,
  trayPlace,
} from "./SetupProgress";
import { ShuttingDown, useQuitStatus } from "./ShuttingDown";
import { StartFresh } from "./StartFresh";
import {
  setupPreviewFailure,
  setupPreviewScene,
  setupPreviewState,
  setupPreviewSteps,
} from "./setup-preview";
import { boundary } from "./tauri-boundary";
import {
  harnessChoiceEvent,
  modelChoiceEvent,
  recordSetupEvent,
  type SetupStep,
} from "./telemetry";
import { Welcome } from "./Welcome";
import { type Blocker, WindowsBlocker, WindowsRestart } from "./WindowsBlocker";

type AlreadyConfigured = {
  values: Record<string, string>;
  saved: NonNullable<HeldConfiguration["saved"]>;
  /** Reported only for an installation with a local Intelligence stack recorded. */
  launch?: { harness: HarnessChoice | null } | null;
  installation?: { harness: HarnessChoice | null } | null;
  autoStart?: boolean;
  /** The local evaluation's checkpoint, when this installation has one. */
  localEval?: {
    stack: string;
    ownership: "created" | "shared";
    phase: string;
    /** OpenBot holds the key `local connect` gave it for this stack. */
    connected?: boolean;
  };
};

/** This installation is not on this app's own release, so Start upgrades it first. */
type ReleaseMove = { from: string; to: string };
type ReleaseOutcome = ReleaseMove & {
  moved: boolean;
  /** The upgrade did not happen and the previous version started again. */
  notice?: Problem | null;
};

function installationKeyFor(root: string, harness: HarnessChoice | null) {
  return JSON.stringify([
    root.trim(),
    harness?.id ?? DEFAULT_HARNESS,
    harness?.agentUrl?.trim() ?? "",
  ]);
}

/**
 * This window in front of whatever is there, for a step that is the person's next. The native side
 * activates the app, not only the window: see `bring_to_front` in main.rs. A window that could not
 * come forward is still where it was, so a failure here changes nothing.
 */
function comeForward(why: string) {
  boundary()
    .invoke("bring_setup_to_front", { why })
    .catch(() => {});
}

/*
 * The window keeps the size and the place it opened with. It used to grow to fit a taller step and
 * move up to stay on screen: on Windows it grew 14 px when the sign-in card appeared, then jumped
 * 54 px up and 139 px taller on "Connect your AI". A step taller than the window scrolls inside its
 * card instead (`main > .sheet` in styles.css).
 */
export function App() {
  // The connection screens' own browser preview, only in a development build. See
  // `connection-preview.ts`; the packaged app never takes this branch.
  if (import.meta.env.DEV && connectionPreviewState() !== null)
    return <ConnectionPreview />;
  if (import.meta.env.DEV && setupPreviewState() !== null)
    return <SetupPreview />;
  return <Launch />;
}

/**
 * The local path, once the person chose this computer: a machine that only has the database gets
 * the Postgres setup instead of the installer. Asked here, after the connection choice, so a
 * connected Turno never looks at this computer's database.
 */
function LocalSetup({ connection }: { connection: { address: string } }) {
  const [postgres, setPostgres] = useState<boolean | null>(null);
  useEffect(() => {
    boundary()
      .invoke<boolean>("postgres_only")
      // Só um `true` significa "esta máquina só tem a base de dados". Uma shell antiga que não
      // conhece o comando responde outra coisa, e a preparação segue como sempre — antes, uma
      // resposta que não fosse `true`/`false` deixava a janela vazia para sempre (#449, revisão 2).
      .then((only) => setPostgres(only === true))
      .catch(() => setPostgres(false));
  }, []);
  if (postgres === null) return null;
  if (postgres) return <PostgresWindowsGate />;
  return <Setup connection={connection} />;
}

/** Where this window starts: the saved choice, or the first screen. */
type Launch =
  | { at: "asking" }
  | { at: "local"; address: string }
  | { at: "opening" }
  | {
      at: "connect";
      address: string;
      problem: Problem | null;
      reopen: boolean;
    };

/**
 * Asks the native shell where Turno runs before mounting any of local setup. A shell from before
 * this choice does not know `connection`: that is Turno on this computer, and setup carries on as
 * it always has.
 */
function Launch() {
  const [launch, setLaunch] = useState<Launch>({ at: "asking" });
  const asked = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (asked.current) return;
    asked.current = true;
    void (async () => {
      const found = await connectionInvoke<TurnoConnection>("connection").catch(
        () => null,
      );
      if (!alive.current) return;
      const address = found?.address ?? "";
      if (!found) {
        setLaunch({ at: "local", address });
        return;
      }
      if (found.mode === "connected" && found.signedIn) {
        setLaunch({ at: "opening" });
        try {
          await connectionInvoke("show_connected");
        } catch (error) {
          if (alive.current)
            setLaunch({
              at: "connect",
              address,
              problem: asProblem(error),
              reopen: true,
            });
        }
        return;
      }
      const notice = await connectionInvoke<ConnectionNotice | null>(
        "take_connection_notice",
      ).catch(() => null);
      if (!alive.current) return;
      if (found.mode !== "connected") {
        setLaunch({ at: "local", address });
        return;
      }
      setLaunch({
        at: "connect",
        address,
        problem: notice?.message
          ? { said: notice.message, kind: notice.kind }
          : null,
        reopen: false,
      });
    })();
    return () => {
      alive.current = false;
    };
  }, []);

  if (launch.at === "asking")
    return (
      <LaunchScreen title="Getting Turno ready">
        <LaunchStatus>Checking your saved setup…</LaunchStatus>
      </LaunchScreen>
    );

  if (launch.at === "opening")
    return (
      <LaunchScreen title="Opening Turno">
        <LaunchStatus>Opening Turno…</LaunchStatus>
      </LaunchScreen>
    );

  if (launch.at === "connect") {
    const { address } = launch;
    return (
      <main className="ent-main">
        <Welcome
          onInstall={() => {
            void (async () => {
              await connectionInvoke("use_this_computer");
              setLaunch({ at: "local", address });
            })();
          }}
          saved={{
            address,
            problem: launch.problem,
            reopen: launch.reopen
              ? () => connectionInvoke<void>("show_connected")
              : undefined,
          }}
        />
      </main>
    );
  }

  return <LocalSetup connection={{ address: launch.address }} />;
}

/**
 * The screens in the browser preview. A development-only surface; the packaged app goes through
 * `Launch` and the native shell.
 */
function ConnectionPreview() {
  const state = connectionPreviewState();
  if (state === "opening")
    return (
      <LaunchScreen title="Opening Turno">
        <LaunchStatus>Opening Turno…</LaunchStatus>
      </LaunchScreen>
    );
  return (
    <main className="ent-main">
      <Welcome onInstall={() => {}} />
    </main>
  );
}

/**
 * The setup screens in the browser preview. A development-only surface; the packaged app goes
 * through `Launch` and the native shell.
 */
function SetupPreview() {
  const state = setupPreviewState();
  const scene = setupPreviewScene();
  if (state === "preparing" || state === "details" || state === "error") {
    const failed = state === "error";
    const problem = failed ? setupPreviewFailure() : null;
    return (
      <main className="ent-main">
        <PreparingScreen
          failure={problem?.said ?? null}
          failureDetail={problem?.detail ?? null}
          goAhead={null}
          installing={!failed}
          onRetry={() => {}}
          showcaseAt={scene ?? undefined}
          since={Date.now() - 95_000}
          steps={setupPreviewSteps(failed)}
        />
      </main>
    );
  }
  /*
   * The stalled first run: the real screen, with the native boundary answered by the preview's own
   * `listen`/`invoke` (`installSetupPreview`, below). No prop reaches the component, so what is drawn
   * is the screen a failing install draws, not a third shape made for the camera.
   */
  if (
    state === "stalled" ||
    state === "stalled-again" ||
    state === "installation-running"
  )
    return <PostgresSetup />;
  if (state === "provider")
    return (
      <main>
        <ProviderPicker chosen={null} held={{}} root="" onChoose={() => {}} />
      </main>
    );
  return (
    <main className="ent-main">
      <Welcome onInstall={() => {}} />
    </main>
  );
}

function Setup({ connection }: { connection?: { address: string } } = {}) {
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  // A Windows fix made earlier that only counts once Windows has restarted, and it has not.
  const [restartPending, setRestartPending] = useState(false);
  const [blockerFailure, setBlockerFailure] = useState<Problem | null>(null);
  const [instruction, setInstruction] = useState("");
  const [root, setRoot] = useState("");
  const [localStack, setLocalStack] = useState<string | null>(null);
  const [localConnected, setLocalConnected] = useState(false);
  // A relaunch found a connected stack it may start.
  const [localAutoStart, setLocalAutoStart] = useState(false);
  /*
   * Which Bot and which model, as two separate answers.
   *
   * Held here rather than inside the screens so going Back does not lose what was already chosen:
   * the flow is resumable at the screen it stopped on, and a wizard that asks twice is one nobody
   * finishes. `null` means not answered yet, which is what decides the screen below.
   */
  const [harness, setHarness] = useState<HarnessChoice | null>({
    id: DEFAULT_HARNESS,
  });
  const [model, setModel] = useState<ModelChoice | null>(null);
  /*
   * The model as of the latest choice, without waiting for a render.
   *
   * Local Intelligence starts OpenBot from its own sequence, a tick after the go-ahead. A choice
   * made by a click has rendered by then; one made from an effect (a sign-in that finished and moved
   * on by itself) may not have, and Start ran with the model from before it: null.
   */
  const chosenModel = useRef(model);
  // Follows every other change to the model, once committed; a choice sets it at once (below).
  useEffect(() => {
    chosenModel.current = model;
  }, [model]);
  /** Model credentials a previous run already wrote, so the provider screen arrives filled in. */
  const [alreadyHeld, setAlreadyHeld] = useState<HeldConfiguration>({});
  // Running-screen actions that wait on the native side, said while they do.
  const [stopping, setStopping] = useState(false);
  const [showing, setShowing] = useState(false);
  // Start could not move the deployment to this app's release, and started the one it had.
  const [releaseNotice, setReleaseNotice] = useState<Problem | null>(null);
  // The back end is ready on the release it had, and its update did not finish.
  const [backEndNotice, setBackEndNotice] = useState<string | null>(null);
  const [step, setStep] = useState<SetupStep>("welcome");
  const [steps, setSteps] = useState<Progress[]>([]);
  // When the install now running began: its row on the other screens counts from here.
  const [installSince, setInstallSince] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingResume, setCheckingResume] = useState(true);
  const savedLaunch = useRef<string | null>(null);
  // An interrupted run needs an explicit Start.
  const interruptedAtLaunch = useRef(false);
  const [refreshIntelligence, setRefreshIntelligence] = useState(false);
  const [preparation, setPreparation] = useState<{
    key: string;
    status: "preparing" | "complete" | "failed";
  } | null>(null);
  const installationKey = installationKeyFor(root, harness);
  const installationReady =
    preparation?.key === installationKey && preparation.status === "complete";
  const returningToInstallation = savedLaunch.current === installationKey;
  const [running, setRunning] = useState(false);
  const visibleSetupStep =
    checkingResume || blockerFailure || blocker || running ? null : step;
  const lastViewedStep = useRef<SetupStep | null>(null);
  useEffect(() => {
    if (visibleSetupStep === lastViewedStep.current) return;
    lastViewedStep.current = visibleSetupStep;
    if (visibleSetupStep !== null) {
      recordSetupEvent({ kind: "step_viewed", step: visibleSetupStep });
    }
  }, [visibleSetupStep]);
  /*
   * A failure, in both registers.
   *
   * `said` is what a person reads and `detail` is the real output, kept behind a disclosure. One
   * string could not serve both: the plain sentence alone throws away the evidence, and the raw
   * engine output alone is how "pull access denied ... may require 'docker login'" ended up as the
   * headline on a setup screen. See `problem.rs`.
   */
  const [failure, setFailure] = useState<Problem | null>(null);
  // A supervisor notice belongs to the interrupted run, not to the form being hydrated.
  const [recoveryFailure, setRecoveryFailure] = useState<Problem | null>(null);
  const recoverFromStart = useCallback((error: unknown) => {
    const problem = asProblem(error);
    setSteps((current) => settleProgress(current, problem));
    setRecoveryFailure(problem);
    if (problem.connection === "model") setStep("model");
    if (problem.connection === "intelligence") {
      setRefreshIntelligence(true);
      setStep("connect");
    }
    // Start was refused until Install runs again: an earlier app's deployment this app cannot
    // start. Install does that by itself, as the person would otherwise be told to.
    if (problem.connection === "installation") setReinstall(true);
  }, []);
  const [reinstall, setReinstall] = useState(false);
  // A local Intelligence stack OpenBot could not stop. Shown, but it never holds a start.
  const [intelligenceNotice, setIntelligenceNotice] = useState<Problem | null>(
    null,
  );
  const displayedFailure = failure ?? recoveryFailure ?? intelligenceNotice;
  // An older shell offered only the database. The list is exactly what a reset may remove.
  // Only the native offer names a database. One derivation, shared with PostgresSetup.
  const leftoverVolumes = offeredVolumes(displayedFailure);
  const leftoverContainers = offeredContainers(displayedFailure);
  // Held here, above the screens, so changing screens never cancels it.
  const local = useLocalSequence({
    root,
    stack: localStack,
    connected: localConnected,
    onStart: (startable) => start(chosenModel.current, startable),
    onRecorded: (stack, connected) => {
      setLocalStack(stack);
      if (connected) setLocalConnected(true);
    },
  });
  /*
   * Whether this Start updates OpenBot itself, asked once the back end is waited on, so the Start
   * journey counts the update from the start rather than learning of it when it begins: on Windows
   * D the time left said "About a minute", then "About 2", then "About 3". Start uses this answer.
   */
  const releaseDueAsked = useRef<{
    root: string;
    answer: Promise<ReleaseMove | null>;
  } | null>(null);
  const [releaseDue, setReleaseDue] = useState(false);
  useEffect(() => {
    const at = root.trim();
    if (!local.running || local.at !== "wait" || !at) return;
    if (releaseDueAsked.current?.root === at) return;
    const answer = boundary()
      .invoke<ReleaseMove | null>("upgrade_due", {
        root: at,
      })
      .catch(() => null);
    releaseDueAsked.current = { root: at, answer };
    void answer.then((due) => setReleaseDue(Boolean(due)));
  }, [local.running, local.at, root]);
  // A recorded stack: the OpenBot app's page may offer its dashboard (intelligence_bridge.rs).
  const intelligenceOffered = localStack !== null;
  // What the shell was last told. Starts hidden, so nothing is said before a stack is recorded.
  const offeredToMenus = useRef({ root: "", offered: false });
  useEffect(() => {
    const last = offeredToMenus.current;
    if (last.offered === intelligenceOffered && last.root === root) return;
    if (!last.offered && !intelligenceOffered) return;
    offeredToMenus.current = { root, offered: intelligenceOffered };
    offerLocalIntelligence(root, intelligenceOffered).catch(() => {});
  }, [root, intelligenceOffered]);
  // Stop OpenBot was chosen in this window: nothing local starts again on its own.
  const stoppedByChoice = useRef(false);
  const credentialContext = useRef([root, model, harness, step]);
  useEffect(() => {
    const next = [root, model, harness, step];
    if (
      next.some((value, index) => value !== credentialContext.current[index])
    ) {
      credentialContext.current = next;
      setFailure(null);
    }
  }, [root, model, harness, step]);

  useEffect(() => {
    let active = true;
    // A restart still owed comes first: a feature switched on reads as on before it runs.
    const windowsReady = boundary()
      .invoke<boolean>("windows_restart_pending")
      .catch(() => false)
      .then(async (pending) => {
        if (pending) {
          setRestartPending(true);
          return false;
        }
        const found = await boundary().invoke<Blocker | null>(
          "windows_blocker",
        );
        setBlocker(found);
        if (found) {
          setInstruction(
            await boundary().invoke<string>("windows_blocker_instruction", {
              blocker: found,
            }),
          );
        }
        return found === null;
      })
      .catch((error) => {
        setBlockerFailure(asProblem(error));
        return false;
      });
    // Read once and kept apart from `last_failure`, which would hold auto-start.
    boundary()
      .invoke<Problem | null>("last_local_eval_stop_failure")
      .then((found) => {
        if (active && found) setIntelligenceNotice(found);
      })
      .catch(() => {});
    // A supervisor that stopped retrying must stay stopped when it returns to this window.
    const interruptedRun = boundary()
      .invoke<Problem | null>("last_failure")
      .then((found) => {
        if (found) {
          interruptedAtLaunch.current = true;
          setRecoveryFailure(found);
        }
        return found;
      })
      .catch(() => null);
    Promise.all([
      boundary()
        .invoke<string | null>("selected_root")
        .catch(() => null),
      boundary().invoke<string | null>("default_root"),
      windowsReady,
      interruptedRun,
    ])
      .then(async ([selected, fallback, canResume, interrupted]) => {
        if (!active) return;
        /*
         * UMA SHELL SEM `default_root` NÃO DEIXA A JANELA EM BRANCO (#449, revisão 2). O `?? ""` é
         * defensivo: uma shell antiga pode não conhecer o comando e a promessa resolve `null`, e o
         * `root.trim()` logo abaixo rebentava o `Setup` inteiro. Uma raiz vazia deixa a preparação
         * pedir a pasta, que é o que ela já sabe fazer.
         */
        const found = selected || fallback || "";
        setRoot(found);
        /*
         * Arrive filled in when a previous run already wrote these.
         *
         * The alternative is asking somebody to find a key again, and "find it again" means opening
         * a dotfile in a text editor — the exact thing this product exists not to require. Their own
         * file, read back to them on their own machine.
         */
        const configured = await boundary()
          .invoke<AlreadyConfigured>("already_configured", {
            root: found.trim(),
          })
          .catch(() => null);
        if (!active) return;
        if (configured) {
          setAlreadyHeld({ ...configured.values, saved: configured.saved });
        }
        /*
         * Setup resumes part-way only for an installation with a local Intelligence stack recorded.
         * Anything else, including an installation an earlier app connected to a hosted
         * Intelligence, starts at the first screen. Its finished install is kept, so Install does
         * not run again for the same Bot, and nothing it saved is removed.
         */
        if (configured?.localEval) {
          setLocalStack(configured.localEval.stack);
          setLocalConnected(configured.localEval.connected === true);
        }
        const installed = configured?.localEval
          ? (configured.launch ?? configured.installation)
          : configured?.installation;
        const resumedModel =
          configured?.localEval && installed
            ? recordedModel({ ...configured.values, saved: configured.saved })
            : null;
        /*
         * Settings' Change on the AI model row stopped OpenBot to come here: open at the AI screen,
         * as this window's own Change AI connection does. Asked every load, and answered once.
         */
        const changeAiConnection = await boundary()
          .invoke<boolean>("take_ai_connection_change")
          .catch(() => false);
        if (!active) return;
        if (installed) {
          const key = installationKeyFor(found, installed.harness);
          setHarness(installed.harness);
          setPreparation({ key, status: "complete" });
          if (configured?.localEval) {
            setModel(resumedModel);
            if (configured.launch) savedLaunch.current = key;
            setStep(resumedModel && !changeAiConnection ? "connect" : "model");
          }
        }
        if (interrupted?.connection) {
          recoverFromStart(interrupted);
          return;
        }
        // A stack this app started may still be up from a previous window. Ask, rather than
        // offering to set up something that is already running.
        if (
          await boundary()
            .invoke<boolean>("already_running", { root: found })
            .catch(() => false)
        ) {
          // Already up from a previous window: show it, rather than a screen about it.
          await boundary()
            .invoke("show_openbot")
            .catch((error) => {
              // The window lost its account while open: the gate goes back to the door.
              sayAccountRequired(error);
              throw error;
            });
          setRunning(true);
          return;
        }
        if (
          !active ||
          !canResume ||
          !configured?.launch ||
          !configured.localEval ||
          !resumedModel
        )
          return;
        // An interrupted run needs an explicit Start, with its saved setup still available.
        // Nor one asked to change the AI connection: the new choice is what starts it.
        if (interrupted || configured.autoStart === false || changeAiConnection)
          return;
        // Intelligence must report ready and licensed first, which only its screen asks.
        if (configured.localEval.connected) setLocalAutoStart(true);
      })
      .catch((error) => {
        if (active) recoverFromStart(error);
      })
      .finally(() => {
        if (active) setCheckingResume(false);
      });
    const stop = listen<Progress>("setup:progress", (event) => {
      // One row per step, updated in place. A step that reports twice is the same step saying
      // more, and a list that grows a line each time reads as a log rather than as progress.
      setSteps((current) => {
        const at = current.findIndex(
          (step) => step.step === event.payload.step,
        );
        if (at === -1) return [...current, event.payload];
        const next = [...current];
        next[at] = event.payload;
        return next;
      });
    });
    return () => {
      active = false;
      stop.then((unlisten) => unlisten());
    };
  }, [recoverFromStart]);

  /** True when the installation completed. */
  async function install(nextHarness = harness): Promise<boolean> {
    if (busy || !root.trim()) return false;
    const installationKey = installationKeyFor(root, nextHarness);
    setBusy(true);
    setFailure(null);
    setRecoveryFailure(null);
    setInstallSince(Date.now());
    setSteps([
      {
        step: "engine",
        ok: true,
        running: true,
        detail: "Checking the software Turno needs.",
      },
    ]);
    setPreparation({ key: installationKey, status: "preparing" });
    try {
      await boundary().invoke("prepare_installation", {
        root: root.trim(),
        harness: nextHarness,
      });
      setSteps((current) => settleProgress(current));
      setPreparation({ key: installationKey, status: "complete" });
      return true;
    } catch (error) {
      const problem = asProblem(error);
      setSteps((current) => settleProgress(current, problem));
      setPreparation({ key: installationKey, status: "failed" });
      setFailure(problem);
      // The failure is the person's to act on, wherever they went while it installed.
      comeForward("the installation failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /*
   * Setup installs on the first screen's click, with the default Bot in the default folder: one
   * installation per computer, with no account or license step in front of it. Once it completes,
   * Intelligence sets up behind the AI provider screen rather than after it. An installation
   * already complete for the default Bot is not installed again.
   */
  const localInstall = useRef<Promise<boolean> | null>(null);
  /*
   * An install a refused Start asked for resumes that Start itself. The install screen's own
   * go-ahead must not move to the AI screen in the middle of it.
   */
  const resumingInstall = useRef(false);
  /*
   * An install that finishes moves by itself, with no completed screen to press Continue on. A
   * Start that found the installation missing comes here, and goes on to the AI screen once it is
   * there; `installLocally` moves first for the flows it owns.
   */
  useEffect(() => {
    if (step !== "install" || busy || !installationReady) return;
    if (resumingInstall.current) return;
    setSteps([]);
    setStep("model");
  }, [step, busy, installationReady]);
  /** `again`: what was recorded as installed is not what this app starts, so install anyway. */
  function beginLocalInstall(again = false): Promise<boolean> {
    if (localInstall.current) return localInstall.current;
    const choice = { id: DEFAULT_HARNESS };
    setHarness(choice);
    if (
      !again &&
      preparation?.key === installationKeyFor(root, choice) &&
      preparation.status === "complete"
    ) {
      return Promise.resolve(true);
    }
    const started = install(choice).then((ok) => {
      // A failed install is started again by the next Install, not remembered.
      if (!ok) localInstall.current = null;
      return ok;
    });
    localInstall.current = started;
    return started;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per refused Start.
  useEffect(() => {
    // Once the refused Start has let go: Install will not begin while the window is busy.
    if (!reinstall || busy) return;
    setReinstall(false);
    // What was recorded as installed is not what this app starts, so it is installed again.
    localInstall.current = null;
    setPreparation(null);
    void installLocally(true);
  }, [reinstall, busy]);

  /*
   * Start carries on by itself after an install Start asked for, and has not started since. A Start
   * refused again then is said, rather than installing and starting round in a loop. The ref is for
   * the Start's own answer; the state is what starts it, through the same go-ahead as auto-start,
   * so the two never both start it.
   */
  const startedAfterReinstall = useRef(false);
  const [resumingStart, setResumingStart] = useState(false);

  /**
   * Shows the install until it completes, then the AI provider screen.
   *
   * `again` is the install a refused Start asked for. Nothing about the AI connection changed, so
   * one already saved is not asked for again: Start carries on with it. A saved connection that no
   * longer works is refused at Start, which sends the person to the AI screen for it.
   */
  async function installLocally(again = false) {
    resumingInstall.current = again;
    setStep("install");
    if (!(await beginLocalInstall(again))) return;
    // The person was waiting on the install, and what comes next is theirs: the AI screen, or
    // Start carrying on. In front, wherever they went while it installed.
    comeForward("the installation is complete");
    setSteps([]);
    // A first install sets Intelligence up behind the AI screen, as it did behind the account
    // step. An install a refused Start asked for is that same stack's, and its Start is next.
    if (!again) local.prepare();
    if (
      again &&
      !startedAfterReinstall.current &&
      modelCanStart(chosenModel.current)
    ) {
      startedAfterReinstall.current = true;
      setResumingStart(true);
      setStep("connect");
      return;
    }
    setStep("model");
  }

  /**
   * Starts OpenBot against a ready Intelligence.
   *
   * `started` only when OpenBot started. `deferred` when it has to be installed first: the window
   * goes to the install, and Start is asked for again after it. `failed` for anything else.
   */
  async function start(
    nextModel = model,
    intelligence: LocalStartable | null = null,
  ): Promise<StartOutcome> {
    if (!installationReady) {
      setStep("install");
      return "deferred";
    }
    // OpenBot starts only from a stack its CLI reports ready and licensed.
    if (!intelligence) {
      setStep("connect");
      return "deferred";
    }
    setBusy(true);
    setFailure(null);
    setReleaseNotice(null);
    setBackEndNotice(null);
    setSteps([]);
    try {
      const startWith = {
        root: root.trim(),
        // The key `local connect` gave OpenBot is in the vault; Start takes it from there.
        apiUrl: intelligence.apiUrl,
        gatewayWsUrl: intelligence.gatewayWsUrl,
        // The whole answer from the model screen, so the Rust side decides which keys that
        // implies. Sending a bare key here is what made `ANTHROPIC_API_KEY` and a plan token
        // expressible at the same time.
        model: nextModel,
        // By id only. The image, the port and how it is dialled are facts about the harness, and
        // the window carrying them would be a second list to keep in step with the catalogue.
        harness,
      };
      // The installation runs this app's own release: one that does not is upgraded as part of
      // this Start. An upgrade that fails is undone and the version it had starts instead.
      const asked =
        releaseDueAsked.current?.root === root.trim()
          ? releaseDueAsked.current.answer
          : null;
      // Asked afresh by the next Start.
      releaseDueAsked.current = null;
      const due = await (asked ??
        boundary()
          .invoke<ReleaseMove | null>("upgrade_due", {
            root: root.trim(),
          })
          .catch(() => null));
      let outcome: ReleaseOutcome | null = null;
      if (due) {
        outcome = await boundary().invoke<ReleaseOutcome>(
          "upgrade_and_start",
          startWith,
        );
      } else {
        await boundary().invoke("start_stack", startWith);
      }
      setSteps((current) => settleProgress(current));
      setRunning(true);
      setRecoveryFailure(null);
      startedAfterReinstall.current = false;
      // The handover, on a first run as on a return: the window becomes OpenBot the moment the
      // stack is up. Recorded first, so a later Start of this installation reads as a return.
      savedLaunch.current = installationKey;
      setStep("connect");
      setRefreshIntelligence(false);
      // An upgrade that did not happen is said on the running screen first; Show OpenBot hands over.
      // So is a back end that runs the release it had because its own update did not finish.
      if (outcome?.notice || intelligence.notice) {
        // The notice says what the rows would: it is the one thing on the screen.
        setSteps([]);
        setReleaseNotice(outcome?.notice ?? null);
        setBackEndNotice(intelligence.notice ?? null);
        return "started";
      }
      await boundary().invoke("show_openbot");
      return "started";
    } catch (error) {
      // A navigation refused for a missing account is not a setup failure: the gate takes over.
      if (sayAccountRequired(error)) return "failed";
      recoverFromStart(error);
      // Refused until OpenBot is installed again, which the window now does by itself and then
      // starts. Only once: refused again straight after that install, it is a failure.
      return asProblem(error).connection === "installation" &&
        !startedAfterReinstall.current
        ? "deferred"
        : "failed";
    } finally {
      setBusy(false);
      // A Start carried on after its install has run, whatever it answered.
      setResumingStart(false);
    }
  }

  // OpenBot's own updates. The installation follows the app: Start upgrades it to the app's release.
  const appUpdates = <CheckForUpdates />;

  /** The leftovers go first, then Start carries on: starting fresh is one choice, not two. */
  async function startFresh(volumes: string[], containers: string[]) {
    setBusy(true);
    try {
      await boundary().invoke("reset_leftover_database", {
        root: root.trim(),
        volumes,
        containers,
        confirmed: true,
      });
    } catch (error) {
      setFailure(asProblem(error));
      return;
    } finally {
      // `start` sets `busy` itself, and its early return would never clear it.
      setBusy(false);
    }
    setFailure(null);
    setRecoveryFailure(null);
    setSteps([]);
    // Start again from the step that stopped, with the stack's addresses it already has.
    local.retry();
  }

  /** The model chosen can start OpenBot: a saved one must be complete enough to use. */
  function modelCanStart(choice = model) {
    if (!choice) return false;
    if (!choice.saved) return true;
    if (choice.provider === "google" || choice.provider === "xai") {
      return choice.login === "oauth" && Boolean(choice.model?.trim());
    }
    if (choice.provider === "openai-compatible") {
      return (
        choice.login === "endpoint" &&
        isHttpEndpointUrl(choice.baseUrl ?? "") &&
        Boolean(choice.model?.trim())
      );
    }
    if (choice.provider !== "openai" && choice.provider !== "anthropic") {
      return false;
    }
    return choice.login === "plan" || choice.login === "api-key";
  }

  /** True when OpenBot stopped, even if the local Intelligence stack it started did not. */
  async function stopStack(): Promise<boolean> {
    try {
      await boundary().invoke("stop_stack", { root });
      setIntelligenceNotice(null);
      return true;
    } catch (error) {
      const stopped = splitStopFailure(error);
      if (stopped.openBot === null && stopped.intelligence !== null) {
        setIntelligenceNotice(intelligenceStopProblem(stopped.intelligence));
        return true;
      }
      setFailure(asProblem(error));
      return false;
    }
  }

  async function stop() {
    setBusy(true);
    setStopping(true);
    // Stopped by choice: nothing starts again on its own in this session.
    setLocalAutoStart(false);
    stoppedByChoice.current = true;
    try {
      if (await stopStack()) {
        local.reset();
        setRunning(false);
        setRecoveryFailure(null);
        setStep("connect");
        setRefreshIntelligence(false);
      }
    } finally {
      setBusy(false);
      setStopping(false);
    }
  }

  async function showOpenBot() {
    setShowing(true);
    try {
      await boundary().invoke("show_openbot");
    } catch (error) {
      // A chamada perdeu a conta: o portão tem de voltar à entrada (#449, revisão 1, ponto 6).
      sayAccountRequired(error);
      recoverFromStart(error);
    } finally {
      setShowing(false);
    }
  }

  /*
   * Starts local Intelligence without a click: a recorded stack on a first run that was not
   * interrupted, or a connected one on relaunch with auto-start on. Never after Stop OpenBot. And a
   * Start that waited for the install it asked for, which is carrying on, not starting anew.
   */
  const localAuto =
    !checkingResume &&
    !running &&
    step === "connect" &&
    modelCanStart() &&
    (resumingStart ||
      (!stoppedByChoice.current &&
        (returningToInstallation
          ? !refreshIntelligence && localAutoStart
          : !interruptedAtLaunch.current)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it turns on, or a Start resumes.
  useEffect(() => {
    if (localAuto) local.start();
  }, [localAuto, resumingStart]);

  // The person closed macOS's password prompt: whichever screen they are on says so, with Try
  // again, while Install asks again by itself. See `install::GoAhead`.
  const goAhead = goAheadNow(steps);

  /*
   * What is installing behind a screen that asks the person for something else, as one row: the AI
   * step. It says what Turno is doing, how far along it is and for how long, so the screen never
   * looks stuck while minutes of install go on behind it.
   */
  const behind = (said: { waitingFor?: string; done?: string }) =>
    installingBehind({
      steps,
      installing: preparation?.status === "preparing",
      installed: installationReady,
      since: installSince,
      backEnd: local,
      ...said,
    });

  // Quit outranks every screen: the app is closing, whatever was on it.
  const quitting = useQuitStatus(false);
  if (quitting) return <ShuttingDown status={quitting} />;

  // Nothing else on this screen can be done until the machine allows it, so nothing else is shown.
  if (blockerFailure) {
    return (
      <LaunchScreen tone="problem" title="Turno could not check Windows setup">
        <Failure problem={blockerFailure} />
      </LaunchScreen>
    );
  }

  if (restartPending) return <WindowsRestart />;

  if (blocker) {
    return (
      <WindowsBlocker
        blocker={blocker}
        instruction={instruction}
        onRestartNeeded={() => setRestartPending(true)}
      />
    );
  }

  if (checkingResume) {
    return (
      <LaunchScreen title="Getting Turno ready">
        <LaunchStatus>Checking your saved setup…</LaunchStatus>
        <SetupProgress steps={steps} />
      </LaunchScreen>
    );
  }

  /*
   * Skipped entirely when a stack is already up: somebody returning to a running OpenBot is not
   * setting one up.
   */
  if (!running && step === "welcome") {
    return (
      <main className="ent-main">
        <Welcome
          saved={{ address: connection?.address }}
          onInstall={() => {
            // The default Bot, recorded as a choice of it would be.
            recordSetupEvent(harnessChoiceEvent(DEFAULT_HARNESS));
            // No account or license step: install, then the AI provider.
            void installLocally();
          }}
          failure={
            displayedFailure &&
            (leftoverVolumes.length > 0 ? (
              <StartFresh
                busy={busy}
                containers={leftoverContainers}
                database={Boolean(displayedFailure.database_reset)}
                databaseVolume={displayedFailure.database_reset ?? undefined}
                onStartFresh={startFresh}
                problem={displayedFailure}
                volumes={leftoverVolumes}
              />
            ) : (
              <Failure problem={displayedFailure} />
            ))
          }
        />
      </main>
    );
  }

  if (!running && step === "install") {
    return (
      <main className="ent-main">
        <PreparingScreen
          steps={steps}
          installing={busy}
          since={installSince}
          failure={displayedFailure?.said ?? null}
          failureDetail={displayedFailure?.detail ?? null}
          goAhead={goAhead}
          onRetry={() => void installLocally()}
        />
      </main>
    );
  }

  if (!running && step === "model") {
    return (
      <main>
        <ProviderPicker
          held={alreadyHeld}
          root={root}
          chosen={model}
          returning={returningToInstallation}
          busy={busy}
          status={
            returningToInstallation ? (
              <LocalStatus sequence={local} />
            ) : (
              <BehindSlot>
                <BehindRow
                  row={behind({
                    done: "Turno starts as soon as you connect your AI.",
                  })}
                />
                <LocalStatus sequence={local} download={false} />
              </BehindSlot>
            )
          }
          onInstallRequired={(problem, choice) => {
            // The record is from an earlier run. Install again, keeping the provider chosen.
            localInstall.current = null;
            setPreparation(null);
            setSteps([]);
            setModel(choice);
            setRecoveryFailure(problem);
            setStep("install");
            // No Install button to find: the install starts, and the AI screen comes back with the
            // provider that was chosen still chosen.
            void install();
          }}
          onChoose={(choice) => {
            recordSetupEvent(modelChoiceEvent(choice));
            chosenModel.current = choice;
            setModel(choice);
            // The go-ahead: OpenBot starts once Intelligence is ready, wherever it has got to.
            setSteps([]);
            setStep("connect");
            local.start();
            // A Start the previous model was refused at stopped there: try it again with this one.
            if (local.stopped && local.at === "start") local.retry();
          }}
          // A first run has nothing behind this screen to go back to.
          onBack={
            returningToInstallation
              ? () => {
                  setSteps([]);
                  setStep("connect");
                }
              : undefined
          }
          failure={displayedFailure && <Failure problem={displayedFailure} />}
          // A failure from the provider tried before is not about the one chosen now.
          onProviderChange={() => {
            setFailure(null);
            setRecoveryFailure(null);
          }}
        />
      </main>
    );
  }

  const localStarting = local.running;
  /*
   * The release on this computer needs a newer version of this app, so Start did not start it
   * (`deployment_release::start_problem`). Nothing failed and nothing is stopped for good: the
   * heading says what to do, and the card under it says why and offers this app's update. No
   * failed row, Retry, logs or Repair, which would each say something broke.
   */
  const appBehind = !localStarting && appTooOld(displayedFailure);
  // Start is moving the deployment to this app's release: said while it runs, which can be minutes.
  const updating = busy
    ? [...steps]
        .reverse()
        .find(
          (row) =>
            (row.step === "release" || row.step === "update-images") &&
            row.running,
        )
    : undefined;
  // One row while it updates, with its download's bar once there is one: "Installing OpenBot" sat
  // unchanged for minutes while the update's software downloaded. Not while the Start journey
  // shows, whose one bar counts the update too (`StartJourney`).
  const updatingLine = updating && !(local.running && !local.stopped) && (
    <SetupProgress
      label="Update progress"
      steps={[
        {
          step: "Updating Turno",
          ok: true,
          running: true,
          detail: updating.detail,
          unpacking: "Unpacking the update",
          downloads: steps.find((row) => row.step === "images" && row.running)
            ?.downloads,
        },
      ]}
    />
  );
  // Docker Desktop opened, or the engine machine started, before the back end starts, as after a
  // restart: said under the rows.
  const handOff = engineNow(steps);

  if (!running && returningToInstallation && !refreshIntelligence) {
    return (
      <LaunchScreen
        title={
          appBehind
            ? "Update Turno"
            : localStarting
              ? "Starting Turno"
              : "Turno is stopped"
        }
      >
        {!appBehind && (
          <p className="lede">
            {localStarting
              ? "Turno is getting ready and opens by itself. This usually takes a minute or two."
              : "Your installation and saved connections are ready to reopen."}
          </p>
        )}
        {!appBehind && (
          <LocalIntelligence
            sequence={local}
            offerStart
            handOff={handOff}
            open={steps}
            releaseDue={releaseDue}
            hideRetry={leftoverVolumes.length > 0}
          />
        )}
        {goAhead && <PodmanGoAhead asking={goAhead} />}
        {updatingLine}
        {appBehind && displayedFailure ? (
          <AppTooOld problem={displayedFailure} headed={false} />
        ) : displayedFailure && leftoverVolumes.length > 0 ? (
          /*
           * One card, not the generic failure plus a second one: the title, the one sentence and
           * the primary Start fresh all belong to the leftover data (#613 r2).
           */
          <StartFresh
            key={`${root}:${leftoverVolumes.join(",")}:${leftoverContainers.join(",")}`}
            busy={busy}
            containers={leftoverContainers}
            database={Boolean(displayedFailure.database_reset)}
            databaseVolume={displayedFailure.database_reset ?? undefined}
            volumes={leftoverVolumes}
            onStartFresh={startFresh}
            onRetry={() => local.retry()}
            problem={displayedFailure}
          />
        ) : (
          displayedFailure && <Failure problem={displayedFailure} />
        )}
        {/* While a local step runs, its Cancel is the only control. */}
        {!localStarting && !appBehind && (
          <>
            <div className="row">
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => setStep("model")}
              >
                Change AI connection
              </button>
              {displayedFailure && (
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => install()}
                >
                  Repair installation
                </button>
              )}
            </div>
            {appUpdates}
            <details>
              <summary>Installation options</summary>
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => {
                  setPreparation(null);
                  setSteps([]);
                  setStep("install");
                  // The screen installs by itself; nobody has to find another button.
                  void install();
                }}
              >
                Change installation
              </button>
            </details>
          </>
        )}
      </LaunchScreen>
    );
  }

  /*
   * The Start step: Intelligence's rows, and OpenBot starts by itself once the CLI reports it ready
   * and valid. While a CLI call runs, Cancel is the only control; leaving is offered only once
   * nothing runs.
   */
  if (!running) {
    return (
      <LaunchScreen
        before={
          <>
            {leftoverVolumes.length > 0 && (
              <StartFresh
                key={`${root}:${leftoverVolumes.join(",")}:${leftoverContainers.join(",")}`}
                busy={busy}
                containers={leftoverContainers}
                database={Boolean(displayedFailure?.database_reset)}
                databaseVolume={displayedFailure?.database_reset ?? undefined}
                volumes={leftoverVolumes}
                onStartFresh={startFresh}
              />
            )}
            {!returningToInstallation && <Sections at="Start" />}
          </>
        }
        title={appBehind ? "Update Turno" : "Finishing setup"}
      >
        {/* Not "Getting ready" over a "Getting OpenBot ready" row: Windows F read them as one. */}
        {!appBehind && (
          <p className="lede">
            Turno is setting up on this computer and starts by itself when it’s
            ready. This can take a few minutes.
          </p>
        )}
        {!appBehind && (
          <LocalIntelligence
            sequence={local}
            offerStart
            handOff={handOff}
            open={steps}
            releaseDue={releaseDue}
          />
        )}
        {goAhead && <PodmanGoAhead asking={goAhead} />}
        {updatingLine}
        {/* Leftover data is a choice, offered above, not a failure to report here. */}
        {appBehind && displayedFailure ? (
          <AppTooOld problem={displayedFailure} headed={false} />
        ) : (
          displayedFailure &&
          leftoverVolumes.length === 0 && <Failure problem={displayedFailure} />
        )}
        {!local.running && !busy && !appBehind && (
          <div className="row">
            <button
              type="button"
              className="quiet"
              onClick={() =>
                returningToInstallation
                  ? setRefreshIntelligence(false)
                  : setStep("model")
              }
            >
              Back
            </button>
          </div>
        )}
      </LaunchScreen>
    );
  }

  return (
    <LaunchScreen
      tone={displayedFailure ? "problem" : "working"}
      title={displayedFailure ? "Turno stopped" : "Turno is running"}
    >
      {/* A failure outranks `running`. The supervisor gives up on a process and sends the window
          back here, and a heading that still says everything is running while the box underneath
          names the process that stopped is a screen arguing with itself. */}
      {/* The back end runs the release it had: information, said where the lede goes. Nothing
          failed, so it is not drawn as a failure and offers no help. */}
      {!displayedFailure && backEndNotice && (
        <p className="lede" role="status">
          {backEndNotice}
        </p>
      )}
      {!displayedFailure && !releaseNotice && !backEndNotice && (
        <p className="lede">
          Turno is open in this window. You can also show it or stop it from its
          icon in {trayPlace()}.
        </p>
      )}
      {/* Start went back to the version this installation had. Said before handing over. */}
      {!displayedFailure && releaseNotice && (
        <InlineFailure problem={releaseNotice} />
      )}
      {/* The start's rows only when something failed, to show where. Once OpenBot runs they are
          all done, and they flashed for the moment before it opened with the native side's own
          words ("settings written, credentials stored"). */}
      {displayedFailure && <SetupProgress steps={steps} />}
      {displayedFailure && <Failure problem={displayedFailure} />}
      {stopping && <StatusLine>Stopping Turno…</StatusLine>}
      {showing && <StatusLine>Loading Turno…</StatusLine>}
      <div className="row">
        <button
          type="button"
          /*
           * The refusal is shown, not swallowed.
           *
           * `show_openbot` answers with "OpenBot is not answering on port 3010 yet, so there is
           * nothing to show" when the app host process is not up, and this button dropped it on
           * the floor. Clicking it then did nothing at all, on a screen headed "OpenBot is
           * running", which is the worst of both: a true sentence was available and the window
           * threw it away.
           */
          onClick={showOpenBot}
          disabled={busy || showing}
        >
          Show Turno
        </button>
        <button
          type="button"
          className="quiet"
          onClick={stop}
          disabled={busy || showing}
        >
          Stop Turno
        </button>
      </div>
      {/* Under the buttons, as on the stopped screen. A disclosure draws a rule above itself, and
          first in the card it opened the card on a line with nothing above it. */}
      {returningToInstallation && appUpdates}
    </LaunchScreen>
  );
}

/** The background install's row, when there is one. */
function BehindRow({ row }: { row: Progress | null }) {
  return row && <SetupProgress steps={[row]} label="Background install" />;
}

function settleProgress(steps: Progress[], problem?: Problem): Progress[] {
  return steps.map((step) =>
    step.running
      ? {
          ...step,
          running: false,
          ok: !problem,
          detail: problem?.said ?? "Finished.",
        }
      : step,
  );
}
