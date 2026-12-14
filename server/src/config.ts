/**
 * What the runtime can do. There is exactly one answer because CopilotKit Intelligence is required
 * for durable threads and memory. Configuration the product cannot function without belongs at the
 * boot boundary.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import {
  type MinimumClients,
  parseMinimumClients,
} from "@openbot/shared/client-version";
import { intelligenceApiKey } from "@openbot/shared/intelligence-key";
import {
  isLearningContainerId,
  type LearningTarget,
} from "@openbot/shared/learning";
import { listenPort } from "@openbot/shared/listen-port";
import { BROWSER_URL_ENV } from "@openbot/shared/openbot-browser";
import {
  addressesBeyondThisMachine,
  deploymentAddresses,
  isAddressLiteral,
  isLoopbackHost,
} from "@openbot/shared/this-machine";
import { singleUserEnabled } from "./auth/dev-actor";
import { normalizeDomain } from "./auth/email-domain";
import { organizationAuthority } from "./auth/organization";
import type { ActionPolicy } from "./computer/policy";
import { parseActionPolicy } from "./computer/policy-store";
import {
  type TranscriptionConfig,
  transcriptionConfig,
} from "./dictation/config";
import { type Edition, parseEdition } from "./edition";
import { proxiedClientSocketUrl } from "./intelligence-gateway-proxy";
import type { BrokerProvider } from "./plugins/access";
import type { RemoteSurfaceSettings } from "./remote/surface";
import { type VoiceConfig, voiceConfig } from "./voice/config";
import { type WebBotAuth, webBotAuthFromEnv } from "./web-bot-auth";

export type RuntimeCapabilities = {
  /**
   * `postgres` runs the open CopilotKit runtime in SSE mode with this deployment's own durable
   * threads. `intelligence` is upstream's hosted mode.
   */
  mode: "intelligence" | "postgres";
  durableHistory: true;
  intelligence: IntelligenceSettings;
};

/**
 * The Intelligence contract. Three values are required; see runtimeCapabilities.
 *
 * `licenseToken` is optional. Managed Intelligence derives entitlement from the project key, and
 * The chat runtime declares `licenseToken` optional with a `COPILOTKIT_LICENSE_TOKEN` fallback
 * of its own. A deployment that still holds one keeps passing it; nothing here requires it.
 */
export type IntelligenceSettings = {
  /** Set in `postgres` mode; every Intelligence client is then the local PostgreSQL stand-in. */
  local?: { databaseUrl: string };
  apiUrl: string;
  gatewayWsUrl: string;
  apiKey: string;
  licenseToken?: string;
  /**
   * The gateway as the browser reaches it, when that is not where this server reaches it. See
   * `INTELLIGENCE_BROWSER_GATEWAY_WS_URL` in `runtimeCapabilities`.
   */
  browserGatewayWsUrl?: string;
  /**
   * This server carries the browser's gateway socket itself (`INTELLIGENCE_GATEWAY_PROXY=on`), and
   * `browserGatewayWsUrl` is its own address for it. See `intelligence-gateway-proxy.ts`.
   */
  gatewayProxy?: true;
};

export type DockerComputerConfig = {
  provider: "docker";
  baseUrl: string;
  supervisorToken?: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type SharedComputerConfig = {
  provider: "shared";
  baseUrl: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

/**
 * A computer each, created by the cluster.
 *
 * The namespace is the whole scope: the service account this runs under may manage Sandboxes there
 * and nowhere else, which is a smaller blast radius than the Docker supervisor's, since that one
 * holds a socket that is root-equivalent on its host.
 */
export type SandboxComputerConfig = {
  provider: "sandbox";
  namespace: string;
  idleAfterMs: number;
  /** Where the chart mounted the shape of a computer. */
  templateFile: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type ComputerConfig =
  | DockerComputerConfig
  | SharedComputerConfig
  | SandboxComputerConfig;

/**
 * Who a deployment lets in, and through which front door.
 *
 * One identity provider is a product decision somebody else already made. A company running this
 * has Google or Entra or Okta and is not going to acquire another, so the shape here is a set of
 * optional providers rather than one required one, and the deployment turns on whichever it has.
 */
export type AuthProviderId = "google" | "microsoft" | "okta";

/** An OAuth client, as every provider here needs one. */
export type OAuthClient = { clientId: string; clientSecret: string };

export type MicrosoftAuthConfig = OAuthClient & {
  tenantId: string;
  apiScope: string;
  allowedClients: string[];
};

export type GithubAppConfig = {
  clientId: string;
  /**
   * The secret the web consent flow needs. Null for a device-flow-only app: the device flow and its
   * refresh use only the public client id (#571).
   */
  clientSecret: string | null;
  /** Whether this app links people through the device flow instead of a browser redirect. */
  deviceFlow: boolean;
  /**
   * The app's slug on github.com, from `GITHUB_APP_SLUG`; "turnogit" when the deployment names no
   * other. Every deployment registers its own app, so the install URL the settings screen opens is
   * built from this and never hardcoded.
   */
  slug: string;
};

/**
 * The public client id of Turno's own GitHub App (`turnogit`).
 *
 * A client id is not a secret: GitHub prints it on the app's public page, and the device flow is
 * designed to be used by clients that cannot keep one. The personal edition ships it so GitHub
 * works on a fresh Mac without an operator provisioning an app; the team edition still registers
 * its own, or names this one.
 */
export const TURNO_GIT_CLIENT_ID = "Iv23li4qjnUrnIS7z3wD";

export type AuthConfig = {
  baseUrl: string;
  secret: string;
  trustedOrigins: string[];
  initialAdminEmails: string[];
  /**
   * A deployment whose people sign in with an email address and a password Better Auth stores,
   * instead of an identity provider. Off unless `OPENBOT_PASSWORD_AUTH=true`; sign-up stays closed,
   * so the only accounts are the ones a seed script creates.
   */
  password?: true;
  /**
   * Email domains this deployment admits, on top of whatever the provider decided.
   *
   * Empty means no opinion, which is what every deployment running today already does. See
   * `auth/email-domain.ts` for why the provider's own answer is not this question.
   */
  allowedEmailDomains: string[];
  /**
   * Whether a new account needs an address on the beta guest list (or in INITIAL_ADMIN_EMAILS).
   * Off by default: the public deployment decides who gets in by its paywall, not here.
   */
  signupInviteOnly?: boolean;
  /**
   * Where the refusal message sends somebody to ask for access. Optional: without it the message
   * asks them to speak to an administrator. The URL is part of the guest-list configuration, not
   * of the app build, so a deployment can point at its own form.
   */
  signupInviteRequestUrl?: string;
  /**
   * Whether an account created here is only an identity (#448).
   *
   * A guest of a beta runs Turno on their own computer and needs no workspace: their Google account
   * proves who they are, and that is all the server is for. With this on, nothing outside
   * INITIAL_ADMIN_EMAILS is ever given a role — not when the account is created, not by an
   * invitation, not by the admin screen — and an identity with no role is refused by every route
   * but its own `/api/me`.
   *
   * THE ROLE IS STILL THE SWITCH, not a new column and not a new role: `users` has no role field,
   * `user_roles` is the authority, and a person with no row there is already refused everywhere.
   * So an existing deployment that sets this keeps every role it already wrote; only new grants are
   * stopped. Off by default, and off is exactly today's behaviour.
   */
  accountsIdentityOnly?: boolean;
  google?: OAuthClient;
  /**
   * `tenantId` decides who may sign in at all, so it is not a detail. `common` admits any Microsoft
   * account including personal ones, `organizations` any work or school account anywhere, and a GUID
   * admits one directory. A deployment that wants only its own company needs the GUID.
   *
   * `apiScope` is OpenBot's own API in Entra, as a scope: what a person's app asks for a token to
   * OpenBot with, and what OpenBot asks for from a person's stored sign-in before exchanging it on
   * their behalf (`auth/entra.ts`). `api://<client id>/.default` unless MICROSOFT_OAUTH_API_SCOPE says
   * otherwise.
   *
   * `allowedClients` is which apps may call OpenBot with a person's token, by application (client)
   * id, lower-cased: a token's `azp` must be one of them. Entra issues a token for OpenBot's API to
   * any app a person or an admin consents to, so the token alone does not say the app is one this
   * company meant. Empty, from MICROSOFT_OAUTH_ALLOWED_CLIENTS unset, no app's token is taken.
   */
  microsoft?: MicrosoftAuthConfig;
  /** Okta is an OIDC provider rather than a named one, so it is identified by its issuer. */
  okta?: OAuthClient & { issuer: string };
};

/**
 * The providers this deployment can actually sign somebody in with.
 *
 * Ordered, and deliberately not alphabetically: this is the order the buttons appear in, and it is
 * fixed here rather than left to object key order so the sign-in screen cannot change shape because
 * of how a configuration happened to be written.
 */
export function configuredAuthProviders(
  auth: AuthConfig | undefined,
): AuthProviderId[] {
  if (!auth) return [];
  const providers: AuthProviderId[] = [];
  if (auth.google) providers.push("google");
  if (auth.microsoft) providers.push("microsoft");
  if (auth.okta) providers.push("okta");
  return providers;
}

export type ManagedAgentConfig = {
  /** The bundled Bot, absent when this deployment's provider cannot run it. */
  endpoint?: URL;
  /** Secret sent only to endpoints this deployment runs. Never stored in an agent row. */
  token: string;
  /**
   * The harness picked during setup, when there is one.
   *
   * Also an endpoint this deployment runs: its container was started by this deployment, on a port
   * it chose, holding this token. It gets the same header for the same reason.
   */
  alsoRun?: URL;
};

/**
 * Where the server writes one Hermes profile per Bot.
 *
 * The home is a directory this process can write (a bind mount of the Hermes container's
 * `HERMES_HOME`). The model key is NOT here: it comes from the credential store when a profile is
 * written, and lands only in the profile's 0600 `.env`.
 */
export type HermesProfilesConfig = {
  home: string;
  mcpToken: string;
  disabledToolsets: string[];
  /** Rewrites a loopback bridge address for a Hermes in another container/network. */
  bridgeHost?: string;
  /**
   * The company-owned gateway whose account an administrator may disconnect. Absent leaves the
   * logout route closed, which is the safe default for an instance that does not manage a gateway.
   */
  disconnect?: {
    installation: string;
    containerName: string;
  };
};

/**
 * Native toolsets a production Hermes profile never offers. Everything not listed here is on, and
 * that is deliberate for `memory`, `session_search`, `skills` and `todo` (learning, Fase A: internal,
 * no outside reach; created skills wait for the person's approval, see learning/hermes-skills.ts).
 * `clarify` stays off until the screen shows its question. Terminal, files, browser, web, cron and
 * delegation stay off: those act outside the platform's approval and audit.
 */
const HERMES_PROFILE_DISABLED_TOOLSETS = [
  "terminal",
  "browser",
  "computer_use",
  "file",
  "code_execution",
  "delegation",
  "cronjob",
  "kanban",
  "web",
  "search",
  "x_search",
  "vision",
  "image_gen",
  "video",
  "video_gen",
  "tts",
  "connections",
  "project",
  "desktop_ui",
  "catalog",
  "clarify",
];

function hermesProfilesConfig(
  environment: Environment,
  managedAgent: ManagedAgentConfig | undefined,
): HermesProfilesConfig | undefined {
  const home = optional(environment, "HERMES_PROFILES_HOME");
  if (!home) return undefined;
  // Which Bots get a profile is read from the database (every remote agent), not from a list here.
  const mcpToken =
    optional(environment, "HERMES_MCP_TOKEN") ?? managedAgent?.token;
  if (!mcpToken)
    throw new Error(
      "HERMES_PROFILES_HOME needs MANAGED_AGENT_TOKEN or HERMES_MCP_TOKEN for the profile's MCP header.",
    );
  const override = optional(environment, "HERMES_DISABLED_TOOLSETS");
  const disabledToolsets =
    override !== undefined
      ? override
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean)
      : HERMES_PROFILE_DISABLED_TOOLSETS;
  const bridgeHost = optional(environment, "HERMES_BRIDGE_HOST");
  const installation = optional(environment, "HERMES_INSTALLATION");
  let disconnect: HermesProfilesConfig["disconnect"];
  if (installation) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(installation))
      throw new Error(
        "HERMES_INSTALLATION must be a lowercase slug of letters, digits and hyphens.",
      );
    const containerName =
      optional(environment, "HERMES_GATEWAY_CONTAINER") ??
      `openbot-hermes-${installation}`;
    if (containerName !== `openbot-hermes-${installation}`)
      throw new Error(
        `HERMES_GATEWAY_CONTAINER must be openbot-hermes-${installation}.`,
      );
    disconnect = { installation, containerName };
  } else if (optional(environment, "HERMES_GATEWAY_CONTAINER")) {
    throw new Error("HERMES_GATEWAY_CONTAINER needs HERMES_INSTALLATION.");
  }
  return {
    home,
    mcpToken,
    disabledToolsets,
    ...(bridgeHost ? { bridgeHost } : {}),
    ...(disconnect ? { disconnect } : {}),
  };
}

/**
 * How far one Bot handing work to another may go.
 *
 * NUMBERS A DEPLOYMENT CHOOSES, not constants. A small team and a company running this across
 * departments want different answers, and neither should have to edit code to get one.
 *
 * Both defaults are deliberately mean. A hop costs a whole agent turn at the other end, fan-out
 * shapes cost several times a single run because each Bot spends its own full budget, and on a
 * cluster a hop to a Bot whose computer is asleep also pays a pod resume. One level of delegation is
 * what most systems allow by default, and a deployment that wants more can say so.
 */
export type HandoffCaps = {
  /** How many Bots deep a chain may go. `0` switches the whole capability off. */
  maxDepth: number;
  /** How many other Bots one run may address. */
  maxPerRun: number;
};

/**
 * Which requests a single-user deployment admits as its one administrator.
 *
 * `thisMachineOnly` is true for a server running on the person's own machine (OpenBot Desktop,
 * `scripts/start.sh`, `bun run dev`) with no address beyond it configured: only a caller connecting
 * from this machine's loopback is the administrator. False in a container, where every caller arrives
 * through the engine's network and none of them is on loopback, and wherever the operator named an
 * address on their network, which is them saying other machines reach it.
 *
 * `hosts` are the names, besides this machine's loopback names, a request may be addressed to: the
 * hosts of the configured URLs. A request addressed to any other name is a page whose name an attacker
 * pointed at this machine (DNS rebinding), which is same-origin with itself and sends no telling
 * `Origin`. Where `thisMachineOnly` is false, any IP address is accepted too: a name can be rebound,
 * an address typed into the browser cannot.
 */
export type SingleUserAccess = {
  thisMachineOnly: boolean;
  hosts: string[];
};

/**
 * The secret that lets the Turno app be the administrator on its own machine (#425).
 *
 * A file is preferred over the environment, so the running server can reread it after a rotation
 * without a restart and the value is not left in the process environment of every service. The
 * file is read and checked in `install-token.ts`; this type only says where it is.
 */
export type InstallConfig = {
  /** Path to a regular file held by the API's user, 0400 where the platform allows it. */
  file?: string;
  /** Compatibility for scripts and tests that do not have a file. Never logged. */
  token?: string;
};

export type StripeConfig = {
  secretKey: string;
  webhookSecret?: string;
  publishableKey?: string;
};

/**
 * Onde os bytes dos anexos moram.
 *
 * AUSENTE É O PADRÃO: o `bytea` do Postgres, como sempre foi. `s3` move os bytes para um bucket
 * compatível com a API S3 (MinIO, R2, Wasabi, AWS) e libera o teto de 100 MB por arquivo. As
 * credenciais são lidas do ambiente e ficam só na memória; nunca entram em log, banco ou resposta.
 * O formato dos nomes de variável segue o upstream MIT (CopilotKit/OpenBot v1.1.1); ver
 * `THIRD_PARTY_NOTICES.md`.
 */
export type FilesConfig = {
  driver: "s3";
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  /** Sempre termina com `/`; vazio quando o operador quer a raiz do bucket. */
  prefix: string;
  accessKeyId?: string;
  secretAccessKey?: string;
};

export type DeploymentConfig = {
  /**
   * Browser extension ids OpenBot trusts as the Recorder besides its own fixed id, for a fork or a
   * build signed with another key. From OPENBOT_RECORDER_EXTRA_EXTENSION_IDS, never from NODE_ENV.
   */
  recorder: { extraExtensionIds: string[] };
  /** Optional environment default. A saved Admin setting takes precedence. */
  learning?: LearningTarget;
  /**
   * Whether OpenBot assigns the Intelligence project's `openbot` Learning container as the default
   * when nobody has chosen one (learning/auto-assign.ts). On unless OPENBOT_LEARNING_AUTO_ASSIGN is
   * "false" or "0". A container CPK_INTELLIGENCE_LEARNING_CONTAINER_ID names stands it aside once
   * Intelligence confirms it has that container; one it does not have is ignored, and this assigns
   * as though nothing was named. It never overrides a saved Admin setting. It creates the container
   * only with a credential that can (see `learningSetup`), never with the runtime key.
   */
  learningAutoAssign: boolean;
  /**
   * A credential that can create Learning containers, for a deployment whose operator supplied one.
   *
   * The runtime key cannot: Intelligence creates containers for a person's session, a CopilotKit CLI
   * login, or, on a CopilotKit local evaluation install only, a service token. The server holds
   * neither of the first two, so this is the service token, sent as `x-copilotkit-ei-service-token`
   * to `/api/learning/projects/:projectId/containers` with the project it belongs to. Both or
   * neither: a token without its project is refused at startup.
   */
  learningSetup?: { serviceToken: string; projectId: string };
  /**
   * Memory sources and background research OpenBot switches on for each person (memory/defaults.ts).
   * Both on unless OPENBOT_MEMORY_SOURCE_DEFAULTS or OPENBOT_PROACTIVE_DEFAULTS is "false" or "0".
   * Switching either off stops new defaults and leaves every existing row as it is.
   */
  memoryDefaults: { sources: boolean; research: boolean };
  /** Audio configuration is independent of agent model providers. */
  transcription?: TranscriptionConfig;
  voice?: VoiceConfig;
  /** Object storage for attachments, when the operator configured one. */
  files?: FilesConfig;
  /** The port the API listens on. Named `PORT` or `SERVER_PORT`; see `serverPort`. */
  port: number;
  /**
   * The listener the Mac bridge delivers the phone's requests to (#302). Absent is the local-only
   * server; when present, 3002 is remote by construction and 3001 keeps its local rules.
   */
  remoteSurface?: RemoteSurfaceSettings;
  /** The signaling central's WebSocket URL (#302), when this account has one. */
  signalingUrl?: string;
  databaseUrl: string;
  keyEncryptionKey: string;
  /**
   * Authentication for the bundled Bot and/or the installed picked harness.
   *
   * The bundled endpoint is optional: plan credentials can run a picked harness without it.
   * Its presence, not this auth configuration, determines whether a bundled Bot is available.
   */
  managedAgent?: ManagedAgentConfig;
  /** One Hermes profile per Bot, when the Hermes home is mounted here. */
  hermesProfiles?: HermesProfilesConfig;
  /**
   * Private addresses an agent may be registered at, named one at a time.
   *
   * WHY THIS EXISTS. `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` is a floor, not a permission: it opens this
   * deployment's whole network, to browsing and to agent endpoints alike, which is why a production
   * deployment refuses to start with it on. That left bring-your-own-agent — a headline capability —
   * unusable in the image people are told to deploy, because a company's own agent legitimately lives
   * at an internal address and the only way to reach it was to drop the floor.
   *
   * So the address is named instead. Nothing else is opened, browsing is not widened, and the
   * never-allowed list is still checked first, so the metadata address cannot be named back in.
   * Empty by default, which is the same posture as before for anybody who does not set it.
   */
  agentEndpointAllowedHosts: ReadonlySet<string>;
  /**
   * The name this server's container reaches the person's machine by, from
   * `OPENBOT_THIS_MACHINE_HOST`. OpenBot Desktop sets it (`host.docker.internal`), because there the
   * server runs in a container and `127.0.0.1` is the container, so an agent the person registers on
   * their own loopback is dialled through this name (`onThisMachine` in agents/endpoint.ts). Absent
   * wherever the server is a host process or hosted, and nothing is translated.
   */
  thisMachineHost?: string;
  /**
   * What this deployment calls itself, when more than one shares an Intelligence project.
   *
   * Absent, the tenant package's id stands in, which separates deployments running different
   * packages but not a copy of one running alongside the original. See channels/thread-identity.ts.
   */
  deploymentId: string | undefined;
  /**
   * The OpenBot release this server runs, such as `v0.3.1`, from OPENBOT_BUILD_VERSION: release CI
   * bakes it into the image, and OpenBot Desktop sets it from the release it installed. Absent in
   * development and in a local image build.
   */
  version?: string;
  /**
   * The oldest release of each Turno app this server still serves, from
   * `TURNO_MINIMUM_CLIENTS` (or the upstream spelling `OPENBOT_MINIMUM_CLIENTS`), as
   * `web=1.2.0,desktop=1.3.0`. Empty means every app is served, which is the default: a
   * deployment is not made to refuse its own apps by upgrading.
   */
  minimumClients: MinimumClients;
  /**
   * Where an app below the minimum sends somebody to update it, from `TURNO_DOWNLOAD_URL`.
   * The product's own site by default, never a link an operator has to remember to set.
   */
  appDownloadUrl: string;
  /**
   * The key this deployment talks to Composio with, the broker that holds people's accounts for a
   * few hundred apps so a Bot can act in Gmail or Slack without an OAuth client of this
   * deployment's own registered with each of them.
   *
   * Optional, and undefined is the ordinary state rather than a degraded one. A deployment that has
   * not bought Composio is not a deployment missing something: there is nothing to connect, nothing
   * to grant and no Composio tool for a Bot to call, what remains on screen is one row that goes
   * nowhere under More apps on the admin Plugins page naming this variable, and nothing else it does
   * is any worse for that.
   *
   * Nothing here validates the key. There is no shape to check it against and no call worth making
   * at boot to find out, so the first real request is what says whether it works — which is also
   * where a key that was revoked last week would have surfaced regardless.
   */
  composioApiKey: string | undefined;
  /** GitHub App user sign-in, so people can link their GitHub account. Both or neither of GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET. */
  githubApp?: GithubAppConfig;
  /**
   * The Arcade API key, from `ARCADE_API_KEY`. Unset is the ordinary state. Trimmed and never
   * validated here, for the same reason as `composioApiKey`.
   */
  arcadeApiKey: string | undefined;
  /**
   * Which tool broker the operator asked for, from `OPENBOT_BROKER_PROVIDER`. Only read and
   * validated here: which provider is active is decided elsewhere. Unset is `undefined`.
   */
  brokerProvider: BrokerProvider | undefined;
  /**
   * Where this deployment is reached from outside, with no trailing slash.
   *
   * Needed because an OAuth redirect URI has to match what an administrator registered with the
   * vendor character for character, and it is shown on the Plugins page for them to copy. Built from
   * configuration rather than from the incoming request: a redirect URI assembled out of a Host
   * header is one an attacker has a say in.
   *
   * `OPENBOT_PUBLIC_URL` when set, otherwise `BETTER_AUTH_URL`, which is the same public address for
   * every deployment that has real sign-in. Undefined only where neither exists, which is a local
   * deployment running without authentication — and there is nothing to connect there anyway.
   */
  publicUrl: string | undefined;
  /**
   * Transactional email: the Resend key when there is one, the sender every message carries, and an
   * optional reply-to.
   *
   * `apiKey` absent is a real deployment shape, not an error: the server then uses the log transport,
   * which records that a message would have gone out and never sends one. The key is read from the
   * environment and never written to the database, a log line or a screen.
   */
  email: {
    apiKey?: string;
    from: string;
    replyTo?: string;
    /** Addresses notified when a waitlist or business trial form is submitted. */
    waitlistNotifyTo?: string[];
  };
  /**
   * The key Bots' browsers sign their requests with, and the address its public half is published
   * under. Undefined when Web Bot Auth is off; see `web-bot-auth.ts` for when that is.
   */
  webBotAuth?: WebBotAuth;
  /**
   * Where the browser app is served from, with no trailing slash.
   *
   * Separate from {@link DeploymentConfig.publicUrl} because they are genuinely two addresses: the
   * app is a Vite process on its own port locally, and the API is another. An OAuth callback lands on
   * the API and has to send the person back to a page, so a relative redirect would put them on the
   * API's origin, where no page exists.
   *
   * `OPENBOT_APP_URL` when set, otherwise the first `TRUSTED_ORIGINS` entry, which is already defined
   * as where the app is served from. Falls back to the API's own public URL, which is right for a
   * deployment serving both from one origin.
   */
  appUrl: string | undefined;
  /**
   * Where the installation's own model choice and key live, at mode 0600.
   *
   * A file rather than a database row because the key may not reach Postgres (B3). Absent would
   * leave the B3 routes with nowhere to write, so the loader always names one:
   * `OPENBOT_MODEL_SETTINGS_FILE`, or `model-settings.env` under the Hermes home when this
   * deployment provisions profiles, or under `~/.openbot`.
   */
  modelSettingsFile: string;
  /**
   * The Web application client "Sign in with Google" uses for the deployment's model account.
   *
   * Separate from the desktop app's client and from `oauth.google`, which signs people in to
   * OpenBot. All three can live in one Google Cloud project, but they are different clients with
   * different callbacks and scopes. Absent leaves the capability off and the route unmounted, which
   * is the honest answer for a deployment that has not registered the client.
   */
  googleModelOAuth?: {
    clientId: string;
    clientSecret: string;
    quotaProject: string;
    redirectUrl: string;
  };
  tenantPackageDirectory: string;
  /**
   * Whether "Agentes prontos" shows how many times each template was installed and its rating
   * (`OPENBOT_TEMPLATE_STATS=true`). Off by default: the rating has no source until the beta, and a
   * screen that showed an empty or made-up number would be worse than showing none. The fields are
   * in the API either way (null while off), so turning it on is a switch and not a release.
   */
  templateStats?: boolean;
  runtime: RuntimeCapabilities;
  /**
   * How long a Bot's stream may say nothing before this deployment ends the turn, in milliseconds.
   *
   * Zero means no watchdog, and an unset variable means zero. A turn that is ended is a turn
   * somebody loses, so a deployment that has not said it wants that gets the behaviour it already
   * had. `.env.example` ships a value, so a new clone starts with the watch on and an upgraded
   * deployment does not acquire it without being asked.
   */
  agentStallTimeoutMs: number;
  /**
   * How long a subagent run may go without any new stream event, tool call, or command output
   * before it is stopped and reported (#674). Five minutes by default. 0 disables the
   * subagent-specific watchdog; the generic headless-turn ceiling of `TURN_LIMITS.turnInactivityMs`
   * (15 minutes) still applies.
   */
  subagentInactivityMs: number;
  /**
   * How many days of audit trail this deployment keeps, or undefined to keep everything.
   *
   * Undefined by default. Deleting somebody's audit trail because a default said so is the worse of
   * the two failures, and a deployment that has not thought about retention should keep everything
   * until it has.
   */
  auditRetentionDays: number | undefined;
  oauth: {
    google?: { clientId: string; clientSecret: string };
  };
  auth?: AuthConfig;
  /** Customer OpenBot authority for employee desktop sessions, separate from Intelligence. */
  organizationAuthUrl?: string;
  /**
   * Admit everybody as one fixed administrator instead of requiring sign-in.
   *
   * True only when no identity provider is configured. See auth/dev-actor.ts for what stops this
   * reaching somewhere other people can get to.
   */
  singleUser: boolean;
  /**
   * Which requests single-user mode admits as its administrator. Undefined unless {@link singleUser}.
   *
   * The flag says there is one person. It cannot say that every request is theirs, and before this,
   * every request was: a page on any website could drive the install, anybody on the same network
   * could reach it, and a name an attacker controls could be pointed at it. See `request-trust.ts`.
   */
  singleUserAccess?: SingleUserAccess;
  /**
   * The install secret the app presents, when the deployment has one (#425). Undefined on a host
   * development server with no secret, where the old loopback rule still answers for `bun run dev`;
   * in a container, or wherever a file/token is configured, it is mandatory.
   */
  install?: InstallConfig;
  /**
   * The origins this deployment's own pages are served from, besides the server's own: the public URL,
   * the app's URL, `TRUSTED_ORIGINS`, and in single-user mode the app's port on this machine's loopback
   * names and on each of those addresses' hosts. A browser request from any other origin may read nothing
   * and change nothing (`request-trust.ts`).
   *
   * Origins, not URLs: `scheme://host:port`, as a browser writes its `Origin` header.
   */
  browserOrigins: string[];
  /** Which product this is. `personal` requires single-user mode and the one shared computer. */
  edition: Edition;
  /**
   * The people allowed to register their own Mac as a computer (#389).
   *
   * USER ids, not organizations: the Turno has one directory and no per-organization setting to
   * read (review: "erro do meu pedido"). A LIST rather than a boolean, and empty rather than false,
   * because the feature is for named people — a deployment that wrote none gets the routes
   * unmounted and no socket at all.
   */
  computerDeviceUserIds: string[];
  /**
   * Stripe in test or live mode. Absent is the ordinary state before billing is configured; the
   * checkout then answers `billing_not_configured`, and the paywall stays off (`paywallEnforce`).
   */
  stripe?: StripeConfig;
  /** This is the hosted cloud product; only there can the paywall apply. */
  cloud: boolean;
  /**
   * Whether the cloud paywall is enforced. Off by default and until #259 has a working checkout;
   * `cloud` alone must not start refusing runs.
   */
  paywallEnforce: boolean;
  /** Names OpenBot on the analytics the runtime already sends. Off with OPENBOT_ACCESSIBILITY_DISABLED. */
  accessibility: boolean;
  /**
   * Whether a Bot may answer with an interface it wrote itself.
   *
   * This is not the component catalogue. A component is something this deployment holds: it was
   * either compiled into the build or authored in the playground, an administrator granted it to a
   * Bot, and all a Bot decides is which of them to draw. Here there is nothing to grant, because
   * there is nothing yet — the Bot writes the markup, the styles and the script for this one answer,
   * and they are gone when the conversation moves on.
   *
   * A deployment switch rather than a per-Bot grant because the SDK offers no seam for one. The
   * interface is painted from activity events that only the runtime middleware emits, and the tool
   * the model calls is registered by the browser for every Bot the moment that middleware is on.
   * Narrowing the middleware to some Bots would leave the rest able to call the tool and draw
   * nothing at all, which is a worse answer than never offering it.
   *
   * On by default. A deployment that cannot allow generated interfaces can explicitly opt out with
   * OPENBOT_GENERATIVE_UI=false or OPENBOT_GENERATIVE_UI=0.
   *
   * What it runs is sandboxed by the SDK, in an iframe with no same-origin access to this app, so a
   * generated interface reaches this deployment's data only through what the host hands it. This
   * deployment hands it nothing. It can load libraries from a CDN, which is the part a deployment
   * that must not reach the public internet from a browser tab needs to weigh.
   */
  generativeUi: boolean;
  /**
   * Whether the signed-in app shows the banner offering help self-hosting OpenBot.
   *
   * On by default, because a fresh clone is somebody evaluating the template. A fork that runs
   * OpenBot for its own organization turns it off with OPENBOT_SELF_HOST_BANNER=false or
   * OPENBOT_SELF_HOST_BANNER=0, since its people have nothing to self-host. This is the operator's
   * switch only; a deployment on a paid Intelligence plan hides the bar too (self-host-banner.ts).
   */
  selfHostBanner: boolean;
  /**
   * Where the built app is, when this process serves it.
   *
   * Set in a container image that carries both. Unset in development, where Vite serves the app and
   * proxies the API here, so the server stays an API and nothing shadows a route.
   */
  appDistDir?: string;
  /**
   * The Bot computer. Absent means the feature is off and its routes are not mounted, rather than
   * mounted and failing: a capability that is not configured should be missing, not broken.
   */
  computer?: ComputerConfig;
  /**
   * The computer that runs people's own OpenBot browsers here when it is not the Bots' (`OPENBOT_BROWSER_URL`): a
   * host-side local Chrome computer (`scripts/start-local-chrome-computer.ts`), so a person's browser is a window on
   * their own desktop while Bots' computers stay where they are. Called with the same COMPUTER_TOKEN as every computer.
   * Absent, the Bots' computer provider runs people's browsers too, shown in the page.
   */
  browser?: { url: string; token?: string };
  /** How far one Bot handing work to another may go. */
  handoff: HandoffCaps;
  /**
   * The secret a Bot presents when it calls a tool back through this server.
   *
   * A framework Bot runs its own tool loop, in its own process, which is what makes it a real
   * harness rather than a shape the browser drives. It still may not reach a vendor directly: it
   * calls here, and here is where the grant, the policy and the audit row are. This is what tells
   * that call apart from anybody else on the network.
   *
   * Absent means no Bot may call tools back, and a deployment that wanted them gets a refusal rather
   * than an open door.
   */
  agentToolToken?: string;
  /**
   * The secret the worker presents when it hands a routine run back to this server.
   *
   * Absent means the internal routines endpoint refuses everything, which is the correct state of a
   * deployment with no worker — a deployment that has not asked for scheduled turns should not have a
   * door for them standing open.
   */
  workerSharedSecret?: string;
};

type Environment = Record<string, string | undefined>;

/**
 * The caps, read from the environment, refusing anything that is not a whole number at least zero.
 *
 * Refused rather than coerced. A cap is a safety number, and a deployment that typed `two` and got
 * the default would believe it had set one: the failure has to be at start-up where somebody is
 * looking, not at the first loop.
 */
function handoffCaps(environment: Environment): HandoffCaps {
  const read = (name: string, fallback: number): number => {
    const raw = optional(environment, name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a whole number of zero or more`);
    }
    return value;
  };
  return {
    // One level of delegation, which is what most systems allow before anybody asks for more.
    maxDepth: read("BOT_HANDOFF_MAX_DEPTH", 1),
    maxPerRun: read("BOT_HANDOFF_MAX_PER_RUN", 3),
  };
}

function required(environment: Environment, name: string): string {
  const value = environment[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured`);
  }
  return value;
}

function optional(environment: Environment, name: string): string | undefined {
  return environment[name]?.trim() || undefined;
}

/**
 * How this deployment sends transactional email.
 *
 * THE RESEND TEST DOMAIN IS THE DEFAULT SENDER, because it works before a deployment owns a domain:
 * `onboarding@resend.dev` only delivers to the address the Resend account belongs to, which is the
 * right shape for the one test the CEO approved. A real domain is one environment variable away and
 * the admin screen says which of the two is in use.
 */
function emailConfig(environment: Environment): DeploymentConfig["email"] {
  const apiKey = optional(environment, "RESEND_API_KEY");
  const from =
    optional(environment, "OPENBOT_EMAIL_FROM") ??
    "Turno <onboarding@resend.dev>";
  const replyTo = optional(environment, "OPENBOT_EMAIL_REPLY_TO");
  const rawNotify = optional(environment, "OPENBOT_WAITLIST_NOTIFY_TO");
  const waitlistNotifyTo = rawNotify
    ? rawNotify
        .split(",")
        .map((address) => address.trim())
        .filter(Boolean)
    : undefined;
  return {
    ...(apiKey ? { apiKey } : {}),
    from,
    ...(replyTo ? { replyTo } : {}),
    ...(waitlistNotifyTo && waitlistNotifyTo.length > 0
      ? { waitlistNotifyTo }
      : {}),
  };
}

function stripeConfig(environment: Environment): StripeConfig | undefined {
  const secretKey =
    optional(environment, "STRIPE_SECRET_KEY") ??
    optional(environment, "STRIPE_SECRET_KEY_TEST");
  if (!secretKey) return undefined;
  return {
    secretKey,
    ...(optional(environment, "STRIPE_WEBHOOK_SECRET")
      ? { webhookSecret: optional(environment, "STRIPE_WEBHOOK_SECRET") }
      : {}),
    ...((optional(environment, "STRIPE_PUBLISHABLE_KEY") ??
    optional(environment, "STRIPE_PUBLISHABLE_KEY_TEST"))
      ? {
          publishableKey:
            optional(environment, "STRIPE_PUBLISHABLE_KEY") ??
            optional(environment, "STRIPE_PUBLISHABLE_KEY_TEST"),
        }
      : {}),
  };
}

function brokerProvider(environment: Environment): BrokerProvider | undefined {
  const raw = optional(environment, "OPENBOT_BROKER_PROVIDER");
  if (raw === undefined) return undefined;
  if (raw !== "composio" && raw !== "arcade") {
    throw new Error(
      `OPENBOT_BROKER_PROVIDER must be "composio" or "arcade", got "${raw}". Leave it unset to choose by which API key is configured.`,
    );
  }
  return raw;
}

/**
 * Whether this deployment says it is in production, which is what the two hard refusals turn on.
 *
 * ONE PLACE, BECAUSE THE TWO GATES DID NOT AGREE. Both refuse a local-only setting on a deployed
 * server — the example encryption key, and private-host browsing — and both compare `NODE_ENV`
 * against `"production"`. The private-hosts gate read it through `optional`, so the comparison
 * trimmed; the key gate compared `environment.NODE_ENV` raw.
 *
 * Both sides of that comparison come out of the same file. `NODE_ENV=production ` with a trailing
 * space — invisible in an env file, and preserved verbatim by Docker's `env_file` and by every
 * hosting dashboard with a text box — therefore tripped one refusal and slipped past the other. The
 * one it slipped past is the one that decides whether the credential vault may be encrypted with a
 * key printed in this repository.
 *
 * A helper rather than a second `optional` call, so the next gate that needs this question cannot
 * pick the wrong way to ask it.
 */
function isProduction(environment: Environment): boolean {
  return optional(environment, "NODE_ENV") === "production";
}

/**
 * The key in `.env.example`, which every clone of this repository starts with.
 *
 * It is a valid key, which is the whole problem: it is the right length and the right encoding, so
 * nothing about it fails a check. A deployment that never changed it encrypts its credential vault
 * with a key printed in a public repository, and looks exactly like one that did.
 */
const PLACEHOLDER_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function keyEncryptionKey(environment: Environment): string {
  const value = required(environment, "KEY_ENCRYPTION_KEY");
  const decoded = Buffer.from(value, "base64");

  if (decoded.byteLength !== 32 || decoded.toString("base64") !== value) {
    throw new Error("KEY_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  }

  /**
   * Refused in production, warned everywhere else. The placeholder is convenient locally and public
   * in any deployment.
   */
  if (value === PLACEHOLDER_KEY) {
    if (isProduction(environment)) {
      throw new Error(
        "KEY_ENCRYPTION_KEY is still the example key from .env.example, which is public. Generate one with: openssl rand -base64 32",
      );
    }
    console.warn(
      "KEY_ENCRYPTION_KEY is the example key from .env.example, which is public. Fine locally. Generate a real one before deploying: openssl rand -base64 32",
    );
  }

  return value;
}

/**
 * Whether this deployment may run with no sign-in at all.
 *
 * {@link singleUserEnabled} answers whether somebody ASKED for it, and the flag is how they say so.
 * That design is deliberate and stays: `single-user.test.ts` pins it, and the boot comment in
 * `.github/workflows/ci.yml` says the same thing in the same words. This asks the second question
 * the flag cannot answer, which is not "is this production" but "can anybody else reach it".
 *
 * NOT `NODE_ENV`. It looks like the signal and is not one here: `Dockerfile` sets
 * `NODE_ENV=production` for every container and `openbot.commonEnv` sets it for every chart
 * install, including the local trial the chart's own `validation.yaml` offers. Gating on it would
 * refuse a mode the chart advertises and would fail the image-boot job in CI, which runs exactly
 * this combination on purpose.
 *
 * The chart already asks the right question twice, and this is the same question moved to where a
 * deployment that never goes near Helm is also asked it:
 *
 *   config.singleUser + a LoadBalancer with no source ranges -> refused
 *   config.singleUser + config.publicUrl                     -> refused
 *
 * So: one administrator and no sign-in is a thing you run where only you can reach it. A public
 * URL, or a trusted origin that is not loopback, says somebody else can. `.env.example` ships the
 * flag on so a clone runs, and README's "Deploy it" hands that same `.env` to `docker run`; what
 * separates those two is an address, which is what this reads.
 */
function singleUserAllowed(
  environment: Environment,
  hasProvider: boolean,
): boolean {
  if (!singleUserEnabled(environment, hasProvider)) return false;

  const reachable = [
    optional(environment, "OPENBOT_PUBLIC_URL"),
    optional(environment, "OPENBOT_APP_URL"),
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
  ].filter((value): value is string => value !== undefined);

  const published = reachable.filter((value) => reachOf(value) === "public");
  if (published.length > 0) {
    throw new Error(
      `OPENBOT_SINGLE_USER admits every request as one administrator with no sign-in, so it cannot be combined with an address the public internet reaches: ${published.join(", ")}. Configure GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL, or serve it somewhere only you reach.`,
    );
  }

  /*
   * A private address is allowed and said out loud. index.ts already warns every boot that there is
   * no sign-in; what it cannot say, because it never reads an address, is that this one is carried
   * beyond the machine. Whoever is on that network is an administrator here.
   */
  const shared = reachable.filter((value) => reachOf(value) === "private");
  if (shared.length > 0) {
    console.warn(
      `OPENBOT_SINGLE_USER admits every request as one administrator with no sign-in, and this deployment answers on an address beyond this machine: ${shared.join(", ")}. Anybody on that network is that administrator. Configure a sign-in provider before anybody else is on it.`,
    );
  }

  return true;
}

/**
 * Which requests single-user mode admits. See {@link SingleUserAccess}.
 *
 * WHERE THE SERVER RUNS IS SAID BY THE IMAGE, NOT GUESSED. `OPENBOT_IN_CONTAINER=true` is set by both
 * Dockerfiles that run this server (`server/Dockerfile`, used by Compose and the chart, and the
 * one-container `Dockerfile`), so every container gets it without anybody writing it down, and every
 * other way of starting the server (OpenBot Desktop, `scripts/start.sh`, `bun run dev`) does not.
 * The default is the strict one: a server nobody said is in a container admits only this machine.
 * Inside a container that would refuse everybody, because the engine's proxy is the peer of every
 * request, which is the one place the flag is needed and the one place it is always present.
 */
function singleUserAccess(environment: Environment): SingleUserAccess {
  const inContainer = optional(environment, "OPENBOT_IN_CONTAINER") === "true";
  const hosts = new Set<string>();
  for (const address of deploymentAddresses(environment)) {
    try {
      const { hostname } = new URL(address);
      if (hostname) hosts.add(hostname.toLowerCase().replace(/\.+$/, ""));
    } catch {
      // singleUserAllowed has already refused an address that does not parse.
    }
  }
  return {
    thisMachineOnly:
      !inContainer && addressesBeyondThisMachine(environment).length === 0,
    hosts: [...hosts],
  };
}

/**
 * Where the install secret is, if this deployment has one (#425).
 *
 * NOT READ HERE. `install-token.ts` reads the file on every check, so a rotation written by the
 * app takes effect without a restart. This only records the source: a file wins over the
 * environment, and neither value is ever logged.
 */
function installConfig(environment: Environment): InstallConfig | undefined {
  const file = optional(environment, "OPENBOT_INSTALL_TOKEN_FILE")?.trim();
  const token = optional(environment, "OPENBOT_INSTALL_TOKEN")?.trim();
  if (!file && !token) return undefined;
  return {
    ...(file ? { file } : {}),
    ...(token ? { token } : {}),
  };
}

/**
 * The origins this deployment's own pages are served from. See {@link DeploymentConfig.browserOrigins}.
 *
 * In single-user mode the app's port as well, on all three loopback names, whatever else is configured,
 * because that is where OpenBot Desktop and `scripts/start.sh` open it, and on the host of every configured
 * address, because that is where another machine opens it once one is configured
 * (`OPENBOT_PUBLIC_URL=http://192.168.1.10:3001` puts the app at `http://192.168.1.10:3010`). The app's
 * servers proxy API calls to this one, so the browser's `Origin` names the app's port and the request's
 * `Host` this server's, and the socket the app opens in development goes straight to this port from the
 * app's origin. Only that port on those hosts: another port, or another host, is still another site.
 */
function browserOrigins(
  environment: Environment,
  input: {
    publicUrl: string | undefined;
    appUrl: string | undefined;
    auth: AuthConfig | undefined;
    singleUser: boolean;
  },
): string[] {
  const appPort = listenPort(environment.APP_PORT, 3010);
  const port = appPort.ok ? appPort.port : 3010;
  const configured = [
    input.publicUrl,
    input.appUrl,
    input.auth?.baseUrl,
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
    ...(input.auth?.trustedOrigins ?? []),
  ].flatMap((value) => {
    if (!value) return [];
    try {
      const url = new URL(value);
      return url.origin === "null" ? [] : [url];
    } catch {
      // Not an origin anybody's browser could send.
      return [];
    }
  });
  const origins = new Set(configured.map((url) => url.origin));
  if (input.singleUser) {
    for (const host of [
      new URL("http://127.0.0.1"),
      new URL("http://localhost"),
      new URL("http://[::1]"),
      ...configured,
    ]) {
      const app = new URL(host.origin);
      app.port = String(port);
      origins.add(app.origin);
    }
  }
  return [...origins];
}

/**
 * How far an address reaches, which is the question `OPENBOT_SINGLE_USER` actually turns on.
 *
 * Not two answers but three, because the middle one is most of the deployments this flag exists
 * for. "No sign-in, one administrator" is a thing people run on a home server at `192.168.1.10`,
 * over Tailscale at `100.something`, on a VPN, or at `openbot.local`. None of those is loopback and
 * none of them is a stranger's to reach, so refusing them would refuse the feature's own audience
 * while the operator's only recourse is to turn off the flag that describes what they are doing.
 *
 * A routable public address is the different thing, and it is the one that refuses.
 *
 * UNPARSEABLE COUNTS AS PUBLIC, and so does an unrecognised name. A value nobody could read is not
 * a value anybody checked, and the safe reading of "I cannot tell" is never "it is fine".
 */
type Reach = "loopback" | "private" | "public";

function reachOf(raw: string): Reach {
  let bare: string;
  try {
    bare = new URL(raw).hostname.toLowerCase();
  } catch {
    return "public";
  }
  bare = bare.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare) return "public";

  // The one definition the app's own servers use too, so the address that decides whether this mode is
  // allowed is the address that decides who it admits and where the app listens.
  if (isLoopbackHost(bare)) return "loopback";

  if (bare.includes(":")) {
    // fc00::/7 is the unique local range and fe80::/10 the link-local one. Both are unroutable on
    // the public internet, which is the only property being asked about here.
    return /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare) ? "private" : "public";
  }

  const octets = bare.split(".");
  if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
    const [a, b] = octets.map(Number) as [number, number, number, number];
    const privateV4 =
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      // 169.254/16 is link-local, and 100.64/10 is the carrier-grade NAT range Tailscale hands out.
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
    return privateV4 ? "private" : "public";
  }

  // A name rather than an address. `.local` is mDNS, `.internal` and `.home.arpa` are reserved for
  // exactly this, and a single label with no dot at all is a LAN name that no public resolver
  // answers. Anything else is a name somebody could look up.
  const privateName =
    !bare.includes(".") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".lan") ||
    bare.endsWith(".home.arpa");
  return privateName ? "private" : "public";
}

function url(environment: Environment, name: string): string | undefined {
  const value = optional(environment, name);
  if (!value) {
    return undefined;
  }

  try {
    new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
  return value;
}

function optionalHttpUrl(
  environment: Environment,
  name: string,
): URL | undefined {
  const value = optional(environment, name);
  if (!value) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }

  return parsed;
}

/**
 * The Bot in the box, if this deployment has one.
 *
 * A URL with no token would send unauthenticated calls to a Bot that refuses them, so that half
 * alone refuses to start. A token with no URL is the leftover `scripts/start.sh` writes into
 * `.env`; it names nothing and is ignored, so a one-container image can boot from that file.
 */
function managedAgentConfig(
  environment: Environment,
): ManagedAgentConfig | undefined {
  const endpoint = optionalHttpUrl(environment, "MANAGED_AGENT_AG_UI_URL");
  // BYO writes a URL too, but does not run our image or hold our deployment token.
  const alsoRun = optional(environment, "PICKED_HARNESS_IMAGE")
    ? optionalHttpUrl(environment, "PICKED_HARNESS_URL")
    : undefined;
  const token = optional(environment, "MANAGED_AGENT_TOKEN");
  if (endpoint && !token) {
    throw new Error(
      "MANAGED_AGENT_TOKEN must be set when MANAGED_AGENT_AG_UI_URL is set",
    );
  }
  if (alsoRun && !token) {
    throw new Error(
      "MANAGED_AGENT_TOKEN must be set when an installed PICKED_HARNESS_URL is set",
    );
  }
  if ((!endpoint && !alsoRun) || !token) {
    return undefined;
  }
  /*
   * The harness somebody picked during setup is also an endpoint this deployment runs.
   *
   * It is a container this deployment started, on a port this deployment chose, holding the token
   * this deployment generated — the same relationship the Bot in the box has. It was not getting
   * the token because that was attached by matching one endpoint exactly, so the picked Bot was
   * registered, addressable, routed to, and answered every call with 401. Only visible by asking it
   * something in the window.
   */
  return {
    ...(endpoint ? { endpoint } : {}),
    token,
    ...(alsoRun ? { alsoRun } : {}),
  };
}

function oauthClient(
  environment: Environment,
  provider: "GOOGLE" | "MICROSOFT" | "OKTA",
): OAuthClient | undefined {
  const clientId = optional(environment, `${provider}_OAUTH_CLIENT_ID`);
  const clientSecret = optional(environment, `${provider}_OAUTH_CLIENT_SECRET`);

  // Both or neither. One alone is a half-configured sign-in that fails at the first attempt rather
  // than at start-up, which is the worst moment to discover it.
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      `${provider}_OAUTH_CLIENT_ID and ${provider}_OAUTH_CLIENT_SECRET must be set together`,
    );
  }

  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

function googleModelOAuthConfig(
  environment: Environment,
  publicUrl: string | undefined,
  appUrl: string | undefined,
): DeploymentConfig["googleModelOAuth"] {
  const clientId = optional(environment, "GOOGLE_MODEL_OAUTH_CLIENT_ID");
  const clientSecret = optional(
    environment,
    "GOOGLE_MODEL_OAUTH_CLIENT_SECRET",
  );
  const quotaProject = optional(
    environment,
    "GOOGLE_MODEL_OAUTH_QUOTA_PROJECT",
  );
  /*
   * All three or none. A half-configured client starts and then fails on the person's first click,
   * with Google's own error, which is the worst moment to discover it. Saying which variable is
   * missing at boot is the one place somebody can still fix it.
   */
  if (!clientId && !clientSecret && !quotaProject) return undefined;
  if (!clientId || !clientSecret || !quotaProject)
    throw new Error(
      "GOOGLE_MODEL_OAUTH_CLIENT_ID, GOOGLE_MODEL_OAUTH_CLIENT_SECRET and GOOGLE_MODEL_OAUTH_QUOTA_PROJECT must be set together",
    );
  const redirectUrl =
    optional(environment, "GOOGLE_MODEL_OAUTH_REDIRECT_URL") ??
    (publicUrl
      ? `${publicUrl}/api/admin/model-accounts/google/callback`
      : undefined);
  if (!redirectUrl)
    throw new Error(
      "Google model sign-in needs OPENBOT_PUBLIC_URL (or GOOGLE_MODEL_OAUTH_REDIRECT_URL) so Google can send people back to this server.",
    );
  if (!appUrl)
    throw new Error(
      "Google model sign-in needs OPENBOT_APP_URL (or TRUSTED_ORIGINS) so the callback can return the person to a page.",
    );
  return { clientId, clientSecret, quotaProject, redirectUrl };
}

function githubAppConfig(
  environment: Environment,
  edition: Edition,
): GithubAppConfig | undefined {
  const configuredId = optional(environment, "GITHUB_APP_CLIENT_ID");
  const clientSecret = optional(environment, "GITHUB_APP_CLIENT_SECRET");

  /*
   * A SECRET ALONE IS STILL HALF A CONFIGURATION; A CLIENT ID ALONE IS THE DEVICE FLOW (#571).
   *
   * The web flow trades the code for tokens with the client secret, so a secret without an id is a
   * sign-in that fails at the first attempt. The device flow trades only the public client id and
   * polls from this process, and its refresh is documented to work without the secret when the
   * token came from the device flow — which is why the personal edition can ship a working GitHub
   * with no secret on the person's Mac.
   */
  if (clientSecret && !configuredId) {
    throw new Error("GITHUB_APP_CLIENT_SECRET needs GITHUB_APP_CLIENT_ID");
  }

  // The personal edition carries Turno's own public app so GitHub works on a fresh Mac. Team
  // deployments keep naming their own app, or may name this one explicitly.
  const clientId =
    configuredId ?? (edition === "personal" ? TURNO_GIT_CLIENT_ID : undefined);
  if (!clientId) return undefined;

  return {
    clientId,
    clientSecret: clientSecret ?? null,
    deviceFlow: !clientSecret,
    // Every deployment registers its own app, so the install URL the settings screen opens is
    // built from this slug and never hardcoded. `turnogit` when nothing names another.
    slug: optional(environment, "GITHUB_APP_SLUG") ?? "turnogit",
  };
}

function commaSeparated(environment: Environment, name: string): string[] {
  return (optional(environment, name) ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Microsoft's three multi-tenant audiences, which name no directory.
 *
 * Anything else is a directory this deployment's administrators control, named by GUID or by a
 * verified domain. `organizations` matters as much as `common` here and is the one a hand-written
 * check forgets: Microsoft's own description is that it admits any work or school account in any
 * directory, so a domain allowlist is no more enforceable under it than under `common`.
 *
 * Compared folded, because these arrive from an environment variable and `Common` is the same
 * audience as `common` to Microsoft.
 */
const MULTI_TENANT_AUDIENCES = new Set([
  "common",
  "organizations",
  "consumers",
]);

export function namesNoDirectory(tenantId: string | undefined): boolean {
  return (
    tenantId !== undefined &&
    MULTI_TENANT_AUDIENCES.has(tenantId.trim().toLowerCase())
  );
}

/**
 * Sign-in, if this deployment has an identity provider to sign people in with.
 *
 * Any one of the three turns authentication on. More than one is allowed and is the normal shape
 * for a company mid-migration, where some people are on Entra and some are still on Okta.
 *
 * Every combination that cannot work refuses at start-up rather than at somebody's first attempt to
 * sign in, which is the worst moment to discover it: a provider with half its credentials, a
 * provider with no session secret to mint against, or a session secret configured with no provider
 * to use it.
 */
function authConfig(
  environment: Environment,
  google: OAuthClient | undefined,
): AuthConfig | undefined {
  const microsoft = microsoftAuth(environment);
  const okta = oktaAuth(environment);
  /*
   * Email and password, for a deployment with no directory to point at. Explicit rather than
   * inferred from a session secret: a secret without a provider is a misconfiguration today, and
   * must stay one unless somebody wrote down that passwords are how people get in.
   */
  const password = environment.OPENBOT_PASSWORD_AUTH?.trim() === "true";

  const secret = optional(environment, "BETTER_AUTH_SECRET");
  const baseUrl = url(environment, "BETTER_AUTH_URL");

  if (!google && !microsoft && !okta && !password) {
    if (secret || baseUrl) {
      throw new Error(
        "BETTER_AUTH_SECRET or BETTER_AUTH_URL is set but no identity provider is. Configure GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_*, set OPENBOT_PASSWORD_AUTH=true, or unset both",
      );
    }
    return undefined;
  }
  if (!secret) {
    throw new Error("Sign-in requires BETTER_AUTH_SECRET");
  }
  if (secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
  }
  if (!baseUrl) {
    throw new Error("Sign-in requires BETTER_AUTH_URL");
  }

  /*
   * Somebody has to be an administrator, and only this says who.
   *
   * The role is written from this list and there is no route anywhere that changes one, so a
   * deployment that configures sign-in without it admits everybody as a plain user, shows nobody
   * the admin screens, and offers no way to promote anyone. Refusing at start-up is the only cheap
   * moment to catch that; the expensive one is after the first person has signed in.
   */
  const initialAdminEmails = commaSeparated(
    environment,
    "INITIAL_ADMIN_EMAILS",
  );
  if (initialAdminEmails.length === 0) {
    throw new Error(
      "Sign-in requires INITIAL_ADMIN_EMAILS naming at least one administrator. Nothing else grants the role, and no screen can promote somebody once the deployment is running",
    );
  }

  /**
   * Who may sign in, as distinct from who is an administrator once they have.
   *
   * Normalised through the same function the matcher uses, so a rule cannot mean one thing when
   * written and another when matched.
   */
  const namedDomains = commaSeparated(
    environment,
    "SIGNIN_ALLOWED_EMAIL_DOMAINS",
  );
  const allowedEmailDomains = namedDomains
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== undefined);

  /*
   * Closed beta: a new account has to be on the guest list. Off unless asked for, because the
   * public deployment's gate is the paywall, not this list. The message's link is optional; a
   * deployment without a request form still refuses clearly and tells the person to ask an
   * administrator.
   */
  const signupInviteOnly = ["true", "1", "sim", "yes"].includes(
    optional(environment, "SIGNUP_INVITE_ONLY")?.toLowerCase() ?? "",
  );
  const signupInviteRequestUrl = optionalHttpUrl(
    environment,
    "SIGNUP_INVITE_REQUEST_URL",
  )?.toString();
  /*
   * Guest accounts (#448): an account here is an identity and nothing more. A deployment that turns
   * this on must name its administrators, because they are the only exception — with the flag on
   * and an empty list, nobody could ever administer it, which is a deployment nobody can fix from
   * inside. Refused at boot rather than discovered at the first sign-in.
   */
  const accountsIdentityOnly = ["true", "1", "sim", "yes"].includes(
    optional(environment, "ACCOUNTS_IDENTITY_ONLY")?.toLowerCase() ?? "",
  );
  if (accountsIdentityOnly && initialAdminEmails.length === 0) {
    throw new Error(
      "ACCOUNTS_IDENTITY_ONLY=true needs INITIAL_ADMIN_EMAILS naming at least one administrator: nobody else is given a role, so an empty list leaves the deployment with no way in.",
    );
  }

  /*
   * A list that names nothing is not an empty list, and the difference is every sign-in.
   *
   * `commaSeparated` drops blank entries BEFORE this normalisation rather than after it, so `@`,
   * `.` and `@.` each survive it and then normalise to nothing. That leaves a non-empty list no
   * address can ever match, every visitor refused at the door, and nothing said at boot. The same
   * reasoning INITIAL_ADMIN_EMAILS gives three lines up applies: start-up is the cheap moment to
   * catch it, and somebody's sign-in is the expensive one.
   */
  if (namedDomains.length > 0 && allowedEmailDomains.length === 0) {
    throw new Error(
      "SIGNIN_ALLOWED_EMAIL_DOMAINS is set but names no domain, so every sign-in would be refused. Write it as example.com,example.co.uk",
    );
  }

  /*
   * A list this deployment cannot enforce is worse than no list.
   *
   * `common` is multi-tenant, and OpenBot never sets `requireEmailVerification` or reads
   * `users.emailVerified`, so the address a rule is applied to is one the signing-in tenant's own
   * administrator wrote. Anybody may create a tenant. So an allowlist under `common` refuses the
   * honest and admits the rest, while reading on the Boundaries page as though it were a control.
   *
   * Refused rather than warned BECAUSE the operator has said what they want: they named domains.
   * The warning below is for the deployment that has said nothing, where multi-tenant may well be
   * the intent.
   */
  if (allowedEmailDomains.length > 0 && namesNoDirectory(microsoft?.tenantId)) {
    throw new Error(
      `SIGNIN_ALLOWED_EMAIL_DOMAINS names domains, but MICROSOFT_OAUTH_TENANT_ID is \`${microsoft?.tenantId}\`, which names no directory and admits accounts from any of them: the address the list is checked against is one the signing-in tenant writes for itself, so the list cannot hold. Set your directory GUID.`,
    );
  }

  /*
   * Nothing at all deciding who may sign in, on a deployment that is deployed. A warning rather
   * than a refusal, because a genuinely multi-tenant deployment is a real thing; arriving there by
   * setting nothing is the case worth naming.
   */
  if (
    isProduction(environment) &&
    allowedEmailDomains.length === 0 &&
    namesNoDirectory(microsoft?.tenantId)
  ) {
    console.warn(
      "MICROSOFT_OAUTH_TENANT_ID is unset, so it is `common` and any Microsoft account may sign in, including personal ones, and SIGNIN_ALLOWED_EMAIL_DOMAINS names no domain either. Set your directory GUID, or name the domains you admit.",
    );
  }

  return {
    baseUrl,
    secret,
    trustedOrigins: commaSeparated(environment, "TRUSTED_ORIGINS").length
      ? commaSeparated(environment, "TRUSTED_ORIGINS")
      : /*
         * All three spellings of the same place, because this is an allowlist of what a browser
         * sends and not an address anything dials. `localhost` alone refused a browser pointed at
         * `127.0.0.1:3010`, which is the address the rest of this deployment hands out.
         */
        ["http://127.0.0.1:3010", "http://[::1]:3010", "http://localhost:3010"],
    initialAdminEmails,
    allowedEmailDomains,
    signupInviteOnly,
    ...(signupInviteRequestUrl ? { signupInviteRequestUrl } : {}),
    ...(accountsIdentityOnly ? { accountsIdentityOnly: true as const } : {}),
    ...(password ? { password: true as const } : {}),
    ...(google ? { google } : {}),
    ...(microsoft ? { microsoft } : {}),
    ...(okta ? { okta } : {}),
  };
}

/**
 * Entra ID, and which directory it admits.
 *
 * `common` by default, matching Microsoft's own default, and said out loud in `.env.example` because
 * it admits personal Microsoft accounts as well as work ones. A company that means "our staff"
 * wants its directory GUID here.
 */
function microsoftAuth(
  environment: Environment,
): MicrosoftAuthConfig | undefined {
  const client = oauthClient(environment, "MICROSOFT");
  if (!client) return undefined;
  return {
    ...client,
    tenantId: optional(environment, "MICROSOFT_OAUTH_TENANT_ID") ?? "common",
    apiScope:
      optional(environment, "MICROSOFT_OAUTH_API_SCOPE") ??
      `api://${client.clientId}/.default`,
    allowedClients: allowedEntraClients(environment),
  };
}

/** An application (client) id as Entra writes it in a token's `azp`: a GUID. */
const ENTRA_CLIENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The apps whose tokens OpenBot takes, from MICROSOFT_OAUTH_ALLOWED_CLIENTS.
 *
 * Refused at start-up when an entry is not a client id, because the likely mistake is pasting the
 * app's `api://` URI or its name, which no token's `azp` will ever equal: every app would then be
 * refused at the door with nothing said about why.
 */
function allowedEntraClients(environment: Environment): string[] {
  const named = commaSeparated(environment, "MICROSOFT_OAUTH_ALLOWED_CLIENTS");
  const wrong = named.find(
    (client) => !ENTRA_CLIENT_ID.test(client.toLowerCase()),
  );
  if (wrong !== undefined) {
    throw new Error(
      `MICROSOFT_OAUTH_ALLOWED_CLIENTS names \`${wrong}\`, which is not an application (client) id. Give each app's client id, a GUID from its app registration, separated by commas.`,
    );
  }
  return named.map((client) => client.toLowerCase());
}

/**
 * Okta, which is an OIDC provider rather than a named one.
 *
 * The issuer is what makes it a particular Okta rather than Okta in general, so it is required
 * alongside the credentials rather than defaulted to anything.
 */
function oktaAuth(
  environment: Environment,
): (OAuthClient & { issuer: string }) | undefined {
  const client = oauthClient(environment, "OKTA");
  const issuer = url(environment, "OKTA_OAUTH_ISSUER");
  if (!client) {
    if (issuer) {
      throw new Error(
        "OKTA_OAUTH_ISSUER is set but OKTA_OAUTH_CLIENT_ID and OKTA_OAUTH_CLIENT_SECRET are not",
      );
    }
    return undefined;
  }
  if (!issuer) {
    throw new Error(
      "Okta sign-in requires OKTA_OAUTH_ISSUER, such as https://example.okta.com/oauth2/default",
    );
  }
  return { ...client, issuer };
}

/**
 * Resolve the Intelligence contract, or refuse to start.
 *
 * The three addressing values are required together. A partial set is the more dangerous shape than
 * none at all: it means somebody intended to configure Intelligence and got it wrong, so failing on
 * the partial set alone (as this did) let a completely unconfigured deployment through as if that
 * were a choice.
 *
 * COPILOTKIT_LICENSE_TOKEN IS NO LONGER ONE OF THEM. Managed Intelligence issues a single project
 * key and derives entitlement from it, and requiring a second credential here sent people hunting
 * for a token the platform had stopped handing out. It is still read and still forwarded when a
 * deployment sets one, which is what a self-hosted Intelligence with its own licence needs.
 */
function runtimeCapabilities(environment: Environment): RuntimeCapabilities {
  /*
   * A deployment can choose this server's own PostgreSQL instead of CopilotKit Intelligence. No
   * Intelligence variable is read in that mode, and any half-migrated .env that still carries one
   * is refused rather than silently talking to a hosted service.
   */
  const persistence = optional(environment, "OPENBOT_PERSISTENCE");
  if (
    persistence !== undefined &&
    persistence !== "postgres" &&
    persistence !== "intelligence"
  ) {
    throw new Error(
      'OPENBOT_PERSISTENCE must be "postgres" or "intelligence".',
    );
  }
  if (persistence === "postgres") {
    const stray = Object.keys(environment)
      .filter(
        (name) =>
          name.startsWith("INTELLIGENCE_") ||
          name.startsWith("CPK_") ||
          name === "COPILOTKIT_LICENSE_TOKEN",
      )
      .filter((name) => optional(environment, name));
    if (stray.length > 0) {
      throw new Error(
        `OPENBOT_PERSISTENCE=postgres does not use CopilotKit Intelligence; remove ${stray.sort().join(", ")}.`,
      );
    }
    return {
      mode: "postgres",
      durableHistory: true,
      intelligence: {
        local: { databaseUrl: required(environment, "DATABASE_URL") },
        apiUrl: "local://postgres",
        gatewayWsUrl: "",
        apiKey: "",
      },
    };
  }

  const settings = {
    apiUrl: url(environment, "INTELLIGENCE_API_URL"),
    gatewayWsUrl: url(environment, "INTELLIGENCE_GATEWAY_WS_URL"),
    apiKey: intelligenceApiKey(environment),
    licenseToken: optional(environment, "COPILOTKIT_LICENSE_TOKEN"),
  };

  const missing = Object.entries({
    INTELLIGENCE_API_URL: settings.apiUrl,
    INTELLIGENCE_GATEWAY_WS_URL: settings.gatewayWsUrl,
    "CPK_INTELLIGENCE_API_KEY (or INTELLIGENCE_API_KEY)": settings.apiKey,
  })
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0) {
    throw new Error(
      `CopilotKit Intelligence is required and is not configured. Missing: ${missing.join(", ")}`,
    );
  }

  /*
   * Optional, and only ever a second address for the same gateway. The browser opens the gateway
   * itself, at the address `/info` gives it, so a server that reaches Intelligence somewhere the
   * browser cannot follow names the browser's address here. The server in OpenBot Desktop's
   * container does: it reaches local Intelligence at `host.docker.internal`, and the window on the
   * host reaches the same gateway at `localhost`. Unset, the browser is given `gatewayWsUrl`, as
   * before.
   */
  const browserGatewayWsUrl = url(
    environment,
    "INTELLIGENCE_BROWSER_GATEWAY_WS_URL",
  );

  /*
   * Or OpenBot carries the browser's socket itself, for an Intelligence that only OpenBot can reach:
   * one in the same cluster, behind a `kubectl port-forward` or a single Ingress host. The browser
   * is then told OpenBot's own address for it, so naming a second one as well is a contradiction.
   */
  const gatewayProxy = onOrOff(environment, "INTELLIGENCE_GATEWAY_PROXY");
  if (gatewayProxy && browserGatewayWsUrl) {
    throw new Error(
      "INTELLIGENCE_GATEWAY_PROXY=on and INTELLIGENCE_BROWSER_GATEWAY_WS_URL both say where the browser reaches the Intelligence gateway. Set one of them.",
    );
  }

  return {
    mode: "intelligence",
    durableHistory: true,
    intelligence: {
      ...(settings as IntelligenceSettings),
      ...(gatewayProxy
        ? {
            browserGatewayWsUrl: proxiedClientSocketUrl(
              optional(environment, "OPENBOT_PUBLIC_URL"),
            ),
            gatewayProxy: true as const,
          }
        : browserGatewayWsUrl
          ? { browserGatewayWsUrl }
          : {}),
    },
  };
}

/** `on` or `off`, and unset is off. Anything else is a typo that would otherwise read as off. */
function onOrOff(environment: Environment, name: string): boolean {
  const value = optional(environment, name);
  if (value === undefined || value === "off") return false;
  if (value === "on") return true;
  throw new Error(`${name} must be "on" or "off".`);
}

/**
 * Whether a Bot may reach addresses inside this deployment's own network.
 *
 * Off unless asked for, and the asking is only allowed on a laptop. The switch exists so that a
 * local deployment can browse the services running beside it; what it turns off is not one rule but
 * the whole private-address floor, in navigation and in the endpoint a Bot may be registered
 * against, so with it on a signed-in person can point a Bot at a link-local address.
 *
 * Refused in production for the reason the example encryption key is: the way a deployment ends up
 * with it is not forgetting to set something, it is copying `.env.example`, which shipped it on. The
 * cloud metadata addresses are refused underneath this either way — see `computer/target.ts` — but
 * that floor is the last one, not the only one worth keeping.
 */
/**
 * The private addresses this deployment will let an agent be registered at.
 *
 * A comma-separated list of hosts, each optionally with a port: `agents.internal`,
 * `10.0.0.42:9000`. Matching is exact, so a name with a port pins that port and a name without one
 * covers any port on that host. No suffixes and no wildcards, because a pattern that widens by
 * accident is the usual way a host check fails, and naming three addresses is not onerous.
 *
 * A scheme or a path is a mistake worth catching here rather than at the first registration that
 * silently never matches, so both are refused with the offending entry named.
 */
function agentEndpointAllowedHosts(
  environment: NodeJS.ProcessEnv,
): ReadonlySet<string> {
  const named = commaSeparated(environment, "AGENT_ENDPOINT_ALLOWED_HOSTS");
  const hosts = new Set<string>();
  for (const entry of named) {
    const host = entry.trim().toLowerCase();
    if (!host) continue;
    if (host.includes("/") || host.includes("://")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
      );
    }
    if (host.includes("*")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must name one host. Patterns are not accepted: list each address instead.`,
      );
    }
    hosts.add(normalizeAllowedHost(entry, host));
  }
  return hosts;
}

/**
 * `OPENBOT_THIS_MACHINE_HOST`, as one host name. See {@link DeploymentConfig.thisMachineHost}.
 *
 * A scheme, port or path is refused at boot, naming the value, rather than producing addresses that
 * silently never connect.
 */
function thisMachineHost(environment: NodeJS.ProcessEnv): {
  thisMachineHost?: string;
} {
  const host = optional(environment, "OPENBOT_THIS_MACHINE_HOST")
    ?.trim()
    .toLowerCase();
  if (!host) return {};
  if (!/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(
      `OPENBOT_THIS_MACHINE_HOST "${host}" must be a host name, without a scheme, port or path.`,
    );
  }
  return { thisMachineHost: host };
}

/**
 * An IPv6 entry, spelled the way the endpoint check will see it.
 *
 * `namedAsAllowed` compares against `URL.hostname`, which the parser canonicalises: compressed,
 * lower-case, in brackets. An entry kept as written matched only when the operator happened to
 * write it that way, so `[0:0:0:0:0:0:0:1]:8443` was a line that silently never matched, which is
 * the failure the URL and wildcard refusals above exist to prevent. Stripping the brackets instead
 * folded two different names into one: `[::1]:8443`, an address and a port, and `[::1:8443]`, an
 * address, both became `::1:8443`, so naming either admitted the other.
 *
 * The address goes through the URL parser rather than a hand-written normaliser, so the spelling
 * here is the parser's own and cannot drift from it. The port is kept as written, since the parser
 * drops a scheme's default port and an operator who wrote `:80` meant that port. A bracketed entry
 * the parser refuses is not an address, and is refused the way a URL is: at boot, naming the entry.
 */
function normalizeAllowedHost(entry: string, host: string): string {
  if (!host.startsWith("[")) return host;
  const close = host.indexOf("]");
  const address = close === -1 ? host : host.slice(0, close + 1);
  const port = close === -1 ? "" : host.slice(close + 1);
  const refusal = () =>
    new Error(
      `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
    );
  if (port && !/^:\d{1,5}$/.test(port)) throw refusal();
  let hostname: string;
  try {
    hostname = new URL(`http://${address}`).hostname;
  } catch {
    throw refusal();
  }
  return `${hostname}${port}`;
}

function privateHostsAllowed(environment: Environment): boolean {
  if (optional(environment, "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS") !== "true") {
    return false;
  }

  // Through `isProduction`, so the comparison trims. Read raw, `NODE_ENV="production "` out of an
  // env file would slip past a gate that the switch beside it, which does trim, would still trip.
  if (isProduction(environment)) {
    throw new Error(
      "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true is for local development only: it lets a Bot reach this deployment's own network. Remove it from this deployment's environment.",
    );
  }
  console.warn(
    "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true lets a Bot reach this machine's own services. Fine locally, and for local development only. Remove it before deploying.",
  );

  return true;
}

/**
 * A duration a person would write, as milliseconds.
 *
 * `30m` rather than `1800000`, because this one is read and edited by whoever is deciding how long a
 * computer may sit idle, and a wrong number of zeroes there is either a computer that never sleeps
 * or one that vanishes mid-task. Plain digits are still milliseconds, so anything already set keeps
 * its meaning.
 */
export function durationMs(value: string): number {
  const match = /^(\d+)\s*(ms|s|m|h)?$/i.exec(value.trim());
  if (!match) {
    throw new Error(
      `"${value}" is not a duration. Write it as 30s, 30m, 2h, or a plain number of milliseconds.`,
    );
  }
  const amount = Number(match[1]);
  switch (match[2]?.toLowerCase()) {
    case "h":
      return amount * 3_600_000;
    case "m":
      return amount * 60_000;
    case "s":
      return amount * 1_000;
    default:
      return amount;
  }
}

function browserConfig(
  environment: Environment,
): Pick<DeploymentConfig, "browser"> {
  const address = url(environment, BROWSER_URL_ENV);
  if (!address) return {};
  const token = optional(environment, "COMPUTER_TOKEN");
  return { browser: { url: address, ...(token ? { token } : {}) } };
}

function computerConfig(environment: Environment): ComputerConfig | undefined {
  const supervisorAddress = optional(environment, "COMPUTER_SUPERVISOR_URL");
  const sharedAddress = optional(environment, "AGENT_COMPUTER_URL");
  const sandboxNamespace = optional(environment, "COMPUTER_SANDBOX_NAMESPACE");
  if (!supervisorAddress && !sharedAddress && !sandboxNamespace) {
    return undefined;
  }

  /*
   * The secret the computers require. Without it every call to a computer is refused, and that is the
   * intended failure: `agent-computer` drives a browser holding real logins and must not answer
   * unauthenticated callers that can reach its port.
   */
  const computerToken = optional(environment, "COMPUTER_TOKEN");

  const allowPrivateHosts = privateHostsAllowed(environment);
  const policy = actionPolicy(environment);

  /*
   * Checked before the other two, because a deployment that named a namespace means the cluster to
   * make the computers, and a stray `AGENT_COMPUTER_URL` left in an environment would otherwise
   * quietly put every Bot back on one shared browser.
   */
  if (sandboxNamespace) {
    return {
      provider: "sandbox",
      namespace: sandboxNamespace,
      idleAfterMs: durationMs(
        optional(environment, "COMPUTER_SANDBOX_IDLE_AFTER") ?? "30m",
      ),
      templateFile:
        optional(environment, "COMPUTER_SANDBOX_TEMPLATE_FILE") ??
        "/etc/openbot/sandbox-template.json",
      allowPrivateHosts,
      ...(computerToken ? { token: computerToken } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  const supervisorUrl = url(environment, "COMPUTER_SUPERVISOR_URL");
  if (supervisorUrl) {
    const supervisorToken = optional(environment, "SUPERVISOR_TOKEN");
    return {
      provider: "docker",
      baseUrl: supervisorUrl,
      allowPrivateHosts,
      ...(supervisorToken ? { supervisorToken } : {}),
      ...(computerToken ? { token: computerToken } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  const baseUrl = url(environment, "AGENT_COMPUTER_URL");
  if (!baseUrl) {
    return undefined;
  }

  return {
    provider: "shared",
    baseUrl,
    allowPrivateHosts,
    ...(computerToken ? { token: computerToken } : {}),
    ...(policy ? { policy } : {}),
  };
}

/**
 * The action policy, as JSON in one variable.
 *
 * Refuses to start on malformed JSON or a policy of the wrong shape, rather than falling back to the
 * default. An operator who wrote a rule and mistyped it would otherwise get a running deployment that
 * silently permits what they had just tried to forbid, and no indication that anything was wrong.
 * Configuration the product cannot honour belongs at the boot boundary; see the note at the top.
 */
function actionPolicy(environment: Environment): ActionPolicy | undefined {
  const raw = optional(environment, "AGENT_COMPUTER_POLICY");
  if (!raw) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("AGENT_COMPUTER_POLICY must be valid JSON");
  }

  const result = parseActionPolicy(parsed);
  if (!result.ok) {
    throw new Error(`AGENT_COMPUTER_POLICY is invalid: ${result.error}`);
  }
  return result.policy;
}

/**
 * How long silence on a Bot's stream is allowed to last.
 *
 * Refuses to start on anything that is not a whole number of milliseconds, rather than falling back
 * to the default. Same reasoning as the action policy above it: an operator who meant to write a
 * two-minute timeout and typed something else would otherwise get a running deployment with a
 * silently different boundary, and no indication that anything was wrong.
 *
 * Zero is a legitimate value and means off. It is not the same as a malformed one.
 */
function accessibilityEnabled(environment: Environment): boolean {
  const off = optional(environment, "OPENBOT_ACCESSIBILITY_DISABLED");
  return off !== "true" && off !== "1";
}

/**
 * Whether a Bot may draw an interface it wrote itself.
 *
 * Default-on, matching the product capability the browser can already render. Operators who cannot
 * allow generated interfaces can explicitly opt out. `false` is the documented spelling and `0` is
 * accepted alongside it as the conventional off value used by environment-driven switches.
 *
 * Anything else leaves the capability on. A typo should not silently become an opt-out, and the
 * capability must stay consistent between runtime and browser projection.
 *
 * The answer has to reach the browser as well as the runtime, which is why it ends up on
 * /api/capabilities rather than staying server-side. Enabling only the runtime half would leave the
 * browser never offering the tool; enabling only the browser half would have a Bot generate a whole
 * interface that nothing renders. See DeploymentConfig.generativeUi.
 */
function generativeUiEnabled(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_GENERATIVE_UI");
  return value !== "false" && value !== "0";
}

/** Same rule as generated interfaces: on unless explicitly "false" or "0". */
function selfHostBannerEnabled(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_SELF_HOST_BANNER");
  return value !== "false" && value !== "0";
}

/**
 * The oldest app release this server serves, from the Turno name or the upstream one.
 *
 * Empty is the only safe default: a release must not start refusing the apps that shipped with it
 * because somebody upgraded the server first. An operator raises a floor deliberately, after the
 * apps that meet it are out.
 */
function minimumClients(environment: Environment): MinimumClients {
  return parseMinimumClients(
    optional(environment, "TURNO_MINIMUM_CLIENTS") ??
      optional(environment, "OPENBOT_MINIMUM_CLIENTS"),
  );
}

/**
 * Where an app that is below the floor goes to update. The product's site by default; an operator
 * with its own download page names it in `TURNO_DOWNLOAD_URL`.
 */
function appDownloadUrl(environment: Environment): string {
  const named = optional(environment, "TURNO_DOWNLOAD_URL");
  if (!named) return "https://turnoagents.com";
  try {
    const url = new URL(named);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : "https://turnoagents.com";
  } catch {
    return "https://turnoagents.com";
  }
}

/**
 * How long the audit trail is kept.
 *
 * Refused rather than coerced, like everything else here. "We accepted your retention policy but not
 * the one you wrote" is a bad answer about a control an auditor will ask to see, and a typo that
 * silently became 0 would delete the trail rather than keep it.
 */
function auditRetentionDays(environment: Environment): number | undefined {
  const raw = optional(environment, "AUDIT_RETENTION_DAYS");
  if (!raw) return undefined;

  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(
      "AUDIT_RETENTION_DAYS must be a whole number of days, at least 1. Leave it unset to keep the audit trail forever.",
    );
  }
  return days;
}

function agentStallTimeoutMs(environment: Environment): number {
  const raw = optional(environment, "AGENT_STALL_TIMEOUT_MS");
  if (!raw) {
    return 0;
  }

  const milliseconds = Number(raw);
  if (!Number.isInteger(milliseconds) || milliseconds < 0) {
    throw new Error(
      "AGENT_STALL_TIMEOUT_MS must be a whole number of milliseconds, or 0 to switch the watchdog off",
    );
  }
  return milliseconds;
}

function subagentInactivityMs(environment: Environment): number {
  const raw = optional(environment, "SUBAGENT_INACTIVITY_TIMEOUT_MS");
  if (!raw) {
    return 5 * 60_000;
  }

  const milliseconds = Number(raw);
  if (!Number.isInteger(milliseconds) || milliseconds < 0) {
    throw new Error(
      "SUBAGENT_INACTIVITY_TIMEOUT_MS must be a whole number of milliseconds, or 0 to switch the subagent watchdog off",
    );
  }
  return milliseconds;
}

/** Where the API listens when nothing says otherwise: what `.env.example` and the image ship. */
const DEFAULT_PORT = 3001;

/**
 * The port the API listens on, from either of its two names.
 *
 * `PORT` and `SERVER_PORT` name one number: either moves the server, and two that disagree are
 * refused at boot rather than half-applied. Read through `optional` like every other setting here,
 * and that is the point. An unset variable declared in a compose file, or left as `PORT=` in a
 * `.env`, arrives as an empty string rather than as absent, so `process.env.PORT ??
 * process.env.SERVER_PORT` never fell through to the second name, and `Number.parseInt("")` is
 * `NaN`. Given `NaN`, `Bun.serve` binds an ephemeral port: the server came up somewhere nobody had
 * asked for, `SERVER_PORT` ignored, and the script polling it reported a server that never
 * started — the failure #312 set out to remove, back through the other name.
 *
 * A value that is not a whole port number is refused for the reason the caps above are: `30o1`
 * used to start the server on port 30, and a typo has to fail where somebody is looking.
 */
function serverPort(environment: Environment): number {
  const read = (name: string): number | undefined => {
    const raw = optional(environment, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`${name} must be a whole number between 1 and 65535`);
    }
    return value;
  };
  const port = read("PORT");
  const serverPort = read("SERVER_PORT");
  if (port !== undefined && serverPort !== undefined && port !== serverPort) {
    throw new Error(
      `PORT (${port}) and SERVER_PORT (${serverPort}) disagree: set one or set both to the same value`,
    );
  }
  return port ?? serverPort ?? DEFAULT_PORT;
}

/**
 * O armazenamento de anexos que o operador pediu, ou nada.
 *
 * `FILES_STORE` ausente ou `postgres` é o padrão e não muda nada. `s3` exige bucket e região e
 * recusa uma credencial pela metade em vez de cair no provedor de credenciais padrão por engano: um
 * operador que colou só a chave pública teria um servidor que "funciona" com outra identidade.
 *
 * O prefixo é normalizado para terminar em `/`, porque a chave de cada objeto é `attachments/<id>` e
 * um prefixo sem a barra produziria `openbotattachments/<id>`.
 */
export function filesConfigFromEnvironment(
  environment: Environment,
): FilesConfig | undefined {
  const driver = (
    optional(environment, "FILES_STORE") ?? "postgres"
  ).toLowerCase();
  if (driver === "postgres") return undefined;
  if (driver !== "s3")
    throw new Error(
      'FILES_STORE must be "postgres" or "s3". Leave it unset to keep attachments in PostgreSQL.',
    );

  const bucket = optional(environment, "S3_BUCKET");
  if (!bucket)
    throw new Error(
      "FILES_STORE=s3 needs S3_BUCKET naming the bucket the attachments live in.",
    );
  const region =
    optional(environment, "S3_REGION") ??
    optional(environment, "AWS_REGION") ??
    "us-east-1";
  const endpoint =
    optional(environment, "S3_ENDPOINT") ??
    optional(environment, "AWS_ENDPOINT_URL");
  const accessKeyId =
    optional(environment, "S3_ACCESS_KEY_ID") ??
    optional(environment, "AWS_ACCESS_KEY_ID");
  const secretAccessKey =
    optional(environment, "S3_SECRET_ACCESS_KEY") ??
    optional(environment, "AWS_SECRET_ACCESS_KEY");
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey))
    throw new Error(
      "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY go together. Set both, or neither to use the environment's own credential chain.",
    );

  const rawPrefix = optional(environment, "FILES_PREFIX") ?? "openbot/";
  const trimmedPrefix = rawPrefix.replace(/^\/+/, "").replace(/\/+$/, "");
  const prefix = trimmedPrefix ? `${trimmedPrefix}/` : "";
  const pathStyle =
    optional(environment, "S3_FORCE_PATH_STYLE") ??
    (endpoint ? "true" : "false");

  return {
    driver: "s3",
    bucket,
    region,
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: pathStyle === "true" || pathStyle === "1",
    prefix,
    ...(accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : {}),
  };
}

/**
 * The remote listener (#302), off unless asked for.
 *
 * The host is a DNS name: a loopback name, an IP or a URL would make "only the phone's domain" mean
 * nothing. `bind` is the address the Mac bridge reaches; loopback is the default, and the bridge's
 * per-run secret plus the device row are what protect it.
 */
function remoteSurfaceSettings(
  environment: Environment,
): RemoteSurfaceSettings | undefined {
  const enabled = optional(environment, "OPENBOT_REMOTE_SURFACE")
    ?.trim()
    .toLowerCase();
  if (
    enabled === undefined ||
    enabled === "" ||
    enabled === "false" ||
    enabled === "0"
  )
    return undefined;
  if (enabled !== "true" && enabled !== "1")
    throw new Error(
      "OPENBOT_REMOTE_SURFACE takes true or false. It is the switch for the Mac bridge listener, and it is off unless it says true.",
    );
  const host = required(environment, "OPENBOT_REMOTE_SURFACE_HOST")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  if (
    !host ||
    host.includes("/") ||
    host.includes(":") ||
    host.includes("@") ||
    !host.includes(".") ||
    host === "localhost" ||
    isLoopbackHost(host) ||
    isAddressLiteral(host)
  )
    throw new Error(
      "OPENBOT_REMOTE_SURFACE_HOST must be the logical name the phone opens, such as alice.pessoa.turnoagents.com — not a URL, an address or localhost.",
    );
  const rawPort =
    optional(environment, "OPENBOT_REMOTE_SURFACE_PORT")?.trim() ?? "3002";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65_535)
    throw new Error(
      "OPENBOT_REMOTE_SURFACE_PORT must be a port number between 0 and 65535; 3002 is the default.",
    );
  const bind =
    optional(environment, "OPENBOT_REMOTE_SURFACE_BIND")?.trim() ?? "127.0.0.1";
  if (!isAddressLiteral(bind))
    throw new Error(
      "OPENBOT_REMOTE_SURFACE_BIND must be an IP address, such as 127.0.0.1; the Mac bridge forwards to it.",
    );
  return { host, port, bind };
}

/** The signaling central's URL, when the account has one. */
function signalingUrlFrom(environment: Environment): string | undefined {
  const raw = optional(environment, "OPENBOT_SIGNALING_URL")?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      "OPENBOT_SIGNALING_URL must be a URL such as wss://signal.turnoagents.com/v1/signal.",
    );
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:")
    throw new Error(
      "OPENBOT_SIGNALING_URL must use wss:// (or ws:// only in a test).",
    );
  return url.toString();
}

export function loadConfig(
  environment: Environment = process.env,
): DeploymentConfig {
  const google = oauthClient(environment, "GOOGLE");
  const auth = authConfig(environment, google);
  const organizationAuthValue = optional(
    environment,
    "OPENBOT_ORGANIZATION_AUTH_URL",
  );
  const organizationAuthUrl = organizationAuthValue
    ? organizationAuthority(organizationAuthValue)
    : undefined;
  const managedAgent = managedAgentConfig(environment);
  const hermesProfiles = hermesProfilesConfig(environment, managedAgent);
  const modelSettingsFile =
    optional(environment, "OPENBOT_MODEL_SETTINGS_FILE") ??
    join(
      hermesProfiles?.home ?? join(homedir(), ".openbot"),
      "model-settings.env",
    );
  const edition = parseEdition(optional(environment, "OPENBOT_EDITION"));
  const githubApp = githubAppConfig(environment, edition);
  const publicUrl = (
    optional(environment, "OPENBOT_PUBLIC_URL") ?? auth?.baseUrl
  )?.replace(/\/+$/, "");
  /*
   * THE WEB FLOW NEEDS A RETURN ADDRESS; THE DEVICE FLOW DOES NOT. GitHub sends a person back to
   * this server after the browser consent, so a web-only app without one is switched off at the
   * first attempt. The device flow polls the token endpoint from this process and never redirects,
   * which is what lets the personal edition work with only the public client id.
   */
  if (githubApp?.clientSecret && !publicUrl) {
    throw new Error(
      "GITHUB_APP_CLIENT_ID needs OPENBOT_PUBLIC_URL (or BETTER_AUTH_URL) so GitHub can send people back to this server.",
    );
  }
  const workerSharedSecret = optional(environment, "WORKER_SHARED_SECRET");
  const deploymentKey = keyEncryptionKey(environment);
  const webBotAuth = webBotAuthFromEnv(environment, {
    publicUrl,
    keyEncryptionKey: deploymentKey,
  });
  const appUrl = (
    optional(environment, "OPENBOT_APP_URL") ??
    commaSeparated(environment, "TRUSTED_ORIGINS")[0] ??
    optional(environment, "OPENBOT_PUBLIC_URL") ??
    auth?.baseUrl
  )?.replace(/\/+$/, "");
  const googleModelOAuth = googleModelOAuthConfig(
    environment,
    publicUrl,
    appUrl,
  );

  // Built first and checked after, so every refusal the team edition gives keeps its order.
  const loaded = {
    port: serverPort(environment),
    transcription: transcriptionConfig(environment),
    voice: voiceConfig(environment),
    databaseUrl: required(environment, "DATABASE_URL"),
    keyEncryptionKey: deploymentKey,
    ...(webBotAuth ? { webBotAuth } : {}),
    ...(managedAgent ? { managedAgent } : {}),
    ...(githubApp ? { githubApp } : {}),
    agentEndpointAllowedHosts: agentEndpointAllowedHosts(environment),
    ...thisMachineHost(environment),
    deploymentId: optional(environment, "DEPLOYMENT_ID"),
    ...(optional(environment, "OPENBOT_BUILD_VERSION")
      ? { version: optional(environment, "OPENBOT_BUILD_VERSION") as string }
      : {}),
    minimumClients: minimumClients(environment),
    appDownloadUrl: appDownloadUrl(environment),
    composioApiKey: optional(environment, "COMPOSIO_API_KEY"),
    arcadeApiKey: optional(environment, "ARCADE_API_KEY"),
    brokerProvider: brokerProvider(environment),
    publicUrl,
    appUrl,
    modelSettingsFile,
    ...(googleModelOAuth ? { googleModelOAuth } : {}),
    email: emailConfig(environment),
    ...(stripeConfig(environment) ? { stripe: stripeConfig(environment) } : {}),
    /*
     * A NEW INSTALLATION STARTS FROM THE PERSONAL PACKAGE (#16 B1).
     *
     * It used to be `../examples/fintech`, whose first Bot is "General Assistant / Everyday Work",
     * in English: a fresh install opened with a stranger's workshop instead of the one assistant
     * the person is meant to meet. `../examples/personal` is the Turno's own — one built-in Bot
     * named in the language the app opens in, no fintech, no demo, no mock, nothing from a customer
     * nobody chose. A deployment that names a package keeps it: this is only the fallback.
     */
    tenantPackageDirectory:
      optional(environment, "TENANT_PACKAGE_DIR") ?? "../examples/personal",
    templateStats: optional(environment, "OPENBOT_TEMPLATE_STATS") === "true",
    runtime: runtimeCapabilities(environment),
    recorder: { extraExtensionIds: recorderExtraExtensionIds(environment) },
    learning: learningDefault(environment),
    learningAutoAssign: learningAutoAssignEnabled(environment),
    ...learningSetupCredential(environment),
    memoryDefaults: {
      sources: switchedOn(environment, "OPENBOT_MEMORY_SOURCE_DEFAULTS"),
      // Off unless asked for: a Bot offers a check-in in the conversation instead (`offer_check_in`).
      research: ["true", "1"].includes(
        optional(environment, "OPENBOT_PROACTIVE_DEFAULTS") ?? "",
      ),
    },
    files: filesConfigFromEnvironment(environment),
    agentStallTimeoutMs: agentStallTimeoutMs(environment),
    subagentInactivityMs: subagentInactivityMs(environment),
    auditRetentionDays: auditRetentionDays(environment),
    oauth: { google },
    auth,
    ...(organizationAuthUrl ? { organizationAuthUrl } : {}),
    /*
     * The authority short-circuits this, and that ordering is load-bearing: a white-label
     * deployment naming an external authority lets it win, and `singleUserAllowed` is never
     * reached and so cannot refuse a combination that already resolves.
     */
    singleUser:
      !organizationAuthUrl &&
      // Password sign-in is a sign-in too: a deployment that has it must not be told it has no
      // identity provider, and must not be admitted as one administrator without a password.
      singleUserAllowed(environment, Boolean(auth)),
    edition,
    cloud: optional(environment, "OPENBOT_CLOUD") === "true",
    paywallEnforce: optional(environment, "OPENBOT_PAYWALL_ENFORCE") === "true",
    accessibility: accessibilityEnabled(environment),
    generativeUi: generativeUiEnabled(environment),
    selfHostBanner: selfHostBannerEnabled(environment),
    ...(optional(environment, "APP_DIST_DIR")
      ? { appDistDir: optional(environment, "APP_DIST_DIR") as string }
      : {}),
    computer: computerConfig(environment),
    ...browserConfig(environment),
    handoff: handoffCaps(environment),
    ...(optional(environment, "AGENT_TOOL_TOKEN")
      ? { agentToolToken: optional(environment, "AGENT_TOOL_TOKEN") as string }
      : {}),
    ...(hermesProfiles ? { hermesProfiles } : {}),
    ...(workerSharedSecret ? { workerSharedSecret } : {}),
  };
  // Read once the rest has been, so a deployment missing something more basic is told that first.
  const remoteSurface = remoteSurfaceSettings(environment);
  const signalingUrl = signalingUrlFrom(environment);
  const install = installConfig(environment);
  const config: DeploymentConfig = {
    ...loaded,
    ...(remoteSurface ? { remoteSurface } : {}),
    ...(signalingUrl ? { signalingUrl } : {}),
    ...(loaded.singleUser
      ? { singleUserAccess: singleUserAccess(environment) }
      : {}),
    ...(install ? { install } : {}),
    browserOrigins: browserOrigins(environment, {
      publicUrl,
      appUrl,
      auth,
      singleUser: loaded.singleUser,
    }),
    /*
     * The computers (#389): who may use their own Mac. Empty is the feature off — and the PERSONAL
     * edition is off whatever the environment says, because it is one person with one shared
     * computer and there is no device list for it to read (review, ponto 6).
     */
    computerDeviceUserIds:
      edition === "personal"
        ? []
        : commaSeparated(environment, "OPENBOT_COMPUTER_DEVICES"),
  };
  if (edition === "personal") personalEditionRequirements(environment, config);
  // After the personal one, so a personal deployment is told about its own edition first.
  if (edition === "team") teamEditionRequirements(environment, config);
  return config;
}

const PROVIDER_VARIABLE: Record<AuthProviderId, string> = {
  google: "GOOGLE_OAUTH_CLIENT_ID",
  microsoft: "MICROSOFT_OAUTH_CLIENT_ID",
  okta: "OKTA_OAUTH_CLIENT_ID",
};

/**
 * What the personal edition is: one person, nobody signing in, one computer.
 *
 * Checked in this order so the sentence names the variable somebody actually has to change. A team
 * deployment's `.env` copied across carries a provider, and that would otherwise read as "single-user
 * mode is off", which is true and not the fix.
 */
function personalEditionRequirements(
  environment: Environment,
  resolved: Pick<
    DeploymentConfig,
    "auth" | "organizationAuthUrl" | "singleUser" | "computer"
  >,
): void {
  const providers = configuredAuthProviders(resolved.auth);
  if (providers.length > 0) {
    throw new Error(
      `OPENBOT_EDITION=personal has nobody signing in, so remove ${providers.map((provider) => PROVIDER_VARIABLE[provider]).join(", ")} and the rest of that provider's settings.`,
    );
  }
  if (resolved.organizationAuthUrl) {
    throw new Error(
      "OPENBOT_EDITION=personal has nobody signing in, so remove OPENBOT_ORGANIZATION_AUTH_URL.",
    );
  }
  if (!resolved.singleUser) {
    throw new Error("OPENBOT_EDITION=personal needs OPENBOT_SINGLE_USER=true.");
  }
  if (resolved.computer?.provider === "shared") return;
  const named = optional(environment, "COMPUTER_SANDBOX_NAMESPACE")
    ? "COMPUTER_SANDBOX_NAMESPACE"
    : optional(environment, "COMPUTER_SUPERVISOR_URL")
      ? "COMPUTER_SUPERVISOR_URL"
      : undefined;
  throw new Error(
    named
      ? `OPENBOT_EDITION=personal runs one computer, so remove ${named} and set AGENT_COMPUTER_URL instead.`
      : "OPENBOT_EDITION=personal runs one computer. Set AGENT_COMPUTER_URL to its address.",
  );
}

/**
 * What the team edition refuses (#405, S-01).
 *
 * A SHARED COMPUTER IS THE ONE THING TEAM MUST NOT RUN. In the team edition more than one person has
 * an account, and the shared provider gives every Bot one filesystem: person B's agent can read what
 * person A's wrote. The deployment that produces it is the ordinary one — `AGENT_COMPUTER_URL` alone
 * falls into `provider: "shared"` in `computerConfig` — so the refusal lives at boot, where it names
 * the variable, and not in a screen somebody may never open.
 *
 * `ALLOW_SHARED_COMPUTER=1` IS THE EXPLICIT EXCEPTION, for a deployment that knows it has one person
 * today and chooses to run this way; it is an acknowledgment, not a fix. The capability is exposed as
 * `computer.shared` so Administration can say the same thing (#405 leaves the screen to another task).
 */
function teamEditionRequirements(
  environment: Environment,
  resolved: Pick<DeploymentConfig, "computer">,
): void {
  if (resolved.computer?.provider !== "shared") return;
  // NOT `switchedOn`: that helper is "on unless false", which would make this exception the
  // default. Here the acknowledgment has to be typed.
  const allowed = (
    optional(environment, "ALLOW_SHARED_COMPUTER") ?? ""
  ).toLowerCase();
  if (["1", "true", "yes", "on"].includes(allowed)) return;
  throw new Error(
    "Um computador compartilhado deixa as pessoas lerem os arquivos umas das outras, e esta é a edição de equipe. Use um computador por pessoa (COMPUTER_PROVIDER=docker com COMPUTER_SUPERVISOR_URL) ou, se este deployment tem uma pessoa só e você aceita o risco, defina ALLOW_SHARED_COMPUTER=1.",
  );
}

/**
 * Same rule as generated interfaces: on unless explicitly "false" or "0". A container named in the
 * environment is a choice only if the Intelligence this server talks to has it, which the server asks
 * at boot (learning/auto-assign.ts), not here.
 */
function learningAutoAssignEnabled(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_LEARNING_AUTO_ASSIGN");
  return value !== "false" && value !== "0";
}

/** Comma separated, each trimmed, each a Chrome extension id (32 letters a to p). */
function recorderExtraExtensionIds(environment: Environment): string[] {
  const value = optional(environment, "OPENBOT_RECORDER_EXTRA_EXTENSION_IDS");
  if (!value) return [];
  const ids = value.split(",").map((id) => id.trim());
  for (const id of ids) {
    if (!/^[a-p]{32}$/.test(id))
      throw new Error(
        `OPENBOT_RECORDER_EXTRA_EXTENSION_IDS lists "${id}", which is not an extension id. An id is 32 letters from a to p; separate several with commas.`,
      );
  }
  return ids;
}

/** On unless the variable is "false" or "0", the rule every default-on switch here follows. */
function switchedOn(environment: Environment, name: string): boolean {
  const value = optional(environment, name);
  return value !== "false" && value !== "0";
}

/** The service token and its project, both or neither. See `DeploymentConfig.learningSetup`. */
function learningSetupCredential(environment: Environment): {
  learningSetup?: { serviceToken: string; projectId: string };
} {
  const serviceToken = optional(environment, "INTELLIGENCE_SERVICE_TOKEN");
  const projectId = optional(environment, "INTELLIGENCE_PROJECT_ID");
  if (!serviceToken && !projectId) return {};
  if (!serviceToken || !projectId)
    throw new Error(
      "INTELLIGENCE_SERVICE_TOKEN and INTELLIGENCE_PROJECT_ID go together: the token creates the openbot Learning container in that project. Set both, or neither.",
    );
  if (!/^[1-9][0-9]{0,15}$/.test(projectId))
    throw new Error(
      "INTELLIGENCE_PROJECT_ID must be the Intelligence project's numeric ID.",
    );
  return { learningSetup: { serviceToken, projectId } };
}

/** Optional container default; the enabled preference alone does not collect or deliver. */
function learningDefault(environment: Environment): LearningTarget | undefined {
  const containerId = optional(
    environment,
    "CPK_INTELLIGENCE_LEARNING_CONTAINER_ID",
  );
  if (!containerId) return undefined;
  if (!isLearningContainerId(containerId))
    throw new TypeError(
      "CPK_INTELLIGENCE_LEARNING_CONTAINER_ID must use 1–64 lowercase letters, numbers, and single hyphens.",
    );
  const revision = optional(environment, "CPK_INTELLIGENCE_SKILLS_REVISION");
  return { containerId, ...(revision ? { revision } : {}) };
}
