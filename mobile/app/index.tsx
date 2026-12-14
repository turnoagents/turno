import { Link, router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { api, type Conversation } from "../src/api";
import { signIn, signInEnterprise, signInWithPassword } from "../src/auth";
import { useConnection } from "../src/connection";
import { registerPush, unregisterPush } from "../src/notifications";
import { Button, Text, useUi } from "../src/ui";
import { useLoad } from "../src/use-load";
import { failureText, say } from "../src/words";

/**
 * THE FIRST SCREEN ONCE CONNECTED (`MOBILE-APP` #122): who is signed in, the three lists that matter
 * on a phone, and the conversations. The address is read from the connection, not from the build, so
 * the screen also offers the way to change it.
 */
export default function Home() {
  const ui = useUi();
  const {
    address,
    client,
    clearAddress,
    user: session,
    pending: isPending,
  } = useConnection();
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [pushRegistered, setPushRegistered] = useState(false);
  const [older, setOlder] = useState<Conversation[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload for whoever is signed in now, not the previous person
  useEffect(() => {
    setOlder([]);
    setOlderCursor(undefined);
    setPushRegistered(false);
  }, [session?.userId]);
  const loadOptions = useCallback(
    () =>
      api<{
        authProviders?: ("google" | "microsoft" | "okta")[];
        ssoConfigured?: boolean;
        passwordAuth?: boolean;
      }>("/api/capabilities"),
    [],
  );
  const options = useLoad(loadOptions, !session);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload for whoever is signed in now, not the previous person
  const loadConversations = useCallback(
    () =>
      api<{ conversations: Conversation[]; nextCursor: string | null }>(
        "/api/delivery/conversations",
      ),
    [session?.userId],
  );
  const conversations = useLoad(loadConversations, Boolean(session));
  const nextCursor =
    olderCursor === undefined ? conversations.data?.nextCursor : olderCursor;
  const allConversations = Array.from(
    new Map(
      [...(conversations.data?.conversations ?? []), ...older].map((item) => [
        item.id,
        item,
      ]),
    ).values(),
  );
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ScrollView
      contentContainerStyle={{ padding: 20, gap: 16 }}
      refreshControl={
        <RefreshControl
          tintColor={ui.colors.link}
          colors={[ui.colors.link]}
          refreshing={conversations.pending}
          onRefresh={() => {
            void conversations.refresh();
          }}
        />
      }
    >
      <Text style={{ fontSize: 24, fontWeight: "600" }}>
        {session
          ? say("Welcome, {{name}}", {
              name: session.name ?? session.email,
            })
          : say("Sign in to Turno")}
      </Text>
      <View style={{ gap: 2 }}>
        <Text style={{ color: ui.colors.muted }}>{address}</Text>
        <Pressable
          onPress={() => {
            void act(async () => {
              await clearAddress();
              router.replace("/connect");
            });
          }}
        >
          <Text style={{ color: ui.colors.link }}>{say("Change server")}</Text>
        </Pressable>
      </View>
      {(error || options.error || conversations.error) && (
        <Text accessibilityRole="alert" style={{ color: ui.colors.error }}>
          {error || options.error || conversations.error}
        </Text>
      )}
      {!session ? (
        <View style={{ gap: 12 }}>
          <Text>
            {isPending
              ? say("Checking your session…")
              : options.data?.passwordAuth
                ? say("Sign in with your email and password.")
                : say("Continue with your organization account.")}
          </Text>
          {options.data?.authProviders?.map((provider) => (
            <Button
              key={provider}
              disabled={busy || !client}
              title={say("Sign in with {{provider}}", { provider })}
              onPress={() => {
                if (!client) return;
                void act(async () => {
                  await signIn(client, provider);
                  router.replace("/");
                });
              }}
            />
          ))}
          {(options.data?.passwordAuth || options.data?.ssoConfigured) && (
            <>
              <TextInput
                placeholderTextColor={ui.colors.muted}
                accessibilityLabel={
                  options.data?.passwordAuth ? say("Email") : say("Work email")
                }
                placeholder={
                  options.data?.passwordAuth ? say("Email") : say("Work email")
                }
                keyboardType="email-address"
                autoCapitalize="none"
                value={email}
                onChangeText={setEmail}
                style={ui.input}
              />
              {options.data?.passwordAuth && (
                <>
                  <TextInput
                    placeholderTextColor={ui.colors.muted}
                    accessibilityLabel={say("Password")}
                    placeholder={say("Password")}
                    secureTextEntry
                    value={password}
                    onChangeText={setPassword}
                    style={ui.input}
                  />
                  <Button
                    disabled={busy || !email || !password || !client}
                    title={say("Sign in")}
                    onPress={() => {
                      if (!client) return;
                      void act(async () => {
                        await signInWithPassword(client, email, password);
                        router.replace("/");
                      });
                    }}
                  />
                </>
              )}
              {options.data?.ssoConfigured && (
                <Button
                  disabled={busy || !email || !client}
                  title={say("Continue with organization")}
                  onPress={() => {
                    if (!client) return;
                    void act(() => signInEnterprise(client, email));
                  }}
                />
              )}
            </>
          )}
        </View>
      ) : (
        <>
          <Link
            href="/needs-you"
            style={{ fontSize: 18, color: ui.colors.link }}
          >
            {say("Needs you")}
          </Link>
          <Link
            href="/approvals"
            style={{ fontSize: 18, color: ui.colors.link }}
          >
            {say("Questions and approvals")}
          </Link>
          <Link href="/bots" style={{ fontSize: 18, color: ui.colors.link }}>
            {say("Bots, routines and computers")}
          </Link>
          <Link href="/memory" style={{ fontSize: 18, color: ui.colors.link }}>
            {say("Memory")}
          </Link>
          <Button
            disabled={busy}
            title={
              pushRegistered
                ? say("Notifications enabled")
                : say("Enable notifications")
            }
            onPress={() => {
              void act(async () => {
                await registerPush();
                setPushRegistered(true);
              });
            }}
          />
          <Text style={{ fontSize: 20, fontWeight: "600" }}>
            {say("Conversations")}
          </Text>
          {allConversations.map((conversation) => (
            <Link
              key={conversation.id}
              href={{
                pathname: "/conversation",
                params: { channelId: conversation.id },
              }}
              style={{ paddingVertical: 12, color: ui.colors.link }}
            >
              {conversation.name}
              {conversation.active ? "" : ` (${say("inactive")})`}
            </Link>
          ))}
          {nextCursor && (
            <Button
              title={say("Older conversations")}
              disabled={busy}
              onPress={() => {
                void act(async () => {
                  const page = await api<{
                    conversations: Conversation[];
                    nextCursor: string | null;
                  }>(
                    `/api/delivery/conversations?cursor=${encodeURIComponent(nextCursor)}`,
                  );
                  setOlder((items) => [...items, ...page.conversations]);
                  setOlderCursor(page.nextCursor);
                });
              }}
            />
          )}
          {allConversations.length === 0 && (
            <Text>
              {say(
                "No conversations yet. Create one in Turno on your computer.",
              )}
            </Text>
          )}
          <Button
            disabled={busy || !client}
            title={say("Sign out")}
            onPress={() => {
              if (!client) return;
              void act(async () => {
                await unregisterPush();
                const result = await client.signOut();
                if (result.error)
                  throw new Error(
                    result.error.message ?? say("Could not sign out."),
                  );
              });
            }}
          />
        </>
      )}
    </ScrollView>
  );
}
