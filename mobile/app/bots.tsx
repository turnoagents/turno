import { Redirect, router } from "expo-router";
import { useCallback } from "react";
import { Pressable, View } from "react-native";
import { AgentAvatar } from "../src/agent-avatar";
import { api, type Bot } from "../src/api";
import { useConnection } from "../src/connection";
import { Problem, Screen, Text, useUi } from "../src/ui";
import { useLoad } from "../src/use-load";
import { say } from "../src/words";

/** Every Bot this person can reach, each opening its profile. */
export default function BotsScreen() {
  const ui = useUi();
  const { user: session, pending: isPending } = useConnection();
  const load = useCallback(() => api<{ agents: Bot[] }>("/api/agents"), []);
  const bots = useLoad(load, Boolean(session));
  if (!session && !isPending) return <Redirect href="/" />;
  return (
    <Screen refreshing={bots.pending} onRefresh={() => void bots.refresh()}>
      <Problem message={bots.error} />
      {bots.data?.agents.map((bot) => (
        <Pressable
          key={bot.id}
          accessibilityRole="link"
          accessibilityLabel={`Open ${bot.name}`}
          onPress={() =>
            router.push({ pathname: "/bot", params: { botId: bot.id } })
          }
          style={ui.card}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <AgentAvatar
              imageUrl={bot.avatarImageUrl}
              name={bot.name}
              seed={bot.avatarSeed ?? bot.id}
              size={36}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <Text
                style={{
                  fontSize: 17,
                  fontWeight: "600",
                  color: ui.colors.link,
                }}
              >
                {bot.name}
              </Text>
              {bot.title ? <Text style={ui.muted}>{bot.title}</Text> : null}
            </View>
          </View>
        </Pressable>
      ))}
      {bots.data?.agents.length === 0 && (
        <Text>
          {say("No Bots yet. Create one in OpenBot on your computer.")}
        </Text>
      )}
    </Screen>
  );
}
