/** The public address the phone opens; the QR carries exactly this, never a token. */
export const PHONE_CONNECT_URL = "https://app.turnoagents.com";

/**
 * What the phone pop-up is allowed to say.
 *
 * `waiting` is the honest default while the #302 channel is not wired: the QR and the steps are
 * useful, but nothing claims a phone is connected. `request` and `connected` are fed by whatever
 * #302 exposes later; the UI never invents either from a timer.
 */
export type PhoneConnectState = {
  status: "waiting" | "request" | "connected";
  /** The phone asking to come in, for the request banner: an iPhone, an Android. */
  deviceName?: string;
  /** `iOS 19`, `Android 16`; the request banner picks the same system mark as the list. */
  system?: string;
  /**
   * A phone that was already approved and came back with another key. The banner says so instead
   * of treating it as a first request, and offers Revoke beside Refuse/Allow.
   */
  keyChanged?: boolean;
  onApprove?: () => void;
  onRefuse?: () => void;
  /** Ends the device's access altogether; only shown for a changed key. */
  onRevoke?: () => void;
};
