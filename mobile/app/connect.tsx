import { CameraView, useCameraPermissions } from "expo-camera";
import { router, useLocalSearchParams } from "expo-router";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clientFor } from "../src/auth";
import { useConnection } from "../src/connection";
import {
  connectEnabled,
  pairingFromLink,
  parseServerAddress,
} from "../src/address";
import { type Theme, useTheme } from "../src/theme";
import { say } from "../src/words";

/**
 * THE FIRST SCREENS, WHEN NOBODY HAS SAID WHERE TURNO IS (`MOBILE-APP` #122, Iris's v3.1).
 *
 * Two steps, as approved: a welcome that offers the two ways in — read the desktop's QR code, or
 * type the address — and then the address itself, where the button only lights up once there is
 * something valid to connect to. The address is the same information by both routes: the code
 * carries only the address (`turno://connect?url=…`), and signing in still happens here, on the
 * phone, with the person's own account.
 *
 * FOUR STATES, and each one is something that really happens: connecting, an address that did not
 * answer, a pairing code that is no longer good, and done. They are drawn in the same place, under
 * the field, so the person never has to guess which part of the screen is speaking.
 */

/** How long an address gets before the app says it did not answer. */
const PROBE_TIMEOUT_MS = 15_000;

type Phase =
  /** The two ways in. */
  | { step: "welcome" }
  /** Typing the address. */
  | { step: "address" }
  /** Read the code, camera open. */
  | { step: "scan" }
  /** A scanned code waiting for the person's yes. */
  | { step: "confirm"; address: string; code: string | null };

type Status = "idle" | "connecting" | "not-found" | "expired" | "connected";

/**
 * WHETHER THE ADDRESS ANSWERS, BEFORE IT IS KEPT (`MOBILE-APP` #122).
 *
 * Saving first and finding out later means the person lands on a broken home screen and has to
 * guess their way back. A short read of the deployment's own capabilities endpoint is enough to
 * know it is a Turno: it is public, cheap, and the address is not kept until it answers.
 */
async function reachable(
  address: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const response = await fetch(`${address}/api/capabilities`, { signal });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export default function ConnectScreen() {
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const { setAddress } = useConnection();
  /*
   * A LINK INTO THE APP (`MOBILE-APP` #122). `turno://connect?url=…&code=…` is what the desktop's QR
   * carries, so a camera app that opens it lands here with the address and, when the desktop made
   * one, a one-time code. The address is shown for the person to confirm, exactly as a scanned code
   * is: a link is not more trustworthy than a picture of it.
   */
  const params = useLocalSearchParams<{ url?: string; code?: string }>();
  const linked = (() => {
    const given = typeof params.url === "string" ? params.url : "";
    if (!given) return null;
    const parsed = parseServerAddress(given);
    if (!parsed.ok) return null;
    return {
      address: parsed.url,
      code: typeof params.code === "string" && params.code ? params.code : null,
    };
  })();
  const [phase, setPhase] = useState<Phase>(
    linked ? { step: "confirm", ...linked } : { step: "welcome" },
  );
  const [status, setStatus] = useState<Status>("idle");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [permission, askPermission] = useCameraPermissions();
  /** The probe in flight, so leaving the screen or pressing again does not leave one behind. */
  const probe = useRef<AbortController | null>(null);
  useEffect(() => () => probe.current?.abort(), []);

  // The button is off with an empty field, and with something that is not an address; a refused
  // entry says why under the field, so it never looks like a dead control.
  const ready = connectEnabled(typed);

  /**
   * TRADING THE CODE FOR A SESSION (`MOBILE-APP` #122). The phone posts the code to the address it
   * confirmed; the server answers whether it was real, unused and unexpired, and a session follows.
   * A refused code says so, and the address stays chosen: pairing again is one scan, not a whole
   * new setup.
   */
  const signInWithCode = async (code: string, address: string) => {
    /*
     * THE CLIENT FOR THE ADDRESS JUST KEPT, not the one the provider last rendered. `setAddress`
     * updates React state, which has not committed yet at this point, so reading the shared value
     * would hand back the previous address — or none at all, which must not read as success.
     */
    const client = clientFor(address);
    const result = await client.oneTimeToken.verify({ token: code });
    if (result.error) throw new Error("pairing-refused");
  };

  /**
   * Connect: check that the address answers, keep it, and go on. The status under the field walks
   * the three sentences the person can meet here.
   */
  const connect = useCallback(
    async (value: string, options: { advance?: boolean } = {}) => {
      const parsed = parseServerAddress(value);
      if (!parsed.ok) {
        setError(reasonFor(parsed.reason));
        return;
      }
      probe.current?.abort();
      const controller = new AbortController();
      probe.current = controller;
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      setError("");
      setStatus("connecting");
      try {
        const answers = await reachable(parsed.url, controller.signal);
        if (controller.signal.aborted) {
          setStatus("not-found");
          return;
        }
        if (!answers) {
          setStatus("not-found");
          return;
        }
        await setAddress(parsed.url);
        setStatus("connected");
        /*
         * THE STATE IS SHOWN BEFORE THE APP MOVES ON. "Pronto. As suas conversas abrem em seguida."
         * is a promise, so the screen keeps it for a moment and then opens the sign-in: without the
         * beat the sentence is never read, and a screen that vanishes reads as a failure.
         *
         * A LINK WITH A CODE DOES NOT ADVANCE HERE: the code is traded for a session first, and a
         * refused code belongs on this screen as "Código vencido".
         */
        if (options.advance !== false)
          window.setTimeout(() => router.replace("/"), 1_400);
      } catch (failure) {
        setError(reasonFor(failure instanceof Error ? failure.message : ""));
        setStatus("idle");
      } finally {
        clearTimeout(timer);
      }
    },
    [setAddress],
  );

  if (phase.step === "confirm")
    return (
      <Screen styles={styles}>
        <Text style={styles.heading}>{say("Connect to this Turno?")}</Text>
        <Text style={styles.lede}>
          {say("The code names this address. Check it before connecting:")}
        </Text>
        <Text selectable style={styles.address}>
          {phase.address}
        </Text>
        <ConnectionState status={status} styles={styles} theme={theme} />
        {status === "idle" && error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        <Primary
          disabled={status === "connecting"}
          label={status === "connecting" ? say("Connecting…") : say("Connect")}
          onPress={() => {
            const { code } = phase;
            void (async () => {
              await connect(phase.address, { advance: !code });
              if (!code) return;
              try {
                await signInWithCode(code, phase.address);
                setStatus("connected");
                window.setTimeout(() => router.replace("/"), 1_400);
              } catch {
                // A code that the server no longer accepts: said where the person pressed.
                setStatus("expired");
              }
            })();
          }}
          styles={styles}
          theme={theme}
        />
        <Ghost
          label={say("Cancel")}
          onPress={() => {
            setPhase({ step: "address" });
            setStatus("idle");
            setError("");
          }}
          styles={styles}
        />
      </Screen>
    );

  if (phase.step === "scan") return <Scanner />;

  function Scanner() {
    if (!permission?.granted)
      return (
        <Screen styles={styles}>
          <Text style={styles.heading}>{say("Scan QR code")}</Text>
          <Text style={styles.lede}>
            {say("Allow the camera to read the code.")}
          </Text>
          <Primary
            label={say("Allow the camera to read the code.")}
            onPress={() => {
              void askPermission().then((next) => {
                if (!next.granted)
                  setError(say("Allow the camera to read the code."));
              });
            }}
            styles={styles}
            theme={theme}
          />
          <Ghost
            label={say("Back")}
            onPress={() => {
              setPhase({ step: "address" });
              setError("");
            }}
            styles={styles}
          />
        </Screen>
      );
    return (
      <View style={styles.cameraPage}>
        <CameraView
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => {
            const pairing = pairingFromLink(data);
            if (!pairing) {
              setError(say("That code is not a Turno code."));
              return;
            }
            /*
             * A QR NEVER MOVES THE APP ON ITS OWN (`MOBILE-APP` #122). The address is shown and the
             * person confirms it: a code on a poster, a screenshot in a group, or a stranger's
             * phone must not be able to point this app at another server and collect what it sends.
             */
            setPhase({ step: "confirm", ...pairing });
            setError("");
          }}
          style={StyleSheet.absoluteFill}
        />
        <View style={styles.cameraHint}>
          <Text style={styles.cameraHintText}>
            {say("Point the camera at the code on your computer.")}
          </Text>
          {error ? <Text style={styles.cameraError}>{error}</Text> : null}
          <Pressable
            onPress={() => {
              setPhase({ step: "address" });
              setError("");
            }}
          >
            <Text style={styles.cameraCancel}>{say("Back")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (phase.step === "welcome")
    return (
      <Screen styles={styles}>
        <View style={styles.brand}>
          <Image
            accessibilityIgnoresInvertColors
            source={require("../assets/icon.png")}
            style={styles.mark}
          />
          <Text style={styles.wordmark}>turno</Text>
        </View>
        <Text style={styles.title}>{say("Connect your Turno")}</Text>
        <Text style={styles.lede}>
          {say(
            "Your computer runs the agents. This phone is where you follow them.",
          )}
        </Text>
        <Primary
          icon={<ScanGlyph color={theme.onAccent} />}
          label={say("Scan QR code")}
          onPress={() => {
            setError("");
            setPhase({ step: "scan" });
          }}
          styles={styles}
          theme={theme}
        />
        <Ghost
          label={say("Type the address")}
          onPress={() => setPhase({ step: "address" })}
          styles={styles}
        />
        <Text style={styles.helper}>
          <Text style={styles.helperLead}>{say("Where do I find it?")} </Text>
          {say("On the computer: Settings › This computer › Your phone.")}
        </Text>
        <View style={styles.spacer} />
      </Screen>
    );

  return (
    <Screen styles={styles}>
      <View style={styles.brand}>
        <Image
          accessibilityIgnoresInvertColors
          source={require("../assets/icon.png")}
          style={styles.mark}
        />
        <Text style={styles.wordmark}>turno</Text>
      </View>
      <Text style={styles.title}>{say("Connect your Turno")}</Text>
      <Text style={styles.lede}>
        {say("Type the address your computer shows.")}
      </Text>
      <TextInputSafe
        aria-label={say("Computer address")}
        autoCapitalize="none"
        autoCorrect={false}
        editable={status !== "connecting"}
        keyboardType="url"
        onChangeText={(value: string) => {
          setTyped(value);
          if (status !== "idle") setStatus("idle");
          setError("");
        }}
        onSubmitEditing={() => {
          if (ready) void connect(typed);
        }}
        placeholder={say("Computer address")}
        placeholderTextColor={theme.muted}
        style={styles.field}
        value={typed}
      />
      <Text style={styles.caption}>{say("With or without https://")}</Text>
      <ConnectionState status={status} styles={styles} theme={theme} />
      {status === "idle" ? <Text style={styles.error}>{error}</Text> : null}
      <Primary
        disabled={!ready || status === "connecting"}
        label={status === "connecting" ? say("Connecting…") : say("Connect")}
        onPress={() => void connect(typed)}
        styles={styles}
        theme={theme}
      />
      {status === "idle" && !typed.trim() ? (
        <Text style={styles.captionCentered}>
          {say("Type the address to connect.")}
        </Text>
      ) : null}
      <Ghost
        label={say("Scan QR code")}
        onPress={() => {
          setError("");
          setPhase({ step: "scan" });
        }}
        styles={styles}
      />
      <View style={styles.spacer} />
    </Screen>
  );
}

/** The four states, said in one place, under whatever the person was doing. */
function ConnectionState({
  status,
  styles,
  theme,
}: {
  status: Status;
  styles: Styles;
  theme: Theme;
}) {
  if (status === "idle") return null;
  if (status === "connecting")
    return (
      <View style={styles.state}>
        <View style={styles.chipWait}>
          <ActivityIndicator color={theme.waitingInk} size="small" />
          <Text style={styles.chipWaitText}>{say("Connecting…")}</Text>
        </View>
        <Text style={styles.caption}>
          {say(
            "Connecting to your computer. If it takes more than 15 seconds, we show the reason.",
          )}
        </Text>
      </View>
    );
  if (status === "not-found")
    return (
      <View style={styles.state}>
        <View style={styles.chipBad}>
          <Text style={styles.chipBadText}>{say("Address not found")}</Text>
        </View>
        <Text style={styles.caption}>
          {say(
            "That address did not answer. Check that the computer is on and Tailscale is open.",
          )}
        </Text>
      </View>
    );
  if (status === "expired")
    return (
      <View style={styles.state}>
        <View style={styles.chipBad}>
          <Text style={styles.chipBadText}>{say("Code expired")}</Text>
        </View>
        <Text style={styles.caption}>
          {say(
            "That code is no longer valid. Ask for a new one on the computer and scan again.",
          )}
        </Text>
      </View>
    );
  return (
    <View style={styles.state}>
      <View style={styles.chipOk}>
        <Text style={styles.chipOkText}>{say("Connected")}</Text>
      </View>
      <Text style={styles.caption}>
        {say("Done. Your conversations open next.")}
      </Text>
    </View>
  );
}

/** The screen's own frame: the ground, the safe area, and the room a thumb needs. */
function Screen({
  children,
  styles,
}: {
  children: React.ReactNode;
  styles: Styles;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.page,
        {
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      {children}
    </View>
  );
}

function Primary({
  disabled,
  icon,
  label,
  onPress,
  styles,
  theme,
}: {
  disabled?: boolean;
  icon?: React.ReactNode;
  label: string;
  onPress: () => void;
  styles: Styles;
  theme: Theme;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.primary,
        disabled ? styles.primaryOff : { backgroundColor: theme.accent },
      ]}
    >
      {icon}
      <Text style={[styles.primaryText, disabled && styles.primaryTextOff]}>
        {label}
      </Text>
    </Pressable>
  );
}

function Ghost({
  label,
  onPress,
  styles,
}: {
  label: string;
  onPress: () => void;
  styles: Styles;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={styles.ghost}
    >
      <Text style={styles.ghostText}>{label}</Text>
    </Pressable>
  );
}

/** The scanner's own glyph, drawn from the same rounded-corner frame the proposal uses. */
function ScanGlyph({ color }: { color: string }) {
  return (
    <View style={stylesGlyph.frame}>
      <View
        style={[stylesGlyph.corner, stylesGlyph.tl, { borderColor: color }]}
      />
      <View
        style={[stylesGlyph.corner, stylesGlyph.tr, { borderColor: color }]}
      />
      <View
        style={[stylesGlyph.corner, stylesGlyph.bl, { borderColor: color }]}
      />
      <View
        style={[stylesGlyph.corner, stylesGlyph.br, { borderColor: color }]}
      />
      <View style={[stylesGlyph.dot, { borderColor: color }]} />
    </View>
  );
}

const stylesGlyph = StyleSheet.create({
  frame: { width: 20, height: 20 },
  corner: { position: "absolute", width: 6, height: 6 },
  tl: { top: 0, left: 0, borderTopWidth: 1.8, borderLeftWidth: 1.8 },
  tr: { top: 0, right: 0, borderTopWidth: 1.8, borderRightWidth: 1.8 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 1.8, borderLeftWidth: 1.8 },
  br: { bottom: 0, right: 0, borderBottomWidth: 1.8, borderRightWidth: 1.8 },
  dot: {
    position: "absolute",
    top: 6,
    left: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.8,
  },
});

/** The server's own refusal, said in the person's language. */
export function reason(failure: unknown): string {
  const code = failure instanceof Error ? failure.message : "";
  if (code === "insecure") return say("The address must start with https://");
  if (code === "empty") return say("Type the address.");
  if (code === "invalid") return say("That is not a valid address.");
  return code || say("Could not complete this action.");
}

function reasonFor(reasonCode: string): string {
  return reason(new Error(reasonCode));
}

/** A text field that reads like the rest of the app rather than the browser's default. */
function TextInputSafe(props: ComponentProps<typeof TextInput>) {
  return <TextInput {...props} />;
}

/**
 * The screen's styles, from the theme. A function because the colours change with the phone's
 * setting while the screen is open; the shapes are the theme's too, so a field and a button cannot
 * drift from the approved proposal.
 */
function makeStyles(theme: Theme) {
  return StyleSheet.create({
    page: {
      flex: 1,
      paddingHorizontal: 24,
      gap: 12,
      backgroundColor: theme.ground,
    },
    spacer: { flex: 1 },
    brand: { alignItems: "center", gap: 10, marginTop: 8 },
    mark: { width: 72, height: 72, borderRadius: 18 },
    wordmark: {
      fontSize: 15,
      fontWeight: "600",
      letterSpacing: 0.3,
      color: theme.muted,
    },
    title: {
      fontSize: 30,
      lineHeight: 34,
      letterSpacing: -0.6,
      textAlign: "center",
      marginTop: 10,
      color: theme.ink,
    },
    lede: {
      textAlign: "center",
      fontSize: 15,
      lineHeight: 21,
      color: theme.muted,
      marginBottom: 14,
    },
    heading: { fontSize: 24, fontWeight: "600", color: theme.ink },
    muted: { color: theme.muted },
    label: { marginTop: 8, fontSize: 13, color: theme.muted },
    field: {
      height: 52,
      borderRadius: theme.radius.field,
      borderWidth: 2,
      borderColor: theme.accent,
      backgroundColor: theme.surface,
      paddingHorizontal: 14,
      fontSize: 16,
      color: theme.ink,
    },
    address: {
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: theme.radius.field,
      padding: 12,
      fontSize: 15,
      color: theme.ink,
    },
    caption: {
      fontSize: 13,
      lineHeight: 18,
      color: theme.muted,
      marginTop: -4,
    },
    captionCentered: {
      fontSize: 13,
      lineHeight: 18,
      color: theme.muted,
      textAlign: "center",
    },
    error: {
      fontSize: 13,
      lineHeight: 18,
      color: theme.bad,
    },
    helper: {
      marginTop: 18,
      textAlign: "center",
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
    },
    helperLead: { fontWeight: "600", color: theme.ink },
    primary: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 10,
      height: 52,
      borderRadius: theme.radius.button,
      marginTop: 8,
    },
    primaryOff: {
      backgroundColor: theme.disabledFill,
      borderWidth: 1,
      borderColor: theme.border,
    },
    primaryText: {
      fontSize: 16,
      fontWeight: "500",
      color: theme.onAccent,
    },
    primaryTextOff: { color: theme.disabledInk },
    ghost: {
      height: 52,
      borderRadius: theme.radius.button,
      borderWidth: 1,
      borderColor: theme.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    ghostText: { fontSize: 16, fontWeight: "500", color: theme.accent },
    state: { gap: 8, marginTop: 2 },
    chipWait: {
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: theme.waitingFill,
    },
    chipWaitText: {
      fontSize: 13,
      fontWeight: "600",
      color: theme.waitingInk,
    },
    chipBad: {
      alignSelf: "flex-start",
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: theme.badFill,
    },
    chipBadText: { fontSize: 13, fontWeight: "600", color: theme.bad },
    chipOk: {
      alignSelf: "flex-start",
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: theme.okFill,
    },
    chipOkText: { fontSize: 13, fontWeight: "600", color: theme.ok },
    cameraPage: { flex: 1, backgroundColor: theme.camera },
    cameraHint: {
      position: "absolute",
      left: 16,
      right: 16,
      bottom: 32,
      gap: 8,
      backgroundColor: theme.cameraScrim,
      borderRadius: 12,
      padding: 16,
    },
    cameraHintText: { color: theme.cameraInk, textAlign: "center" },
    cameraError: { color: theme.cameraError, textAlign: "center" },
    cameraCancel: {
      color: theme.cameraInk,
      textAlign: "center",
      paddingVertical: 6,
    },
  });
}

type Styles = ReturnType<typeof makeStyles>;
