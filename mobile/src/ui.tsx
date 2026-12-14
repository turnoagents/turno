import { type ReactNode, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  Text as RNText,
  type TextProps,
  type TextStyle,
  View,
  type ViewStyle,
} from "react-native";
import { type Theme, useTheme } from "./theme";

/**
 * THE SCREENS' SHARED STYLES, FROM THE THEME (`MOBILE-APP` #122/#281).
 *
 * These were fixed light colours: a card, a heading, a field. The phone followed the system's
 * light/dark switch only on the connect screens, so every screen after it kept black text over the
 * dark ground and could not be read. `useUi()` builds the same names from `useTheme()`; the
 * `Text` exported here makes the theme's ink the default for every screen that uses it.
 */
export type Ui = {
  theme: Theme;
  colors: {
    link: string;
    error: string;
    muted: string;
    border: string;
    success: string;
    warning: string;
  };
  card: ViewStyle;
  heading: TextStyle;
  subheading: TextStyle;
  muted: TextStyle;
  input: TextStyle;
};

export function useUi(): Ui {
  const theme = useTheme();
  return {
    theme,
    colors: {
      link: theme.accent,
      error: theme.bad,
      muted: theme.muted,
      border: theme.border,
      success: theme.success,
      warning: theme.warning,
    },
    card: {
      gap: 10,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: theme.radius.card,
      padding: 14,
      backgroundColor: theme.surface,
    },
    heading: { fontSize: 22, fontWeight: "600", color: theme.ink },
    subheading: { fontSize: 18, fontWeight: "600", color: theme.ink },
    muted: { color: theme.muted },
    input: {
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: theme.radius.field,
      padding: 10,
      color: theme.ink,
      backgroundColor: theme.surface,
    },
  };
}

/** A primary action in the app's own shape, not Android's platform button. */
export function Button({
  title,
  onPress,
  disabled,
  color,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  /** A destructive action, such as Delete, instead of the accent. */
  color?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor: disabled
          ? theme.disabledFill
          : (color ?? theme.accent),
        borderRadius: theme.radius.button,
        paddingVertical: 14,
        paddingHorizontal: 18,
        alignItems: "center",
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Text
        style={{
          color: disabled ? theme.disabledInk : theme.onAccent,
          fontSize: 16,
          fontWeight: "600",
        }}
      >
        {title}
      </Text>
    </Pressable>
  );
}

/** A Text with the theme's ink unless the screen says otherwise. */
export function Text({ style, ...props }: TextProps) {
  const theme = useTheme();
  return <RNText {...props} style={[{ color: theme.ink }, style]} />;
}

/** A pull-to-refresh page, painted with the theme's ground. */
export function Screen({
  children,
  refreshing,
  onRefresh,
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const theme = useTheme();
  return (
    <ScrollView
      style={{ backgroundColor: theme.ground }}
      contentContainerStyle={{ padding: 20, gap: 16 }}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(refreshing)}
            onRefresh={onRefresh}
            tintColor={theme.accent}
            colors={[theme.accent]}
          />
        ) : undefined
      }
    >
      {children}
    </ScrollView>
  );
}

export function Problem({ message }: { message?: string }) {
  const theme = useTheme();
  if (!message) return null;
  return (
    <Text accessibilityRole="alert" style={{ color: theme.bad }}>
      {message}
    </Text>
  );
}

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const ui = useUi();
  return (
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={ui.subheading}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/**
 * One write at a time, with its failure said out loud. `busy` names the action in flight so a
 * screen can disable every control while it runs.
 */
export function useAction() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function run(name: string, work: () => Promise<unknown>) {
    setBusy(name);
    setError("");
    try {
      await work();
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not complete this action.",
      );
      return false;
    } finally {
      setBusy("");
    }
  }
  return { busy, error, run, setError };
}
