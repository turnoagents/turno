import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { COLOR_IDS, type ColorId } from "@/components/agents/bot-face-art";
import {
  firstRunTurnoSeed,
  GAZE_EXPRESSIONS,
} from "@/components/agents/bot-face-seed";
import {
  BotTurnoFace,
  FACE_DISC_COLORS,
} from "@/components/agents/bot-turno-face";
import { Input } from "@/components/ui/input";
import { agentInputFrom } from "@/lib/agents/form";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { type Area, type AreaId, areas } from "@/lib/first-run/areas";
import { cn } from "@/lib/utils";
import {
  Actions,
  ChoiceList,
  ChoiceRow,
  Lede,
  Notice,
  Primary,
  TextLink,
  Title,
} from "./parts";
import { Scene, useStage } from "./stage";

/** What step three hands to the last screen. */
export type CreatedAgent = {
  id: string;
  name: string;
  color: ColorId;
  look: 0 | 1 | 2;
  /** The family's seed for this agent, so the ready screen draws what the list will. */
  seed: string;
  draft: string;
  /** Which area it came from, so the ready screen can say what the first request still needs. */
  area: AreaId;
};

/** The first request, drawn as the person will see it in the conversation: written, not sent. */
export function DraftBubble({
  text,
  ready = false,
}: {
  text: string;
  ready?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full max-w-[420px] flex-col items-start gap-2.5 lg:items-end">
      <p
        className="rounded-[18px_18px_4px_18px] border-[1.5px] border-dashed border-(--brand-accent) bg-(--brand-accent)/10 px-[18px] py-3.5 text-base leading-snug text-foreground lg:text-[17px]"
        data-testid="first-run-draft"
      >
        {text}
      </p>
      <span className="text-sm text-muted-foreground/80">
        {ready
          ? t(
              "Your first request is waiting in the conversation, not sent yet.",
            )
          : t(
              "Your first request, already written. You review it and send it later.",
            )}
      </span>
    </div>
  );
}

/**
 * Step three: what you want help with, then the agent that comes out of it with its face. One area
 * makes one ready agent, with the first request written for it; the face and colour are a choice
 * the person can take or leave. The agent is created when they say so, and never before.
 */
export function AgentStep({
  onCreated,
}: {
  onCreated: (agent: CreatedAgent) => void;
}) {
  const { t } = useTranslation();
  const { swap } = useStage();
  const queryClient = useQueryClient();
  const nameField = useId();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const create = useMutation(createAgentMutationOptions(queryClient));
  const list = useMemo(() => areas(), []);
  const [view, setView] = useState<"use" | "agent" | "picker">("use");
  const [area, setArea] = useState<Area>(list[0] as Area);
  const [name, setName] = useState("");
  const [color, setColor] = useState<ColorId>("coral");
  const [look, setLook] = useState<0 | 1 | 2>(0);
  const go = (next: typeof view) => swap(() => setView(next));

  const choose = (id: AreaId) => {
    const picked = list.find((item) => item.id === id) as Area;
    setArea(picked);
    setName(picked.agentName);
    setColor(picked.color);
    go("agent");
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed || create.isPending) return;
    const avatarSeed = firstRunTurnoSeed({
      name: trimmed,
      area: area.id,
      expression: GAZE_EXPRESSIONS[look],
      color,
    });
    const agent = await create.mutateAsync(
      agentInputFrom({
        name: trimmed,
        title: area.label,
        roleDescription: area.instructions,
        visibility: "private",
        endpoint: "",
        authValue: "",
        ...(capabilities.data?.agentAvatar ? { avatarSeed } : {}),
      }),
    );
    onCreated({
      id: agent.id,
      name: agent.name,
      color,
      look,
      seed: avatarSeed,
      draft: area.draft,
      area: area.id,
    });
  };

  if (view === "use") {
    return (
      <Scene face={{ mode: "ring", gaze: 1, size: "big" }} id="agent-use">
        <Title>{t("What do you want help with first?")}</Title>
        <Lede>
          {t(
            "Pick one. The agent comes ready, and you change whatever you like later.",
          )}
        </Lede>
        <ChoiceList>
          {list.map((item) => (
            <ChoiceRow
              hint={item.hint}
              key={item.id}
              onClick={() => choose(item.id)}
              title={item.label}
            />
          ))}
        </ChoiceList>
      </Scene>
    );
  }

  if (view === "picker") {
    const COLOR_NAME: Record<ColorId, string> = {
      mint: t("Mint"),
      coral: t("Coral"),
      pink: t("Pink"),
      blue: t("Blue"),
      amber: t("Amber"),
      violet: t("Violet"),
      teal: t("Teal"),
      orange: t("Orange"),
    };
    const LOOKS = [t("Straight ahead"), t("Looking up"), t("Looking at the t")];
    return (
      <Scene
        face={{
          mode: "agent",
          area: area.id,
          color,
          gaze: look,
          size: "big",
          label: name,
        }}
        id="agent-picker"
        side={
          <div className="flex flex-col gap-4 lg:items-center">
            <div className="flex flex-wrap gap-3 lg:justify-center">
              {COLOR_IDS.map((id) => (
                <button
                  aria-label={COLOR_NAME[id]}
                  aria-pressed={id === color}
                  className={cn(
                    "size-[34px] rounded-full shadow-[inset_0_0_0_2px_rgb(0_0_0/0.08)] outline-offset-[3px] focus-visible:outline-2",
                    id === color && "outline-2 outline-foreground",
                  )}
                  key={id}
                  onClick={() => setColor(id)}
                  style={{ background: FACE_DISC_COLORS[id] }}
                  type="button"
                />
              ))}
            </div>
            <div className="flex gap-3 lg:justify-center">
              {([0, 1, 2] as const).map((index) => (
                <button
                  aria-label={LOOKS[index]}
                  aria-pressed={index === look}
                  className={cn(
                    "grid size-[50px] place-items-center rounded-full shadow-[inset_0_0_0_1.5px_var(--border)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
                    index === look &&
                      "shadow-[inset_0_0_0_2px_var(--foreground)]",
                  )}
                  key={index}
                  onClick={() => setLook(index)}
                  type="button"
                >
                  <BotTurnoFace
                    decorative
                    name={name}
                    seed={firstRunTurnoSeed({
                      name,
                      area: area.id,
                      expression: GAZE_EXPRESSIONS[index],
                      color,
                    })}
                    size={40}
                  />
                </button>
              ))}
            </div>
          </div>
        }
      >
        <Title>{t("Choose its face.")}</Title>
        <Lede>
          {t("It's how you recognise it in the list and in conversations.")}
        </Lede>
        <Actions>
          <Primary onClick={() => go("agent")}>{t("Done")}</Primary>
        </Actions>
      </Scene>
    );
  }

  return (
    <Scene
      face={{
        mode: "agent",
        area: area.id,
        color,
        gaze: look,
        anim: "pop",
        size: "big",
        label: name,
      }}
      id="agent-made"
      side={<DraftBubble text={area.draft} />}
    >
      <Title>{t("Here's your agent.")}</Title>
      <Lede>{area.agentPitch}</Lede>
      <label className="block w-full max-w-[440px]" htmlFor={nameField}>
        <span className="mb-2 block text-[14.5px] text-muted-foreground">
          {t("Name")}
        </span>
        <Input
          size="xl"
          disabled={create.isPending}
          id={nameField}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
      </label>
      {capabilities.data?.agentAvatar ? (
        <div className="mt-3.5">
          <TextLink onClick={() => go("picker")}>
            {t("Change face and colour")}
          </TextLink>
        </div>
      ) : null}
      {create.error ? (
        <div className="mt-3.5">
          <Notice tone="bad">{create.error.message}</Notice>
        </div>
      ) : null}
      <Actions>
        <Primary
          disabled={!name.trim() || create.isPending}
          onClick={() => void submit().catch(() => undefined)}
        >
          {create.isPending ? t("Creating…") : t("Create the agent")}
        </Primary>
        <TextLink onClick={() => go("use")}>
          {t("Pick something else")}
        </TextLink>
      </Actions>
    </Scene>
  );
}
