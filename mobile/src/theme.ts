import { useColorScheme } from "react-native";

/**
 * THE APP'S COLOURS AND SHAPES, IN ONE PLACE (`MOBILE-APP` #122, Iris's v3.1).
 *
 * The screens were written with hex values beside the styles they happened to belong to, which is
 * how an accent becomes four slightly different purples. Every colour and radius the phone draws
 * with now comes from here, in two sets: `light` and `dark`. The palette is the approved proposal's,
 * not invented — the proposal's own tokens were copied across, and the names say what each is for
 * rather than what colour it happens to be.
 *
 * THE PHONE FOLLOWS THE SYSTEM, not a switch of its own. iOS and Android both let a person choose a
 * theme for the whole device, and an app that disagrees with the rest of the phone is the odd one
 * out. `useColorScheme()` is that answer, and it changes while the app is open.
 *
 * ANDROID FIRST. The approved direction draws Android as solid surfaces (no translucent glass) with
 * its own radii; that is what ships, because it needs no Apple account. The iPhone's glass layer is
 * a later pass over the same tokens — the radii and fills are already separate below, so adding it
 * changes nothing in the screens.
 */

export type Theme = {
  /** The page behind everything. */
  ground: string;
  /** A raised surface: a field, a card. Solid on Android by design. */
  surface: string;
  /** Text. */
  ink: string;
  /** Secondary text: captions, hints, the sentence under a title. */
  muted: string;
  /** The brand accent, and what to write on top of it. */
  accent: string;
  onAccent: string;
  /** A control that cannot be pressed yet: legible, and clearly not the accent. */
  disabledFill: string;
  disabledInk: string;
  /** The three states a connection can be in. */
  ok: string;
  okFill: string;
  bad: string;
  badFill: string;
  waitingInk: string;
  waitingFill: string;
  /** Outcome colours beyond the connection states, for messages and approvals. */
  success: string;
  warning: string;
  /** Conversation bubbles: the person's and the Bot's. */
  bubbleUser: string;
  bubbleBot: string;
  /** The terminal is dark in both themes, like every terminal. */
  terminal: string;
  terminalInk: string;
  /** The camera preview is black in both themes; its text sits on that black. */
  camera: string;
  cameraInk: string;
  cameraError: string;
  /** The translucent black under the camera hint. */
  cameraScrim: string;
  /** A hairline, and the accent line a field draws when it is the thing to fill in. */
  border: string;
  /** Radii, so a button and a field agree with the proposal. */
  radius: {
    /** A primary control: a pill on iPhone, a 26 px rounded rect on Android. */
    button: number;
    /** A text field. */
    field: number;
    /** A card that holds a group. */
    card: number;
  };
  /** True where the direction uses the glass layer. Android ships solid, so false today. */
  glass: boolean;
};

const shared = {
  ok: "#0b6b41",
  okFill: "#dff3e9",
  bad: "#b3261e",
  badFill: "#fbe4e1",
};

export const light: Theme = {
  ground: "#f7f7fa",
  surface: "#ffffff",
  ink: "#1c1b22",
  muted: "#62626e",
  accent: "#5b57d1",
  onAccent: "#ffffff",
  disabledFill: "#e3e2f4",
  disabledInk: "#4a4878",
  ...shared,
  waitingInk: "#3d3d49",
  waitingFill: "#e8e8ef",
  success: "#067647",
  warning: "#b54708",
  bubbleUser: "#eef2ff",
  bubbleBot: "#f3f4f6",
  terminal: "#111827",
  terminalInk: "#e5e7eb",
  camera: "#000000",
  cameraInk: "#ffffff",
  cameraError: "#fda29b",
  cameraScrim: "rgba(0,0,0,0.72)",
  border: "rgba(0,0,0,0.12)",
  radius: { button: 26, field: 12, card: 18 },
  glass: false,
};

export const dark: Theme = {
  ground: "#16151b",
  surface: "#211f2a",
  ink: "#f4f3f8",
  muted: "#b0afbd",
  accent: "#a8a4ff",
  onAccent: "#14131a",
  disabledFill: "#302f4a",
  disabledInk: "#cfcdf5",
  ok: "#6fd8a8",
  okFill: "#173a2c",
  bad: "#ff9d90",
  badFill: "#432421",
  waitingInk: "#e2e1ec",
  waitingFill: "#34333f",
  success: "#75e0a7",
  warning: "#fec84b",
  bubbleUser: "#2b2842",
  bubbleBot: "#242330",
  terminal: "#0b0a10",
  terminalInk: "#e5e7eb",
  camera: "#000000",
  cameraInk: "#ffffff",
  cameraError: "#fda29b",
  cameraScrim: "rgba(0,0,0,0.72)",
  border: "rgba(255,255,255,0.14)",
  radius: { button: 26, field: 12, card: 18 },
  glass: false,
};

/** The theme for the phone's current setting, and it follows a change while the app is open. */
export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}
