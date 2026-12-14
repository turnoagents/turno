import { invoke } from "@tauri-apps/api/core";
import { connectionPreviewInvoke } from "./connection-preview";

/** The commands the connection screens and the launch gate ask the native side. */
export function connectionInvoke<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return connectionPreviewInvoke<T>(command, args) ?? invoke<T>(command, args);
}

/** Where Turno runs, as the native shell keeps it in `connection.json`. */
export type TurnoConnection = {
  mode: "local" | "connected";
  address: string | null;
  /** The organization this account belongs to, when the shell knows one. */
  organizationId: string | null;
  /**
   * Whether this window can open the account without asking again. The setup command answers it;
   * the Settings plugin command (`plugin:openbot-desktop|connection`) leaves it out.
   */
  signedIn?: boolean;
};

/** Said once when the window is put back: why, or `choose` for the choice from Settings. */
export type ConnectionNotice = { kind: string; message: string | null };
