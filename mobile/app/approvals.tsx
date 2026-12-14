import { Redirect, useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, TextInput, View } from "react-native";
import { Button, Text, useUi } from "../src/ui";
import { type ApprovalInbox, api } from "../src/api";
import { useConnection } from "../src/connection";
import { useLoad } from "../src/use-load";
import { failureText, say } from "../src/words";
export default function ApprovalsScreen() {
  const ui = useUi();
  const { requestId } = useLocalSearchParams<{ requestId?: string }>();
  const { user: session, pending: isPending } = useConnection();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const load = useCallback(() => api<ApprovalInbox>("/api/approvals"), []);
  const inbox = useLoad(load, Boolean(session));
  if (!session && !isPending) return <Redirect href="/" />;
  async function decide(
    id: string,
    decision: "allow_once" | "allow_always" | "deny",
  ) {
    setBusy(id);
    setError("");
    try {
      await api(`/api/approvals/${encodeURIComponent(id)}/decision`, {
        method: "POST",
        body: { decision },
      });
      await inbox.refresh();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy("");
    }
  }
  async function respond(id: string) {
    setBusy(id);
    setError("");
    try {
      await api(`/api/approvals/questions/${encodeURIComponent(id)}/respond`, {
        method: "POST",
        body: { response: answers[id] ?? "" },
      });
      await inbox.refresh();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy("");
    }
  }
  return (
    <ScrollView
      contentContainerStyle={{ padding: 20, gap: 16 }}
      refreshControl={
        <RefreshControl
          tintColor={ui.colors.link}
          colors={[ui.colors.link]}
          refreshing={inbox.pending}
          onRefresh={() => {
            void inbox.refresh();
          }}
        />
      }
    >
      {(error || inbox.error) && (
        <Text accessibilityRole="alert" style={{ color: ui.colors.error }}>
          {error || inbox.error}
        </Text>
      )}
      {inbox.data?.requests
        .filter((request) => request.status === "pending")
        .map((request) => (
          <View
            key={request.id}
            style={{
              gap: 10,
              borderWidth: request.id === requestId ? 2 : 1,
              borderColor: ui.colors.border,
              borderRadius: 8,
              padding: 14,
            }}
          >
            <Text style={{ fontWeight: "600" }}>
              {request.botId ?? request.action?.botId} asks to use{" "}
              {request.toolRef ?? request.action?.toolRef}
            </Text>
            <Text>
              {request.effect ?? request.action?.effect} ·{" "}
              {request.scope ?? request.action?.scope}
            </Text>
            <Text>
              {JSON.stringify(request.preview ?? request.action?.args, null, 2)}
            </Text>
            <Button
              disabled={Boolean(busy)}
              title={say("Allow once")}
              onPress={() => {
                void decide(request.id, "allow_once");
              }}
            />
            {/* Not for a check-in task's approval: tasks ask before every change, rules or not. */}
            {request.action?.policy?.source === "task" ? null : (
              <Button
                disabled={Boolean(busy)}
                title={say("Always allow this scope")}
                onPress={() => {
                  void decide(request.id, "allow_always");
                }}
              />
            )}
            <Button
              disabled={Boolean(busy)}
              title={say("Deny")}
              onPress={() => {
                void decide(request.id, "deny");
              }}
            />
          </View>
        ))}
      {inbox.data?.questions?.map((question) => (
        <View
          key={question.id}
          style={{
            gap: 10,
            borderWidth: question.id === requestId ? 2 : 1,
            borderColor: ui.colors.border,
            borderRadius: 8,
            padding: 14,
          }}
        >
          <Text style={{ fontWeight: "600" }}>{question.botId}</Text>
          <Text>{question.question}</Text>
          {question.why && <Text>{question.why}</Text>}
          <TextInput
            placeholderTextColor={ui.colors.muted}
            accessibilityLabel={say("Your answer")}
            multiline
            placeholder={say("Your answer")}
            value={answers[question.id] ?? ""}
            onChangeText={(answer) =>
              setAnswers((current) => ({ ...current, [question.id]: answer }))
            }
            style={ui.input}
          />
          <Button
            disabled={Boolean(busy) || !answers[question.id]?.trim()}
            title={say("Send answer")}
            onPress={() => {
              void respond(question.id);
            }}
          />
        </View>
      ))}
      {inbox.data?.requests.every((request) => request.status !== "pending") &&
        !inbox.data.questions?.length && (
          <Text>{say("No pending requests.")}</Text>
        )}
    </ScrollView>
  );
}
