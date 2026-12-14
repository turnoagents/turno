import {
  QueryClient,
  QueryClientContext,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import i18n from "@/i18n";
import { client } from "@/lib/client";
import { askServedBuild, thisBuild } from "@/lib/deployment/served-build";

/**
 * What this deployment can do, as the server is willing to say it.
 *
 * A projection, not the runtime. `/api/capabilities` is reachable before anybody has signed in, so
 * only fields somebody may know unauthenticated appear on it; the Intelligence contract and every
 * deployment secret stay on the server. See server/src/app.ts.
 */
export type DeploymentCapabilities = {
  /**
   * Whether a Bot may answer with an interface it wrote itself.
   *
   * Read by the browser because the browser owns half of this capability: the SDK's provider is what
   * offers the model the tool that generates one. A deployment that turned the server half off while
   * the browser kept offering the tool would have Bots writing whole interfaces that nothing draws,
   * so both halves read this one answer.
   */
  generativeUi: boolean;
  /**
   * Whether to show the banner offering help self-hosting OpenBot. A fork that runs OpenBot for its
   * own organization turns it off with OPENBOT_SELF_HOST_BANNER=false, and the server answers false
   * for a deployment on a paid Intelligence plan.
   */
  selfHostBanner: boolean;
  /**
   * Whether this is somebody trying OpenBot on their own machine rather than an organization's
   * deployment: single-user mode on the server, which only a local, unreachable install can be in.
   */
  localEvaluation: boolean;
  /**
   * Whether this deployment runs CopilotKit Intelligence. False for the postgres deployment:
   * Learning, recordings, trajectories, subscription plans and memory are not there, so their
   * screens and links stay out instead of showing a feature that cannot work. Absent on an older
   * server, which has Intelligence.
   */
  intelligence?: boolean;
  /**
   * Whether this deployment stores trajectories, which every recording joins. False on the postgres
   * deployment, where Record is hidden instead of starting a recording that has nowhere to go.
   * Absent on an older server, which has them.
   */
  trajectories?: boolean;
  /**
   * Which product this is. `personal` is one person on their own machine: no Admin, and what they
   * need of it under Settings. A server from before the switch reads as `team`.
   */
  edition: "team" | "personal";
  /**
   * How this workspace is used: `solo` is one person (the Company group of Settings stays out of
   * the way) and `company` is a team. Chosen at first run and changeable in Settings. Absent on a
   * server that does not say: read through {@link workspaceModeOf}.
   */
  workspaceMode?: "solo" | "company";
  transcription?: boolean;
  voice?: boolean;
  /**
   * Whether the cloud paywall is enforced here. Absent or false means the guided onboarding skips
   * T4b entirely; only a server that says true has a checkout to show.
   */
  paywallEnforced?: boolean;
  /**
   * Whether this deployment serves Projects. Missing or false keeps the shell's "coming soon" card
   * and hides every `/projects` route behind it; Nexus turns it on with the server routes.
   */
  projects?: boolean;
  /**
   * Whether this deployment lets a Bot's face be chosen (`avatarSeed` on create and edit) and its
   * picture uploaded (`/api/agents/:id/avatar`). Missing or false hides the picker.
   */
  agentAvatar?: boolean;
  /**
   * Whether the server can sign somebody in to Google for the model (the Turno registration at
   * Google exists and `/api/admin/model-accounts/google` is served). First-run draws "Entrar com
   * Google" only when this is true; until then Google goes by key.
   */
  googleSignIn?: boolean;
  /**
   * Whether this deployment serves the Admin model-settings routes. Missing means the app asks once
   * and remembers a 404; false means it must not ask at all.
   */
  modelSettings?: boolean;
  /**
   * Which learning this deployment runs. `hermes`: a Bot's Hermes profile is wired, so its skills
   * wait for the person's approval and its memories are shown and editable. Absent or `off` hides
   * the Hermes screens.
   */
  learning?: "hermes" | "off";
  /**
   * Whether this OpenBot has computers for Bots at all.
   *
   * Not `isolatedBots`: an OpenBot whose Bots share one computer has computers and gives no Bot one
   * of its own. False only when the server says so. Without computers a Bot has no screen, terminal
   * or sign-in to a website, and the server refuses every call about one, so a screen reads this
   * and says so in place of asking. (From CopilotKit/OpenBot, MIT, #1676; the server's answer is
   * its #1673.)
   */
  botComputers?: boolean;
  /** Whether `/api/admin/people` is mounted: a team with people provisioning, not a person alone. */
  peopleProvisioning?: boolean;
  /** Whether this deployment signs people in with a password. */
  passwordAuth?: boolean;
  /** Whether the phone screen's routes (`/api/computers/phones…`) are mounted. */
  phones?: boolean;
  /** Whether `/api/account/2fa` is mounted. */
  twoFactor?: boolean;
  /** Whether a Bot can read the rest of a large attached file, page by page (#2876). */
  attachmentsReadWhole?: boolean;
  /**
   * Whether a run may carry its tools, its context and its generative UI catalog by reference,
   * each named by its hash once the server holds it (`lib/copilot/run-parts.ts`).
   */
  runPartsByReference?: boolean;
  /**
   * Whether large pieces of a run's state may also be carried by reference (`lib/copilot/run-parts.ts`).
   */
  runStateByReference?: boolean;
  /**
   * Whether a run that holds only the newest part of its conversation may name the message the rest
   * comes before, and the server puts the stored history back (`lib/copilot/run-parts.ts`).
   */
  runHistoryByReference?: boolean;
};

export const deploymentKeys = {
  all: ["deployment"] as const,
  capabilities: () => ["deployment", "capabilities"] as const,
  servedPage: () => ["deployment", "served-page"] as const,
};

/** How often an open page asks which build its OpenBot serves, while it is shown. */
export const SERVED_PAGE_CHECK_MS = 5 * 60_000;

/**
 * The build the OpenBot serves now, by the entry script its `index.html` names (`askServedBuild`),
 * or null when that couldn't be read. Compared with the build this page loaded (`thisBuild`), it
 * says whether loading the page again would bring a newer one: the new-version bar.
 *
 * The page's own `/`, which the server sends with `no-cache` and which answers anybody, so it is the
 * same question a reload asks, on every OpenBot and in OpenBot Desktop's window alike. The answer
 * names no version: two builds of one release differ too, and a page loads the one it is served.
 *
 * Read when the page is looked at again, at most once a minute, and every five minutes while it is
 * shown, never while it is hidden. Only where this page itself loaded from a built script, so a page
 * that was not (a test's, an embed's) asks nothing.
 */
export function servedPageQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.servedPage(),
    queryFn: async () => (await askServedBuild())?.build ?? null,
    enabled: typeof document !== "undefined" && thisBuild() !== null,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: SERVED_PAGE_CHECK_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/**
 * What this deployment can do.
 *
 * From the server rather than from the build, like the sign-in options beside it: the container image
 * is built once and knows nothing about the deployment that will run it, so a capability compiled
 * into the bundle can only ever describe the build machine.
 *
 * Absent fields read as off. A server too old to answer, or one that failed to, is a server this app
 * should not assume a capability of — and for generated interfaces the fail-closed direction is the
 * safe one, because claiming it wrongly is what makes a Bot generate something nothing renders.
 */
export function deploymentCapabilitiesQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.capabilities(),
    // Configuration, not data. It cannot change without the process restarting.
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<DeploymentCapabilities> => {
      /*
       * The whole body, then one field off it. `/api/capabilities` answers with a bare object rather
       * than the envelope most endpoints use, which is why this reads the Response itself instead of
       * naming a key — the same shape the sign-in query uses.
       */
      const body = (await (
        await client("/api/capabilities", {
          fallback: i18n.t("Couldn't load what OpenBot can do."),
        })
      ).json()) as {
        generativeUi?: boolean;
        selfHostBanner?: boolean;
        localEvaluation?: boolean;
        intelligence?: boolean;
        trajectories?: boolean;
        edition?: string;
        workspaceMode?: string;
        transcription?: boolean;
        voice?: boolean;
        projects?: boolean;
        agentAvatar?: boolean;
        googleSignIn?: boolean;
        modelSettings?: boolean;
        learning?: string;
        botComputers?: boolean;
        paywallEnforced?: boolean;
        peopleProvisioning?: boolean;
        passwordAuth?: boolean;
        phones?: boolean;
        twoFactor?: boolean;
        attachmentsReadWhole?: boolean;
        runPartsByReference?: boolean;
        runStateByReference?: boolean;
        runHistoryByReference?: boolean;
      };

      return {
        generativeUi: body.generativeUi === true,
        selfHostBanner: body.selfHostBanner === true,
        localEvaluation: body.localEvaluation === true,
        intelligence: body.intelligence !== false,
        trajectories: body.trajectories !== false,
        edition: body.edition === "personal" ? "personal" : "team",
        workspaceMode:
          body.workspaceMode === "solo" || body.workspaceMode === "company"
            ? body.workspaceMode
            : undefined,
        transcription: body.transcription === true,
        voice: body.voice === true,
        projects: body.projects === true,
        agentAvatar: body.agentAvatar === true,
        googleSignIn: body.googleSignIn === true,
        modelSettings:
          typeof body.modelSettings === "boolean"
            ? body.modelSettings
            : undefined,
        learning: body.learning === "hermes" ? "hermes" : "off",
        // The other way round from the rest: a server that doesn't say reads as having computers.
        botComputers: body.botComputers !== false,
        peopleProvisioning: body.peopleProvisioning === true,
        passwordAuth: body.passwordAuth === true,
        phones: body.phones === true,
        twoFactor: body.twoFactor === true,
        attachmentsReadWhole: body.attachmentsReadWhole === true,
        runPartsByReference: body.runPartsByReference === true,
        runStateByReference: body.runStateByReference === true,
        runHistoryByReference: body.runHistoryByReference === true,
        // Only a server that says true has a checkout; absent reads as off.
        paywallEnforced: body.paywallEnforced === true,
      };
    },
  });
}

/**
 * Solo or company. A server that does not say reads from the edition (one person on their own
 * machine is solo), and one that could not be read is a company, as everywhere else.
 */
export function workspaceModeOf(
  capabilities:
    | Pick<DeploymentCapabilities, "edition" | "workspaceMode">
    | undefined,
): "solo" | "company" {
  if (capabilities?.workspaceMode) return capabilities.workspaceMode;
  return capabilities?.edition === "personal" ? "solo" : "company";
}

/**
 * Whether this deployment offers memory: what a person's Bots remember about them, and the apps a
 * Bot learns it from. Every memory screen, row and link reads this.
 *
 * EVERY EDITION HAS IT (28/11, #547). It used to be off in the personal edition because OpenBot
 * Desktop runs a local Intelligence whose licence leaves memory out. Turno's memory does not depend
 * on that licence: the server keeps everything in OpenBot's own tables when it has no Intelligence
 * store, and that is what the personal edition uses. Read from the edition, not from Intelligence's
 * entitlement: the entitlement only chooses where memory is kept, and it changes from one minute to
 * the next while Intelligence starts.
 */
export function offersMemory(
  _capabilities:
    | Pick<DeploymentCapabilities, "edition" | "intelligence">
    | undefined,
): boolean {
  return true;
}

/**
 * Whether this deployment runs the features that need Intelligence: Learning, recordings,
 * trajectories, learned skills and subscription plans. Absent on an older server reads as true,
 * because that server has them.
 */
export function offersIntelligence(
  capabilities: Pick<DeploymentCapabilities, "intelligence"> | undefined,
): boolean {
  return capabilities?.intelligence !== false;
}

/**
 * Whether this deployment stores trajectories, which every recording joins. Its own answer because
 * the recording screens read it alone: the postgres deployment keeps its own conversations but has
 * nowhere for a recording to go. Absent on an older server reads as true, as with Intelligence.
 */
export function offersTrajectories(
  capabilities: Pick<DeploymentCapabilities, "trajectories"> | undefined,
): boolean {
  return capabilities?.trajectories !== false;
}

/** Whether this deployment runs Hermes learning: its skill suggestions and Bot memories. */
export function offersHermesLearning(
  capabilities: Pick<DeploymentCapabilities, "learning"> | undefined,
): boolean {
  return capabilities?.learning === "hermes";
}

/** {@link offersHermesLearning} for a component, false until the answer is known. */
export function useOffersHermesLearning(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return !capabilities.isPending && offersHermesLearning(capabilities.data);
}

/** {@link offersHermesLearning} for a route guard. An unreadable answer keeps the page out. */
export async function deploymentOffersHermesLearning(
  queryClient: QueryClient,
): Promise<boolean> {
  return offersHermesLearning(
    await queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined),
  );
}

/** {@link offersIntelligence} for a component, false until the answer is known. */
export function useOffersIntelligence(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return !capabilities.isPending && offersIntelligence(capabilities.data);
}

/** {@link offersIntelligence} for a route guard. An unreadable answer keeps the page, as before. */
export async function deploymentOffersIntelligence(
  queryClient: QueryClient,
): Promise<boolean> {
  return offersIntelligence(
    await queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined),
  );
}

/**
 * {@link offersMemory} for a component. False until the capabilities answer arrives, so no screen
 * asks the server for memory before it knows the deployment has it.
 */
export function useOffersMemory(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return !capabilities.isPending && offersMemory(capabilities.data);
}

/**
 * Whether this OpenBot has no computers for Bots: true only once the server has said so.
 *
 * `undefined` while the answer is on its way. A screen about a computer waits for it before it asks
 * the server about one, because where there are none every such call is refused, and the refusal
 * would be on screen as a failure before the reason was known. An answer that could not be read is
 * false: the screen behaves as it does where there are computers, and never says "no computers"
 * about an OpenBot that may have them.
 */
export function useNoBotComputers(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (capabilities.isPending) return undefined;
  return capabilities.data?.botComputers === false;
}

/** A client for the hook when a screen has no provider: the query stays disabled and answers false. */
const NO_CAPABILITIES_CLIENT = new QueryClient();

/**
 * Whether a Bot reads the whole of a large attached file, so no tile warns that it may be cut.
 *
 * Composer is rendered in tests and previews without a `QueryClientProvider`; a missing provider is
 * not a deployment that reads little, it is a screen with no server answer yet. The disabled query
 * on a private fallback client keeps the hook safe there and false until the real provider answers.
 */
export function useReadsWholeAttachments(): boolean {
  const client = useContext(QueryClientContext);
  const capabilities = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: client !== undefined },
    client ?? NO_CAPABILITIES_CLIENT,
  );
  return (
    client !== undefined && capabilities.data?.attachmentsReadWhole === true
  );
}

/** {@link offersMemory} for a route guard, which has the query client and no component. */
export async function deploymentOffersMemory(
  queryClient: QueryClient,
): Promise<boolean> {
  return offersMemory(
    await queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined),
  );
}
