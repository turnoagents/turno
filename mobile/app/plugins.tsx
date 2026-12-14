import { Redirect, useLocalSearchParams } from "expo-router";
import { useCallback } from "react";
import { Switch, View } from "react-native";
import { api, type GrantedPlugins, type SkillSummary } from "../src/api";
import { useConnection } from "../src/connection";
import { Problem, Screen, Section, useAction, Text, useUi } from "../src/ui";
import { useLoad } from "../src/use-load";
import { say } from "../src/words";

/** What a Bot can use: skills switched on and off here, connected tools listed. */
export default function PluginsScreen() {
  const ui = useUi();
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { user: session, pending: isPending } = useConnection();
  const action = useAction();
  const loadGranted = useCallback(
    () => api<GrantedPlugins>(`/api/plugins/for/${encodeURIComponent(botId)}`),
    [botId],
  );
  const granted = useLoad(loadGranted, Boolean(session && botId));
  const loadCatalogue = useCallback(
    () => api<{ skills: SkillSummary[] }>("/api/plugins"),
    [],
  );
  const catalogue = useLoad(loadCatalogue, Boolean(session));
  if (!session && !isPending) return <Redirect href="/" />;
  const on = new Set(granted.data?.skills.map((skill) => skill.slug));

  const setSkill = (slug: string, enabled: boolean) =>
    action.run(slug, async () => {
      if (enabled)
        await api("/api/plugins/grants", {
          method: "POST",
          body: { kind: "skill", ref: slug, agentId: botId },
        });
      else
        await api(
          `/api/plugins/grants?kind=skill&ref=${encodeURIComponent(slug)}&agentId=${encodeURIComponent(botId)}`,
          { method: "DELETE" },
        );
      await granted.refresh();
    });

  return (
    <Screen
      refreshing={granted.pending || catalogue.pending}
      onRefresh={() => {
        void granted.refresh();
        void catalogue.refresh();
      }}
    >
      <Problem message={action.error || granted.error || catalogue.error} />
      <Section title={say("Skills")}>
        {catalogue.data?.skills.length === 0 && (
          <Text style={ui.muted}>{say("No skills yet.")}</Text>
        )}
        {catalogue.data?.skills.map((skill) => (
          <View
            key={skill.slug}
            style={[
              ui.card,
              { flexDirection: "row", alignItems: "center", gap: 12 },
            ]}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ fontWeight: "600" }}>
                {skill.title} (/{skill.slug})
              </Text>
              <Text style={ui.muted}>{skill.summary}</Text>
            </View>
            <Switch
              accessibilityLabel={`Use ${skill.title}`}
              value={on.has(skill.slug)}
              disabled={Boolean(action.busy) || !granted.data}
              onValueChange={(enabled) => {
                void setSkill(skill.slug, enabled);
              }}
            />
          </View>
        ))}
      </Section>
      <Section title={say("Connected tools")}>
        <Text style={ui.muted}>
          Connecting an app needs its sign-in, so add and remove tools in
          OpenBot on your computer.
        </Text>
        {granted.data?.tools.length === 0 && (
          <Text style={ui.muted}>{say("No connected tools.")}</Text>
        )}
        {granted.data?.tools.map((tool) => (
          <View key={tool.ref} style={ui.card}>
            <Text style={{ fontWeight: "600" }}>{tool.ref}</Text>
            {tool.description ? (
              <Text numberOfLines={3} style={ui.muted}>
                {tool.description}
              </Text>
            ) : null}
          </View>
        ))}
      </Section>
    </Screen>
  );
}
