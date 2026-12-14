import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { parseServerAddress } from "./address";

/**
 * WHERE THE TURNO DEPLOYMENT LIVES, chosen by the person on the first launch (`MOBILE-APP` #122).
 *
 * The address used to be fixed into the build (`EXPO_PUBLIC_SERVER_URL`), which meant one binary per
 * deployment: the person could not move to another Turno without another install, and a build made
 * for one address showed nothing at another. Now it is typed or read from the desktop's QR code and
 * kept on the device, so one signed APK serves any Turno the person can reach. The rules for what an
 * address may be live in `address.ts`, apart from the device, so they can be tested.
 *
 * On the web the address is not a secret and the browser has no keychain: `localStorage` holds it.
 * That is the same origin rule the app already follows for its theme, and it is what lets the screens
 * be walked in a browser during development (`expo start --web`).
 */

const STORAGE_KEY = "turno-server-url";
/** The build may still name one, and a build can be handed to a person with it already set. */
const baked = process.env.EXPO_PUBLIC_SERVER_URL;

const web = Platform.OS === "web";

async function read(key: string): Promise<string | null> {
  if (web) return globalThis.localStorage?.getItem(key) ?? null;
  return SecureStore.getItemAsync(key);
}

async function write(key: string, value: string): Promise<void> {
  if (web) {
    globalThis.localStorage?.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function remove(key: string): Promise<void> {
  if (web) {
    globalThis.localStorage?.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

/** The address already chosen on this device, or the one the build named, if any. */
export async function savedServerAddress(): Promise<string | null> {
  const saved = await read(STORAGE_KEY);
  if (saved) {
    const parsed = parseServerAddress(saved);
    if (parsed.ok) return parsed.url;
  }
  if (!baked) return null;
  const parsed = parseServerAddress(baked);
  return parsed.ok ? parsed.url : null;
}

/** Keeps the address for the next launch. Returns the stored origin. */
export async function saveServerAddress(input: string): Promise<string> {
  const parsed = parseServerAddress(input);
  if (!parsed.ok) throw new Error(parsed.reason);
  await write(STORAGE_KEY, parsed.url);
  return parsed.url;
}

/** Goes back to the address screen, forgetting the one on this device. */
export async function forgetServerAddress(): Promise<void> {
  await remove(STORAGE_KEY);
}
