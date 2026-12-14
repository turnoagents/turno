import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useCallback } from "react";
import { Alert, Switch, View } from "react-native";
import { api, type Routine, type RoutineRun } from "../src/api";
import { useConnection } from "../src/connection";
import { runColors, RUN_LABELS, when } from "../src/routines";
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

/** One routine: Active, schedule, next run, instruction, Run now, and its run history. */
export default function RoutineScreen() {
  const ui = useUi();
  const { routineId = "" } = useLocalSearchParams<{ routineId: string }>();
  const { user: session, pending: isPending } = useConnection();
  const action = useAction();
  const loadRoutines = useCallback(
    () => api<{ routines: Routine[] }>("/api/routines"),
    [],
  );
  const routines = useLoad(loadRoutines, Boolean(session));
  const loadRuns = useCallback(
    () =>
      api<{ runs: RoutineRun[] }>(
        `/api/routines/${encodeURIComponent(routineId)}/runs`,
      ),
    [routineId],
  );
  const runs = useLoad(loadRuns, Boolean(session && routineId));
  if (!session && !isPending) return <Redirect href="/" />;
  const routine = routines.data?.routines.find((item) => item.id === routineId);
  const running = runs.data?.runs.some((run) => run.status === "running");

  async function setActive(enabled: boolean) {
    await action.run("active", async () => {
      await api(`/api/routines/${encodeURIComponent(routineId)}/enabled`, {
        method: "PUT",
        body: { enabled },
      });
      await routines.refresh();
    });
  }
  async function runNow() {
    await action.run("run", async () => {
      await api(`/api/routines/${encodeURIComponent(routineId)}/run`, {
        method: "POST",
      });
      await runs.refresh();
    });
  }
  async function remove() {
    const removed = await action.run("delete", () =>
      api(`/api/routines/${encodeURIComponent(routineId)}`, {
        method: "DELETE",
      }),
    );
    if (removed) router.back();
  }

  return (
    <Screen
      refreshing={routines.pending || runs.pending}
      onRefresh={() => {
        void routines.refresh();
        void runs.refresh();
      }}
    >
      <Problem message={action.error || routines.error || runs.error} />
      {routines.data && !routine && (
        <Text>{say("This routine no longer exists.")}</Text>
      )}
      {routine && (
        <>
          <View
            style={[
              ui.card,
              {
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              },
            ]}
          >
            <Text style={{ fontWeight: "600" }}>{say("Active")}</Text>
            <Switch
              accessibilityLabel={say("Active")}
              value={routine.enabled}
              disabled={Boolean(action.busy)}
              onValueChange={(enabled) => {
                void setActive(enabled);
              }}
            />
          </View>
          <View style={ui.card}>
            <Text style={ui.muted}>{say("Schedule")}</Text>
            <Text>
              {routine.schedule} ({routine.timezone})
            </Text>
            <Text style={ui.muted}>{say("Next run")}</Text>
            <Text>{routine.enabled ? when(routine.nextRunAt) : "Paused"}</Text>
            <Text style={ui.muted}>{say("Instruction")}</Text>
            <Text>{routine.instruction}</Text>
            <Text style={ui.muted}>{say("Reports in")}</Text>
            <Text>
              {routine.channel.gone
                ? "A deleted conversation. Change it from chat."
                : (routine.channel.name ?? "A conversation")}
            </Text>
          </View>
          <Button
            title={running ? "Running…" : "Run now"}
            disabled={!routine.enabled || Boolean(action.busy) || running}
            onPress={() => {
              void runNow();
            }}
          />
          {!routine.enabled && (
            <Text style={ui.muted}>{say("Turn on Active to run it.")}</Text>
          )}
          <Section title={say("Run history")}>
            {runs.data?.runs.length === 0 && (
              <Text style={ui.muted}>{say("No runs yet")}</Text>
            )}
            {runs.data?.runs.map((run) => (
              <View key={run.id} style={ui.card}>
                <Text
                  style={{
                    fontWeight: "600",
                    color: runColors(ui)[run.status],
                  }}
                >
                  {RUN_LABELS[run.status]}
                </Text>
                <Text style={ui.muted}>
                  Started {when(run.startedAt)}
                  {run.finishedAt ? ` · finished ${when(run.finishedAt)}` : ""}
                </Text>
                {run.error ? (
                  <Text style={{ color: ui.colors.error }}>{run.error}</Text>
                ) : null}
              </View>
            ))}
          </Section>
          <Button
            title={say("Delete routine")}
            color={ui.colors.error}
            disabled={Boolean(action.busy)}
            onPress={() =>
              Alert.alert(
                "Delete this routine?",
                "It stops running and its history is removed.",
                [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete",
                    style: "destructive",
                    onPress: () => {
                      void remove();
                    },
                  },
                ],
              )
            }
          />
        </>
      )}
    </Screen>
  );
}
