import type { ExpoConfig } from "expo/config";

/**
 * THE APP'S OWN IDENTITY (`MOBILE-APP` #122). It was OpenBot: the name, the slug, the `openbotmobile`
 * scheme and `ai.openbot.mobile` on both platforms. The person installs Turno, so every one of those
 * is Turno's now — and the scheme matters beyond the label, because the server only trusts the
 * redirect a native app signs in with (`NATIVE_APP_ORIGIN` in the server's auth).
 *
 * The icons are the "Espiando" mascot the desktop ships (`desktop/src-tauri/icons/icon.png`, full bleed here: the
 * system masks it; the adaptive icon is the same art over the light ground). `expo-camera` is here because the first screen reads the desktop's QR code.
 */
const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
const config: ExpoConfig = {
  name: "Turno",
  slug: "turno",
  version: "0.1.0",
  scheme: "turno",
  ios: { bundleIdentifier: "app.turno.mobile", supportsTablet: true },
  android: {
    package: "app.turno.mobile",
    // Installed straight from the APK, so the icon and the adaptive icon are the contract.
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundColor: "#eef1ff",
    },
  },
  icon: "./assets/icon.png",
  plugins: [
    "expo-router",
    "expo-secure-store",
    [
      "expo-camera",
      {
        cameraPermission:
          "O Turno usa a câmera para ler o QR code que o seu computador mostra e ligar o celular a ele.",
      },
    ],
    ["expo-notifications", { defaultChannel: "turno" }],
  ],
  extra: { ...(projectId ? { eas: { projectId } } : {}) },
};
export default config;
