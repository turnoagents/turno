import { expoClient } from "@better-auth/expo/client";
import { ssoClient } from "@better-auth/sso/client";
import { oneTimeTokenClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * THE SIGN-IN CLIENT FOR ONE TURN ADDRESS (`MOBILE-APP` #122). It used to be built once at import
 * from `EXPO_PUBLIC_SERVER_URL`, which tied a build to a deployment and made the app throw before the
 * screen could ask where the server is. Now the address is chosen by the person (`src/server.ts`) and
 * the client is made for it; the scheme the deployment trusts is `turno://`.
 */
/**
 * ONE CLIENT PER ADDRESS, kept. `useSession` is a React hook and must be called from the same client
 * on every render, so the client is looked up rather than made again each time: a fresh object would
 * be a fresh hook, and React would see the hook order change.
 */
type AuthClient = ReturnType<typeof makeClient>;

const clients = new Map<string, AuthClient>();

export function clientFor(address: string): AuthClient {
  const kept = clients.get(address);
  if (kept) return kept;
  const made = makeClient(address);
  clients.set(address, made);
  return made;
}

/**
 * THE STORAGE THE SESSION IS KEPT IN. On a phone it is the keychain, through `expo-secure-store`; in a
 * browser there is no keychain, and the Expo store answers "not a function" there — which is what a
 * developer running `expo start --web` meets first. `localStorage` is the browser's own place for a
 * cookie-sized value, and the session cookie is already readable by the page's origin either way.
 */
const sessionStorage = Platform.OS === "web" ? browserStorage() : SecureStore;

/** The calls the keychain answers, over the browser's own store, sync and async as the plugin asks. */
function browserStorage() {
  return {
    getItem: (key: string) => globalThis.localStorage?.getItem(key) ?? null,
    getItemAsync: async (key: string) =>
      globalThis.localStorage?.getItem(key) ?? null,
    setItem: (key: string, value: string) => {
      globalThis.localStorage?.setItem(key, value);
    },
    setItemAsync: async (key: string, value: string) => {
      globalThis.localStorage?.setItem(key, value);
    },
    deleteItemAsync: async (key: string) => {
      globalThis.localStorage?.removeItem(key);
    },
  };
}

function makeClient(address: string) {
  const endpoint = new URL(address);
  if (
    endpoint.protocol !== "https:" &&
    !(__DEV__ && endpoint.protocol === "http:")
  )
    throw new Error("A ligação ao Turno exige HTTPS.");
  const made = createAuthClient({
    baseURL: endpoint.origin,
    plugins: [
      expoClient({
        scheme: "turno",
        storagePrefix: `turno-${endpoint.host.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        storage: sessionStorage,
      }),
      ssoClient(),
      /*
       * THE PHONE'S HALF OF PAIRING (`MOBILE-APP` #122): it turns the code from the desktop's QR into
       * a session, and the plugin keeps the cookie it receives in the same storage as a normal
       * sign-in, so every screen after this one is an ordinary signed-in screen.
       */
      oneTimeTokenClient(),
    ],
  });
  // The build on the web loses the core's session hook; say so once where a developer looks.
  if (__DEV__ && typeof made.useSession !== "function")
    console.warn(
      "[turno] the auth client has no useSession; the address screen cannot work",
      Object.keys(made),
    );
  return made;
}

export type { AuthClient };

/**
 * Email and password, the way the web signs in (`passwordAuth` in `/api/capabilities`).
 *
 * The phone used to offer only SSO and the desktop's QR, so a deployment with password accounts
 * (the test account included) had a signed-out screen with no way in (#281).
 */
export async function signInWithPassword(
  client: AuthClient,
  email: string,
  password: string,
) {
  const result = await client.signIn.email({ email, password });
  if (result.error)
    throw new Error(result.error.message ?? "Could not sign in.");
}

export async function signIn(
  client: AuthClient,
  provider: "google" | "microsoft" | "okta",
) {
  const result = await client.signIn.social({
    provider: provider as "google",
    callbackURL: "turno://",
  });
  if (result.error)
    throw new Error(result.error.message ?? "Não foi possível entrar.");
}

export async function signInEnterprise(client: AuthClient, email: string) {
  const result = await client.signIn.sso({
    email,
    callbackURL: "turno://",
  });
  if (result.error)
    throw new Error(
      result.error.message ?? "Não foi possível entrar na sua organização.",
    );
}
