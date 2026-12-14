import {
  type AboutSegment,
  type OnboardingAboutProfile,
  teamExamplesForSegment,
} from "@openbot/shared/about-you";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { TURNO_SEED } from "@/components/agents/bot-face-seed";
import { ConnectWithAgentsDialog } from "@/components/connections/connect-with-agents-dialog";
import {
  type StarterApp,
  starterApps,
} from "@/components/first-run/tour/scenes";
import { navigationSections } from "@/components/frame/workspace-nav";
import { BrandMark } from "@/components/marks/brand-mark";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { onboardingAboutQueryOptions } from "@/lib/onboarding/about";
import { addCuratedServerMutationOptions } from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

export type TurnoPillId = "what" | "team" | "approvals" | "connect";

export type TurnoPillReply = {
  id: TurnoPillId;
  prompt: string;
  body: string;
};

const WELCOME_SEEN_PREFIX = "turno:first-welcome-seen:";

export function hasSeenTurnoWelcome(userId: string | undefined): boolean {
  if (!userId || typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(`${WELCOME_SEEN_PREFIX}${userId}`) === "1";
  } catch {
    return false;
  }
}

export function markTurnoWelcomeSeen(userId: string | undefined): void {
  if (!userId || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`${WELCOME_SEEN_PREFIX}${userId}`, "1");
  } catch {
    // Storage unavailable; welcome simply stays in-memory for this session.
  }
}

/** First name from a user's display name, or empty string when absent. */
export function firstNameOf(name: string | null | undefined): string {
  const trimmed = name?.trim();
  // An address stands in for a name when the person never gave one; it is not a name to greet.
  if (!trimmed || trimmed.includes("@")) return "";
  return trimmed.split(/\s+/)[0] ?? "";
}

/**
 * Pure builder for Turno's static, translated first message (#505, #809).
 * Never calls the AI so it renders immediately and never appears blank.
 */
export function buildTurnoFirstMessage(options: {
  firstName: string;
  about?: OnboardingAboutProfile | null;
  t: (key: string, params?: Record<string, unknown>) => string;
}): {
  lines: string[];
  extraParagraphs: string[];
  closing: string;
} {
  const { firstName, about, t } = options;
  const lines = [
    firstName
      ? t(
          "Hi, {{name}}! I'm Turno, your first agent. You talk to me and I handle the rest, or bring in another agent when it makes sense. Before anything important, like sending an email, I show you and wait for your OK.",
          { name: firstName },
        )
      : t(
          "Hi! I'm Turno, your first agent. You talk to me and I handle the rest, or bring in another agent when it makes sense. Before anything important, like sending an email, I show you and wait for your OK.",
        ),
  ];

  const extraParagraphs: string[] = [];
  if (about?.usage === "team") {
    extraParagraphs.push(
      t(
        "You mentioned you want to use it with your team. On the Team plan, up to 5 people work in the same space, at the same time, with the same agents, boards and conversations. Whenever you want, just ask me and I'll show you.",
      ),
    );
  }
  if (about?.wantsBusiness) {
    extraParagraphs.push(
      t(
        "And about your company: on Business we set up Turno with you, connected to your tools and teams, running 24 hours a day. I've noted it down, and our team will reach out by email.",
      ),
    );
  }

  return {
    lines,
    extraParagraphs,
    closing: t(
      "Ask me anything. If you like, start with one of the pills below.",
    ),
  };
}

/**
 * Descriptions for each real sidebar tab in `workspace-nav.ts` so the "What can I do in Turno?"
 * reply always matches the actual tabs available in the user's edition (#505).
 */
const TAB_DESCRIPTIONS: Record<string, string> = {
  home: "what needs you and what got done.",
  tasks: "each agent's work in progress.",
  routines: "what runs on its own, like a morning recap.",
  calendar: "your schedule and the routines over time.",
  library: "the files they create or you send.",
  knowledge: "what they know and remember about you.",
  connections: "your apps and who can use each one.",
  projects: "bigger work, with boards and pages.",
};

export function buildWhatCanIDoReply(
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const sections = navigationSections(t, () => undefined);
  const tabLines = sections.flatMap((section) =>
    section.entries.flatMap((entry) => {
      const desc = TAB_DESCRIPTIONS[entry.id];
      return desc ? [`- **${entry.label}** ${t(desc)}`] : [];
    }),
  );
  return [
    t("In short: you talk and the team works. In the sidebar on the left:"),
    ...tabLines,
    "",
    t(
      "To start, ask me for something from your day, like \"summarize today's emails\". When it makes sense, I'll suggest other agents.",
    ),
  ].join("\n");
}

export function buildTeamPillReply(
  segment: AboutSegment | null | undefined,
  locale: string,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const [ex1, ex2, ex3] = teamExamplesForSegment(segment, locale);
  return [
    t(
      'Let\'s build it. Tell me in one sentence what you want off your plate. For example: "{{ex1}}", "{{ex2}}" or "{{ex3}}".',
      { ex1, ex2, ex3 },
    ),
    "",
    t(
      "Then I'll suggest one agent at a time, with a name, a role and the apps it will use. Nothing is created without your OK.",
    ),
  ].join("\n");
}

export function buildApprovalsPillReply(
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  return [
    t("Nothing important goes out without your OK. Here is how it works:"),
    `- **${t("Before sending, posting or deleting")}** ${t("I show a card with what I'll do.")}`,
    `- **${t("You decide on the card:")}** ${t("approve, edit the text or decline.")}`,
    `- **${t("Reading and organizing")}** ${t("I just do, without bothering you.")}`,
    `- **${t("Pending items")}** ${t("wait on Home until you answer.")}`,
    "",
    t(
      'The shield button in the message box sets how much I ask: {{manual}}, {{auto}} or {{full}}. And on the card you can tick "{{alwaysAllow}}".',
      {
        manual: t("Manual"),
        auto: t("Auto"),
        full: t("Full access"),
        alwaysAllow: t("Always allow for this agent"),
      },
    ),
  ].join("\n");
}

/*
 * Drawn as the approved first-conversation frames draw it (v4, `turno/entregas/2026-12-12/
 * turno-se-apresenta/v4-final`): the Turno's messages as a Bot's messages, face, name and "now"
 * over the words, and the person's pill as their own bubble on the right. No card around either.
 */
function TurnoSays({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex shrink-0">
        <AgentFace name="Turno" seed={TURNO_SEED} size={28} />
      </span>
      <div className="min-w-0 max-w-[750px] flex-1 space-y-2 text-[15px] leading-6 text-foreground">
        {children}
      </div>
    </div>
  );
}

function TurnoHeader() {
  const { t } = useTranslation();
  return (
    <p className="flex items-baseline gap-2 leading-5">
      <span className="text-sm font-semibold">Turno</span>
      <span className="text-xs text-muted-foreground">{t("now")}</span>
    </p>
  );
}

/** The few marks a pill reply uses: paragraphs, "- " items, and **bold** at an item's start. */
function ReplyBody({ text }: { text: string }) {
  const blocks: Array<
    { kind: "p"; text: string } | { kind: "ul"; items: string[] }
  > = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("- ")) {
      const last = blocks.at(-1);
      if (last?.kind === "ul") last.items.push(line.slice(2));
      else blocks.push({ kind: "ul", items: [line.slice(2)] });
    } else if (line.trim()) blocks.push({ kind: "p", text: line });
  }
  return (
    <>
      {blocks.map((block) =>
        block.kind === "p" ? (
          <p key={block.text}>{block.text}</p>
        ) : (
          <ul className="space-y-0.5" key={block.items.join()}>
            {block.items.map((item) => (
              <li className="flex gap-2" key={item}>
                <span aria-hidden className="text-muted-foreground">
                  •
                </span>
                <span>
                  <Emphasis text={item} />
                </span>
              </li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}

function Emphasis({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/).filter(Boolean);
  return (
    <>
      {parts.map((part, at) =>
        part.startsWith("**") ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed sentence, split once.
          <strong className="mr-1 font-semibold" key={at}>
            {part.slice(2, -2)}
          </strong>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed sentence, split once.
          <span key={at}>{part}</span>
        ),
      )}
    </>
  );
}

const CHIP =
  "inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[13.5px] text-foreground";

export function TurnoFirstMessageCard({
  about,
  connectedApps,
  activeReply,
  unconnectedApps,
  onConnectApp,
}: {
  about: OnboardingAboutProfile | null | undefined;
  connectedApps: readonly StarterApp[];
  activeReply: TurnoPillReply | null;
  unconnectedApps: readonly StarterApp[];
  onConnectApp: (app: StarterApp) => void;
}) {
  const { t } = useTranslation();
  const { data: user } = useQuery(currentUserQueryOptions());
  const translate = (key: string, params?: Record<string, unknown>) =>
    params ? t(key, params as Record<string, string>) : t(key);
  const message = buildTurnoFirstMessage({
    firstName: firstNameOf(user?.name),
    about,
    t: translate,
  });

  return (
    <div
      className="flex w-full flex-col gap-6 pt-6 pb-2"
      data-testid="turno-first-message"
      data-turno-welcome
    >
      <TurnoSays>
        <TurnoHeader />
        {message.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {connectedApps.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-2 pt-0.5"
            data-testid="turno-connected-badges"
          >
            <span className="text-sm text-muted-foreground">
              {t("I'm already connected to:")}
            </span>
            {connectedApps.map((app) => (
              <span className={CHIP} key={app.key}>
                <BrandMark className="size-3.5" id={app.key} name={app.name} />
                <span>{app.name}</span>
              </span>
            ))}
          </div>
        ) : null}
        {message.extraParagraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        <p>{message.closing}</p>
      </TurnoSays>

      {activeReply ? (
        <>
          <div className="flex justify-end">
            <p className="max-w-[65%] rounded-[1.375rem] bg-muted px-4 py-2.5 text-[15px] leading-6">
              {activeReply.prompt}
            </p>
          </div>
          <div data-testid={`turno-pill-reply-${activeReply.id}`}>
            <TurnoSays>
              <ReplyBody text={activeReply.body} />
              {activeReply.id === "connect" ? (
                <div
                  className="flex flex-wrap gap-2 pt-0.5"
                  data-testid="turno-unconnected-badges"
                >
                  {unconnectedApps.map((app) => (
                    <button
                      className={`${CHIP} transition-colors hover:bg-muted`}
                      key={app.key}
                      onClick={() => onConnectApp(app)}
                      type="button"
                    >
                      <BrandMark
                        className="size-3.5"
                        id={app.key}
                        name={app.name}
                      />
                      <span>{app.name}</span>
                    </button>
                  ))}
                  <Link
                    className={`${CHIP} transition-colors hover:bg-muted`}
                    to="/connections"
                  >
                    {t("See all apps")}
                  </Link>
                </div>
              ) : null}
            </TurnoSays>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function TurnoOnboardingPills({
  disabled = false,
  onSelectPill,
}: {
  disabled?: boolean;
  onSelectPill: (id: TurnoPillId) => void;
}) {
  const { t } = useTranslation();
  const pills: Array<{ id: TurnoPillId; label: string }> = [
    { id: "what", label: t("What can I do in Turno?") },
    { id: "team", label: t("Build my team") },
    { id: "approvals", label: t("How do approvals work?") },
    { id: "connect", label: t("Connect another app") },
  ];

  return (
    <section
      aria-label={t("Quick starts")}
      className="relative mb-2.5 flex w-full flex-wrap gap-2"
      data-testid="turno-onboarding-pills"
    >
      {pills.map((pill) => (
        <button
          className="h-8 rounded-full border border-border bg-background px-3.5 text-[13.5px] text-foreground transition-colors hover:bg-muted disabled:opacity-50"
          disabled={disabled}
          key={pill.id}
          onClick={() => onSelectPill(pill.id)}
          type="button"
        >
          {pill.label}
        </button>
      ))}
    </section>
  );
}

/**
 * Manages the Turno welcome state, connected/unconnected starter app badges, static pill replies,
 * and the 1-click app connection dialog for Turno's first conversation (#505, #809).
 */
export function useTurnoWelcome(enabled: boolean) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { data: user } = useQuery(currentUserQueryOptions());
  const about = useQuery({
    ...onboardingAboutQueryOptions(),
    enabled,
  });
  const plugins = useQuery({ ...pluginsPageQueryOptions(), enabled });
  const connections = useQuery({ ...connectionsQueryOptions(), enabled });
  const addServer = useMutation(addCuratedServerMutationOptions(queryClient));

  const [activeReply, setActiveReply] = useState<TurnoPillReply | null>(null);
  const [connecting, setConnecting] = useState<StarterApp | null>(null);

  const translate = (key: string, params?: Record<string, unknown>) =>
    params ? t(key, params as Record<string, string>) : t(key);
  const apps = starterApps(t);
  const personal = personalConnections(connections.data?.connections ?? []);
  const connectedKeys = new Set(
    personal
      .filter((entry) => entry.revoked !== true)
      .map((entry) => entry.serverId),
  );
  const connectedApps = apps.filter((app) => connectedKeys.has(app.key));
  const unconnectedApps = apps.filter((app) => !connectedKeys.has(app.key));

  const servers = new Map(
    (plugins.data?.servers ?? []).map((server) => [server.id, server]),
  );
  const catalogue = new Map(
    (plugins.data?.catalogue ?? []).map((entry) => [entry.key, entry]),
  );

  const selectPill = (id: TurnoPillId) => {
    if (id === "what") {
      setActiveReply({
        id,
        prompt: t("What can I do in Turno?"),
        body: buildWhatCanIDoReply(translate),
      });
      return;
    }
    if (id === "team") {
      setActiveReply({
        id,
        prompt: t("Build my team"),
        body: buildTeamPillReply(about.data?.segment, i18n.language, translate),
      });
      return;
    }
    if (id === "approvals") {
      setActiveReply({
        id,
        prompt: t("How do approvals work?"),
        body: buildApprovalsPillReply(translate),
      });
      return;
    }
    setActiveReply({
      id: "connect",
      prompt: t("Connect another app"),
      body:
        unconnectedApps.length > 0
          ? t(
              "Sure. These are the ones you haven't connected yet. Tap one and I'll handle the rest:",
            )
          : t(
              "You've already connected the main ones. See the rest in Connections.",
            ),
    });
  };

  const prepareConnect = async (key: string): Promise<boolean> => {
    if (servers.has(key)) return true;
    await addServer.mutateAsync({ key });
    return true;
  };

  const connectDialog = connecting ? (
    <ConnectWithAgentsDialog
      appKey={connecting.key}
      catalogue={catalogue.get(connecting.key)}
      key={connecting.key}
      onOpenChange={(next) => {
        if (!next) setConnecting(null);
      }}
      open
      prepare={() => prepareConnect(connecting.key)}
      server={servers.get(connecting.key)}
      title={connecting.name}
    />
  ) : null;

  return {
    userId: user?.id,
    about: about.data,
    connectedApps,
    unconnectedApps,
    activeReply,
    selectPill,
    openConnect: (app: StarterApp) => setConnecting(app),
    connectDialog,
  };
}
