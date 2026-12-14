import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AvatarPicker } from "@/components/agents/avatar-picker";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import type { AgentFormValues } from "@/lib/agents/form";
import type { AgentModel } from "@/lib/agents/mutations";
import {
  botCardAnswer,
  checkProposal,
  createdBotIdIn,
  filterGrantableApps,
  type ProposedBot,
  wasCreated,
} from "@/lib/agents/proposal";

/**
 * The coworker a Bot has written, put in front of the person before it exists.
 *
 * WHY THERE IS A CARD AT ALL. A coworker is not a document: the role description below becomes a
 * standing instruction handed to a model on every turn in every channel it is in, and it was written
 * by something that was told about the job second-hand. So the same rule the template consent screen
 * follows applies here — the whole of that text is shown, unabridged and unclipped, before anything
 * is created, because a person cannot agree to instructions they were not shown.
 *
 * The whole tool is this card. There is no handler behind it: the run suspends here, and nothing is
 * written until a button is pressed.
 *
 * WHAT IT MAY GRANT (#505, a PO decision that replaced "skills only"). Besides the agreed skills, the
 * person may tick apps they themselves already connected; every box starts unticked, an app that is
 * not connected cannot be ticked (`filterGrantableApps`), and each grant goes through the ordinary
 * `POST /api/plugins/grants`, so the server still decides whether this person may. Still no address,
 * no boundary and no visibility change: the coworker arrives private.
 */
/** What creating actually did, since creating, routing, and granting are separate calls. */
export type CreatedBot = {
  agentId: string;
  name: string;
  granted: string[];
  failed: string[];
  grantedApps?: string[];
  failedApps?: string[];
};

export type ProposedBotModelOption = {
  value: string;
  label: string;
  model: AgentModel;
};

export type ProposedBotAppOption = {
  key: string;
  name: string;
};

export type ProposedBotCreateOptions = {
  model?: AgentModel | null;
  apps?: string[];
};

export type ProposedBotCardProps = {
  /** Partial while the model is still streaming the arguments. */
  args: Partial<ProposedBot>;
  clashes?: { title: string; ownership: string };
  /** Answering resumes the Bot. Absent while streaming, and once this card has been answered. */
  respond?: (result: unknown) => Promise<void>;
  /** The recorded answer, once there is one. Completed cards show it instead of controls. */
  result?: string;
  /** Pre-selected unused felt character seed (`feltro:NNN`, 001..100). */
  initialFaceSeed?: string;
  /** Available models from the connected AI account(s); first/default is pre-selected. */
  modelOptions?: readonly ProposedBotModelOption[];
  /** Already-connected apps the person may opt into granting (all unchecked by default). */
  connectedApps?: readonly ProposedBotAppOption[];
  create: (
    values: AgentFormValues,
    skills: string[],
    options?: ProposedBotCreateOptions,
  ) => Promise<CreatedBot>;
};

export function ProposedBotCard({
  args,
  clashes,
  respond,
  result,
  initialFaceSeed = "feltro:001",
  modelOptions = [],
  connectedApps = [],
  create,
}: ProposedBotCardProps) {
  const [sending, setSending] = useState<"create" | "decline" | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [faceSeed, setFaceSeed] = useState<string>(initialFaceSeed);
  const [pickingFace, setPickingFace] = useState(false);
  const [selectedModelValue, setSelectedModelValue] = useState<string>(
    modelOptions[0]?.value ?? "",
  );
  // Apps always start unchecked by default (#505).
  const [checkedApps, setCheckedApps] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!selectedModelValue && modelOptions[0]?.value) {
      setSelectedModelValue(modelOptions[0].value);
    }
  }, [modelOptions, selectedModelValue]);

  if (result !== undefined) {
    const madeId = wasCreated(result) ? createdBotIdIn(result) : null;
    return (
      <GalleryFrame
        action={<Badge tone="neutral">{i18n.t("Done")}</Badge>}
        title={titleFor(args.name, clashes)}
      >
        <p className="text-sm">{result}</p>
        {madeId ? <TalkToIt agentId={madeId} name={args.name} /> : null}
      </GalleryFrame>
    );
  }

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(args.name, clashes)}>
        <p className="text-muted-foreground text-sm">
          {i18n.t("Writing the agent…")}
        </p>
      </GalleryFrame>
    );
  }

  const checked = checkProposal(args);
  if (!checked.ok) {
    return <Unwritable problems={checked.problems} respond={respond} />;
  }
  const { values, skills } = checked;

  const connectedKeys = new Set(connectedApps.map((app) => app.key));
  const selectedModel =
    modelOptions.find((opt) => opt.value === selectedModelValue)?.model ??
    modelOptions[0]?.model ??
    null;

  const toggleApp = (key: string) => {
    if (!connectedKeys.has(key)) return;
    setCheckedApps((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const make = async () => {
    setSending("create");
    setRefusal(null);
    const grantableApps = filterGrantableApps([...checkedApps], connectedKeys);
    let outcome: CreatedBot;
    try {
      outcome = await create({ ...values, avatarSeed: faceSeed }, skills, {
        ...(selectedModel ? { model: selectedModel } : {}),
        apps: grantableApps,
      });
    } catch (cause) {
      setSending(null);
      setRefusal(
        cause instanceof Error
          ? cause.message
          : i18n.t("The agent wasn't created."),
      );
      return;
    }
    await answer(respond, botCardAnswer.created(outcome));
  };

  const decline = async () => {
    setSending("decline");
    await answer(respond, botCardAnswer.declined());
  };

  return (
    <GalleryFrame
      action={<Badge tone="caution">{i18n.t("Waiting on you")}</Badge>}
      caption={
        clashes
          ? i18n.t(
              "There's already a {{title}}, and it's {{ownership}}. Two agents with the same name are hard to tell apart.",
              {
                title: clashes.title,
                ownership:
                  clashes.ownership === "the deployment's"
                    ? i18n.t("built into Turno")
                    : clashes.ownership,
              },
            )
          : i18n.t("Nothing is created until you press Create it.")
      }
      title={titleFor(values.name, clashes)}
    >
      <div className="mb-3 flex items-center gap-3">
        <BotTurnoFace name={values.name} seed={faceSeed} size={44} />
        {/* Name and job are in the list below, whole and unclipped; here only the face. */}
        <div className="flex-1" />
        <Button
          disabled={Boolean(sending)}
          onClick={() => setPickingFace((open) => !open)}
          size="sm"
          type="button"
          variant="outline"
        >
          {pickingFace ? i18n.t("Done") : i18n.t("Change")}
        </Button>
      </div>

      {pickingFace ? (
        <div className="mb-3 rounded-lg border border-border bg-muted/20 p-3">
          <AvatarPicker
            allowImage={false}
            currentSeed={faceSeed}
            name={values.name}
            onChange={(choice) => {
              if (choice?.kind === "face") {
                setFaceSeed(choice.seed);
              }
            }}
          />
        </div>
      ) : null}

      <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="truncate text-muted-foreground">{i18n.t("Name")}</dt>
        <dd className="min-w-0 break-words font-medium">{values.name}</dd>
        <dt className="truncate text-muted-foreground">{i18n.t("Job")}</dt>
        <dd className="min-w-0 break-words">{values.title}</dd>
        <dt className="truncate text-muted-foreground">{i18n.t("Skills")}</dt>
        <dd className="min-w-0 break-words">
          {skills.length > 0 ? (
            <span className="font-mono text-xs">
              {skills.map((slug) => `/${slug}`).join(", ")}
            </span>
          ) : (
            <span className="text-muted-foreground">{i18n.t("None")}</span>
          )}
        </dd>
        {modelOptions.length > 0 ? (
          <>
            <dt className="truncate text-muted-foreground">
              <label htmlFor="proposed-bot-model">{i18n.t("Model")}</label>
            </dt>
            <dd className="min-w-0">
              <select
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
                disabled={Boolean(sending)}
                id="proposed-bot-model"
                onChange={(event) => setSelectedModelValue(event.target.value)}
                value={selectedModelValue}
              >
                {modelOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </dd>
          </>
        ) : null}
      </dl>

      {connectedApps.length > 0 ? (
        <fieldset className="mt-3 space-y-1.5">
          <legend className="text-xs text-muted-foreground">
            {i18n.t("Apps this agent can use (optional)")}
          </legend>
          <div className="flex flex-wrap gap-2">
            {connectedApps.map((app) => (
              <label
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1 text-xs"
                key={app.key}
              >
                <input
                  checked={checkedApps.has(app.key)}
                  disabled={Boolean(sending)}
                  onChange={() => toggleApp(app.key)}
                  type="checkbox"
                />
                <span>{app.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <p className="mt-3 text-muted-foreground text-xs">
        {i18n.t("Its instructions. It follows these every time it replies.")}
      </p>
      {/*
       * Scrolled rather than clamped, and the distinction is the whole point of the card. A clamp
       * hides the second half of an instruction that will run on somebody's behalf from the one
       * person being asked to agree to it; a scroller keeps every character reachable.
       */}
      <p className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
        {values.roleDescription}
      </p>

      <p className="mt-2 text-muted-foreground text-xs">
        {connectedApps.length > 0
          ? i18n.t("It starts private and only gets the apps you tick above.")
          : i18n.t(
              "It starts private, with no apps. Apps are added on its page afterwards.",
            )}
      </p>

      {refusal ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {refusal}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <Button
          disabled={Boolean(sending)}
          onClick={() => void decline()}
          size="sm"
          variant="outline"
        >
          {sending === "decline" ? "…" : i18n.t("Don't create")}
        </Button>
        <Button
          disabled={Boolean(sending)}
          onClick={() => void make()}
          size="sm"
        >
          {sending === "create" ? i18n.t("Creating…") : i18n.t("Create it")}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function titleFor(
  name: string | undefined,
  clashes: { title: string } | undefined,
): string {
  const called = name?.trim() ? name.trim() : i18n.t("a new agent");
  return clashes
    ? i18n.t("Create {{name}}, again", { name: called })
    : i18n.t("Create {{name}}", { name: called });
}

function TalkToIt({
  agentId,
  name,
}: {
  agentId: string;
  name: string | undefined;
}) {
  return (
    <Link
      className="mt-2 inline-block text-sm underline underline-offset-4"
      params={{ agentId }}
      to="/bots/$agentId"
    >
      {i18n.t("Open {{name}}", { name: name?.trim() || i18n.t("the agent") })}
    </Link>
  );
}

/**
 * A proposal that cannot be created as written.
 *
 * Answered rather than shown as a question, because there is nothing for the person to decide: the
 * fields are wrong in a way the model can fix, and the problems name their field so it can.
 */
function Unwritable({
  problems,
  respond,
}: {
  problems: string[];
  respond: (result: unknown) => Promise<void>;
}) {
  /*
   * Answered once, guarded by a ref rather than by the dependency list: `problems` is rebuilt on
   * every render and the queries behind this card poll, so a value-equal array arrives as a new
   * identity every few seconds and would answer the same tool call again.
   */
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) return;
    answered.current = true;
    void answer(respond, botCardAnswer.unwritable(problems));
  }, [problems, respond]);

  return (
    <GalleryFrame
      action={<Badge tone="neutral">{i18n.t("Not created")}</Badge>}
      title={i18n.t("Create an agent")}
    >
      <p className="text-sm">
        {i18n.t(
          "This agent couldn't be created as written. It's being rewritten.",
        )}
      </p>
    </GalleryFrame>
  );
}

/**
 * Answering, with a failure to answer swallowed deliberately: `respond` only rejects for a run that
 * already ended (a reload, a stop, a card answered in another tab), when the write has already
 * happened or not. Throwing would surface a React error over a decision the person already made.
 */
async function answer(
  respond: (result: unknown) => Promise<void>,
  text: string,
): Promise<void> {
  try {
    await respond(text);
  } catch {
    // The run this card belonged to is gone. Nothing further to do.
  }
}
