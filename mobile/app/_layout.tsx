import * as Notifications from "expo-notifications";
import { router, Stack, usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform, StatusBar, useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useTheme } from "../src/theme";
import { ConnectionProvider, useConnection } from "../src/connection";
import { notificationDestination } from "../src/links";
import { say } from "../src/words";

/**
 * HOW A NOTIFICATION SHOWS WHILE THE APP IS OPEN. Native only: on the web `expo-notifications` has no
 * handler to set, and calling it throws before the first screen draws (`MOBILE-APP` #122). Web Push is
 * the second stage the CEO asked to leave for later.
 */
if (Platform.OS !== "web")
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

/**
 * THE APP, ONCE IT KNOWS WHERE TURNO IS (`MOBILE-APP` #122).
 *
 * The sign-in client is made for the address the person chose, so a session hook exists only after
 * that. With no address yet, every screen leads to the connect screen: a stack with one route is what
 * keeps a notification's deep link from landing on a screen that would ask for a client it does not
 * have.
 */
function Shell({ address }: { address: string | null }) {
  const pathname = usePathname();
  const { client, user: session } = useConnection();
  const pending = useRef<unknown>(null);
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (!address && pathname !== "/connect") router.replace("/connect");
  }, [address, pathname]);

  useEffect(() => {
    if (!client || Platform.OS === "web") return;
    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (handled.current === id) return;
      pending.current = response.notification.request.content.data;
      if (session) {
        const destination = notificationDestination(pending.current);
        if (destination) router.push(destination);
        handled.current = id;
        pending.current = null;
      }
    };
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
    const subscription =
      Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
  }, [client, session]);

  const theme = useTheme();
  const scheme = useColorScheme();
  return (
    <>
      <StatusBar
        barStyle={scheme === "dark" ? "light-content" : "dark-content"}
        backgroundColor={theme.ground}
      />
      <Stack
        screenOptions={{
          headerBackTitle: say("Back"),
          headerStyle: { backgroundColor: theme.ground },
          headerTintColor: theme.ink,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: theme.ground },
        }}
      >
        {/*
         * THE CONNECT FLOW DRAWS ITS OWN HEADING (`MOBILE-APP` #122, Iris's v3.1). Its first two
         * screens carry the brand, the title and the two ways in; a stack bar above them would say
         * the same thing twice and push the design down.
         */}
        <Stack.Screen name="connect" options={{ headerShown: false }} />
        <Stack.Screen name="index" options={{ title: say("Turno") }} />
        <Stack.Screen
          name="conversation"
          options={{ title: say("Conversation") }}
        />
        <Stack.Screen
          name="approvals"
          options={{ title: say("Questions and approvals") }}
        />
        <Stack.Screen name="needs-you" options={{ title: say("Needs you") }} />
        <Stack.Screen name="bots" options={{ title: say("Bots") }} />
        <Stack.Screen name="bot" options={{ title: say("Bot") }} />
        <Stack.Screen name="computer" options={{ title: say("Computer") }} />
        <Stack.Screen name="routine" options={{ title: say("Routine") }} />
        <Stack.Screen name="memory" options={{ title: say("Memory") }} />
        <Stack.Screen name="rules" options={{ title: say("Custom rules") }} />
        <Stack.Screen name="plugins" options={{ title: say("Plugins") }} />
      </Stack>
    </>
  );
}

function Root() {
  const { address, loading } = useConnection();
  // Nothing to show until the stored address is read: drawing the stack first would flash the
  // connect screen at somebody who already had an address.
  if (loading) return null;
  return <Shell address={address} />;
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <ConnectionProvider>
        <Root />
      </ConnectionProvider>
    </SafeAreaProvider>
  );
}
