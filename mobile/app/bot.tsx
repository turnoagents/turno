import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useCallback } from "react";
import { Pressable, Switch, View } from "react-native";
import {
  api,
  type Bot,
  type BotLifecycle,
  type CheckInItem,
  type Conversation,
  type Routine,
} from "../src/api";
import { useConnection } from "../src/connection";
import { AgentAvatar } from "../src/agent-avatar";
import { hideItem, ItemCard, startItem } from "../src/check-ins";
import {
  ADD_ROUTINE_DRAFT,
  runColors,
  RUN_LABELS,
  when,
} from "../src/routines";
import {
  Button,
  Problem,
  Screen,
  Section,
  useAction,
  Text,
  useUi,
} from "../src/ui";
import { useLoad } from "../src/use-load";
import { say } from "../src/words";

/**
 * The Bot profile: what its check-ins found for the person, pause, its computer, its routines, and
 * what customizes it.
 */
export default function BotScreen() {
  const ui = useUi();
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { user: session, pending: isPending } = useConnection();
  const action = useAction();
  const loadBot = useCallback(
    () => api<{ agent: Bot }>(`/api/agents/${encodeURIComponent(botId)}`),
    [botId],
  );
  const bot = useLoad(loadBot, Boolean(session && botId));
  const loadLifecycle = useCallback(
    () =>
      api<{ lifecycle: BotLifecycle }>(
        `/api/bots/${encodeURIComponent(botId)}/lifecycle`,
      ),
    [botId],
  );
  const lifecycle = useLoad(loadLifecycle, Boolean(session && botId));
  const loadRoutines = useCallback(
    () => api<{ routines: Routine[] }>("/api/routines"),
    [],
  );
  const routines = useLoad(loadRoutines, Boolean(session));
  const loadItems = useCallback(
    () => api<{ suggestions: CheckInItem[] }>("/api/proactive/suggestions"),
    [],
  );
  const items = useLoad(loadItems, Boolean(session));
  if (!session && !isPending) return <Redirect href="/" />;
  const mine = routines.data?.routines.filter(
    (routine) => routine.agentId === botId,
  );
  const found = items.data?.suggestions.filter(
    (item) => item.agentId === botId,
  );
  const paused = lifecycle.data?.lifecycle.paused;
  const name = bot.data?.agent.name ?? "This Bot";

  async function setPaused(next: boolean) {
    await action.run("pause", async () => {
      await api(
        `/api/bots/${encodeURIComponent(botId)}/${next ? "pause" : "resume"}`,
        { method: "POST" },
      );
      await lifecycle.refresh();
    });
  }
  async function setActive(routine: Routine, enabled: boolean) {
    await action.run(routine.id, async () => {
      await api(`/api/routines/${encodeURIComponent(routine.id)}/enabled`, {
        method: "PUT",
        body: { enabled },
      });
      await routines.refresh();
    });
  }
  async function addRoutine() {
    await action.run("add", async () => {
      const page = await api<{ conversations: Conversation[] }>(
        "/api/delivery/conversations",
      );
      const conversation = page.conversations.find(
        (item) => item.active && item.agentIds.includes(botId),
      );
      if (!conversation)
        throw new Error(
          `Start a conversation with ${name} first, then add a routine from it.`,
        );
      router.push({
        pathname: "/conversation",
        params: {
          channelId: conversation.id,
          agentId: botId,
          draft: ADD_ROUTINE_DRAFT,
        },
      });
    });
  }

  return (
    <Screen
      refreshing={
        bot.pending || lifecycle.pending || routines.pending || items.pending
      }
      onRefresh={() => {
        void bot.refresh();
        void lifecycle.refresh();
        void routines.refresh();
        void items.refresh();
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <AgentAvatar
          imageUrl={bot.data?.agent.avatarImageUrl}
          name={name}
          seed={bot.data?.agent.avatarSeed ?? botId}
          size={44}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={ui.heading}>{name}</Text>
          {bot.data?.agent.title ? (
            <Text style={ui.muted}>{bot.data.agent.title}</Text>
          ) : null}
        </View>
      </View>
      <Problem
        message={
          action.error ||
          bot.error ||
          lifecycle.error ||
          routines.error ||
          items.error
        }
      />
      {found?.length ? (
        <Section title={say("Needs you")}>
          {found.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              botName={name}
              busy={action.busy}
              onStart={() => {
                void action.run(`start:${item.id}`, async () => {
                  await startItem(item);
                  void items.refresh();
                });
              }}
              onHide={() => {
                void action.run(`hide:${item.id}`, async () => {
                  await hideItem(item);
                  await items.refresh();
                });
              }}
            />
          ))}
        </Section>
      ) : null}
      <View style={ui.card}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontWeight: "600" }}>
              {paused === undefined
                ? "Checking…"
                : paused
                  ? "Paused"
                  : "Active"}
            </Text>
            <Text style={ui.muted}>
              {paused
                ? "It does no work for you, including routines, until you resume it."
                : "Pausing stops its running work for you and skips routines."}
            </Text>
          </View>
          <Switch
            accessibilityLabel={`${name} is active`}
            value={paused === false}
            disabled={paused === undefined || Boolean(action.busy)}
            onValueChange={(active) => {
              void setPaused(!active);
            }}
          />
        </View>
      </View>
      <Button
        title={say("Open computer")}
        onPress={() =>
          router.push({ pathname: "/computer", params: { botId } })
        }
      />
      <Section title={say("Routines")}>
        {mine?.map((routine) => (
          <Pressable
            key={routine.id}
            accessibilityRole="link"
            accessibilityLabel={`Routine: ${routine.instruction}`}
            onPress={() =>
              router.push({
                pathname: "/routine",
                params: { routineId: routine.id },
              })
            }
            style={ui.card}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text numberOfLines={2} style={{ fontWeight: "600" }}>
                  {routine.instruction}
                </Text>
                <Text style={ui.muted}>
                  {routine.schedule} · {routine.timezone}
                </Text>
                <Text style={ui.muted}>
                  {routine.enabled
                    ? `Next run ${when(routine.nextRunAt)}`
                    : "Paused"}
                </Text>
                {routine.lastRun?.status ? (
                  <Text
                    style={{ color: runColors(ui)[routine.lastRun.status] }}
                  >
                    Last run: {RUN_LABELS[routine.lastRun.status]}
                  </Text>
                ) : null}
              </View>
              <Switch
                accessibilityLabel={say("Active")}
                value={routine.enabled}
                disabled={Boolean(action.busy)}
                onValueChange={(enabled) => {
                  void setActive(routine, enabled);
                }}
              />
            </View>
          </Pressable>
        ))}
        {mine?.length === 0 && (
          <Text style={ui.muted}>{say("No routines yet.")}</Text>
        )}
        <Button
          title={say("Add routine")}
          disabled={Boolean(action.busy)}
          onPress={() => {
            void addRoutine();
          }}
        />
      </Section>
      <Section title={say("Customize")}>
        {[
          {
            label: "Plugins",
            go: () => router.push({ pathname: "/plugins", params: { botId } }),
          },
          { label: "Memory", go: () => router.push("/memory") },
          {
            label: "Custom rules",
            go: () => router.push({ pathname: "/rules", params: { botId } }),
          },
        ].map((item) => (
          <Pressable
            key={item.label}
            accessibilityRole="link"
            onPress={item.go}
            style={ui.card}
          >
            <Text style={{ color: ui.colors.link, fontSize: 16 }}>
              {item.label}
            </Text>
          </Pressable>
        ))}
      </Section>
    </Screen>
  );
}
