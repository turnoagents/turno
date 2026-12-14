import { useEffect, useId, useRef, useState } from "react";
import { connectionInvoke } from "./connection";
import { ExternalLink } from "./ExternalLink";
import {
  EntFieldError,
  EntNotice,
  ProviderGlyph,
  spinner,
} from "./entrada/Entrada";
import { asProblem, type Problem } from "./Problem";

/** Where a new account is made: the browser, where the workspace lives. */
export const CREATE_ACCOUNT_URL =
  "https://app.turnoagents.com/sign?mode=signup";

/**
 * How the person chose to sign in: a provider's own button (the sign-in page starts that provider
 * at once) or the e-mail one (the page's normal sign-in).
 */
export type SignInVia = "google" | "microsoft" | "email";

/** The cloud workspace this build opens when the address field is left as it came. */
export const DEFAULT_TURNO_ADDRESS = "https://app.turnoagents.com";

/**
 * What the screen offers after something went wrong. `field`: the address is what to fix, so the
 * sentence sits under it and the field takes the focus. `sign-in` and `retry`: the screen's one
 * button says Sign in again or Try again. `browser`: this app can't open that Turno, and a link
 * opens it in the browser.
 */
type Offer = "field" | "retry" | "sign-in" | "browser";

function offerFor(kind: string | null | undefined): Offer {
  switch (kind) {
    case "address-invalid":
    case "not-turno":
    case "single-person":
      return "field";
    case "too-old":
      return "browser";
    case "sign-in-cancelled":
    case "sign-in-failed":
    case "access-refused":
    case "session-ended":
      return "sign-in";
    default:
      return "retry";
  }
}

/** The typed address as a link the browser can open. No scheme is https. */
function browserAddress(address: string) {
  const typed = address.trim();
  return /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
}

type Phase = "idle" | "checking" | "waiting" | "opening";

/** What went wrong and what the screen offers for it. */
type Trouble = { problem: Problem; offer: Offer | null };

export type Connecting = ReturnType<typeof useConnectToOpenBot>;

/**
 * Signing this app in to a Turno that runs elsewhere: the address, the sign-in in the person's
 * browser, and what went wrong. The shell does the work; this hook owns the screen's states.
 */
export function useConnectToOpenBot({
  address: remembered = "",
  problem: found = null,
  reopen,
}: {
  /** The address connected to before, when there is one. */
  address?: string;
  /** What the launch found: a sign-in that ended, or a Turno it could not open. */
  problem?: Problem | null;
  /** Opens Turno with the sign-in this computer already has. */
  reopen?: () => Promise<void>;
}) {
  const [address, setAddress] = useState(remembered || DEFAULT_TURNO_ADDRESS);
  const [phase, setPhase] = useState<Phase>("idle");
  // Which button was pressed, so that one says what it is doing and the others only wait.
  const [via, setVia] = useState<SignInVia>("email");
  const [trouble, setTrouble] = useState<Trouble | null>(
    found ? { problem: found, offer: offerFor(found.kind) } : null,
  );
  const [reopens, setReopens] = useState(Boolean(reopen));
  // Each go at connecting: one that was cancelled or left behind says nothing when it ends.
  const attempt = useRef(0);
  const waiting = useRef(false);
  const alive = useRef(true);
  const field = useRef<HTMLInputElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  // Where the focus goes once the form is back: it was on a control that was disabled meanwhile.
  const [focus, setFocus] = useState<{ on: "field" | "action" } | null>(null);
  useEffect(() => {
    if (!focus) return;
    (focus.on === "field" ? field : action).current?.focus();
  }, [focus]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (waiting.current) {
        waiting.current = false;
        connectionInvoke("cancel_connect").catch(() => {});
      }
    };
  }, []);

  async function submit(chosen: SignInVia = "email") {
    const typed = address.trim();
    if (!typed || phase !== "idle") return;
    setVia(chosen);
    attempt.current += 1;
    const mine = attempt.current;
    const current = () => alive.current && attempt.current === mine;
    setTrouble(null);
    try {
      if (reopens && reopen) {
        setPhase("opening");
        await reopen();
        return;
      }
      setPhase("checking");
      const checked = await connectionInvoke<{ address: string }>(
        "check_openbot_address",
        { address: typed },
      );
      if (!current()) return;
      setAddress(checked.address);
      setPhase("waiting");
      waiting.current = true;
      // The provider rides along as a hint for the sign-in page (`/sign?provider=google`), which
      // starts that provider's sign-in itself; no hint is the page's normal sign-in.
      await connectionInvoke("connect_to_openbot", {
        address: checked.address,
        ...(chosen === "email" ? {} : { provider: chosen }),
      });
      if (!current()) return;
      waiting.current = false;
      // Signed in: the shell is showing that Turno in this window.
      setPhase("opening");
    } catch (error) {
      if (!current()) return;
      waiting.current = false;
      const problem = asProblem(error);
      const offer = offerFor(problem.kind);
      setTrouble({ problem, offer });
      if (offer !== "retry") setReopens(false);
      setPhase("idle");
      if (offer !== "browser")
        setFocus({ on: offer === "field" ? "field" : "action" });
    }
  }

  /** Stops the sign-in the browser is waited on for. The person chose it, so nothing is said. */
  async function cancel() {
    attempt.current += 1;
    waiting.current = false;
    setPhase("idle");
    setFocus({ on: "field" });
    await connectionInvoke("cancel_connect").catch(() => {});
  }

  return {
    address,
    phase,
    via,
    trouble,
    busy: phase !== "idle",
    field,
    action,
    /** A sentence about one address is not about the next one typed. */
    change(next: string) {
      setAddress(next);
      setTrouble(null);
      setReopens(false);
    },
    submit,
    cancel,
  };
}

const iconMail = (
  <svg
    aria-hidden="true"
    fill="none"
    height="18"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.75"
    viewBox="0 0 24 24"
    width="18"
  >
    <rect height="14" rx="2.5" width="18" x="3" y="5" />
    <path d="m3.5 7.5 8.5 6 8.5-6" />
  </svg>
);

/**
 * The account half of the door: the address when the person asked for a server of their own, what
 * went wrong, and the ways in (Google, Microsoft, e-mail, or making an account in the browser).
 * Every way in is the same `connect_to_openbot`; the provider only tells the browser's sign-in page
 * which button was pressed. While the browser is waited on, Cancel is the only control.
 */
export function ConnectToOpenBot({
  connecting,
  showAddress = false,
}: {
  connecting: Connecting;
  /** The address field, shown when the person asked for a server of their own. */
  showAddress?: boolean;
}) {
  const id = useId();
  const { address, phase, via, trouble, busy } = connecting;
  const underField = trouble?.offer === "field";
  const ready = Boolean(address.trim());
  const pressed = (which: SignInVia) => busy && via === which;
  return (
    <form
      className="connect-to-openbot"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void connecting.submit("email");
      }}
    >
      {trouble && !underField && <EntNotice>{trouble.problem.said}</EntNotice>}
      {showAddress && (
        <div className="ent-campo" style={{ marginTop: 20 }}>
          <div className="ent-linha">
            <label htmlFor={`${id}-address`}>Turno address</label>
          </div>
          <div
            className={`ent-caixa${underField ? " erro" : ""}${busy ? " off" : ""}`}
          >
            <input
              aria-describedby={underField ? `${id}-problem` : `${id}-hint`}
              aria-invalid={underField || undefined}
              autoCapitalize="none"
              autoComplete="url"
              autoCorrect="off"
              id={`${id}-address`}
              inputMode="url"
              onChange={(event) => connecting.change(event.target.value)}
              placeholder="https://app.turnoagents.com"
              ref={connecting.field}
              // Held, not greyed out: the address being signed in to stays readable while it waits.
              readOnly={busy}
              spellCheck={false}
              // Not `url`: an address with no scheme is fine, and the shell says what is wrong with one.
              type="text"
              value={address}
            />
          </div>
          {trouble && underField ? (
            <EntFieldError id={`${id}-problem`}>
              {trouble.problem.said}
            </EntFieldError>
          ) : (
            <div className="ent-dica" id={`${id}-hint`}>
              Use another one only if your company runs its own Turno.
            </div>
          )}
        </div>
      )}
      {phase === "opening" ? (
        <div className="ent-bloco">
          <div className="ent-estado" role="status">
            <span className="ent-ico">{spinner}</span>
            <div>
              <p>Opening Turno…</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="ent-bloco">
          <button
            className={`ent-btn google${pressed("google") ? " carregando" : ""}`}
            disabled={busy || !ready}
            onClick={() => void connecting.submit("google")}
            type="button"
          >
            {pressed("google") ? spinner : <ProviderGlyph id="google-color" />}
            <span>
              {pressed("google") ? "Opening Google…" : "Continue with Google"}
            </span>
          </button>
          <button
            className={`ent-btn microsoft${pressed("microsoft") ? " carregando" : ""}`}
            disabled={busy || !ready}
            onClick={() => void connecting.submit("microsoft")}
            type="button"
          >
            {pressed("microsoft") ? spinner : <ProviderGlyph id="microsoft" />}
            <span>
              {pressed("microsoft")
                ? "Opening Microsoft…"
                : "Continue with Microsoft"}
            </span>
          </button>
          <div className="ent-divisor">or</div>
          <button
            className={`ent-btn primario${pressed("email") ? " carregando" : ""}`}
            disabled={busy || !ready}
            ref={connecting.action}
            type="submit"
          >
            {pressed("email") ? spinner : iconMail}
            <span>
              {pressed("email") ? "Opening the sign-in…" : "Sign in with email"}
            </span>
          </button>
          {busy ? (
            <button className="ent-btn contorno" disabled type="button">
              Create account
            </button>
          ) : (
            <ExternalLink
              className="ent-btn contorno"
              href={CREATE_ACCOUNT_URL}
            >
              Create account
            </ExternalLink>
          )}
          {phase === "waiting" && (
            <div className="ent-ajuda">
              <span>
                Finish in your browser. This window goes on by itself.
              </span>
              <button
                className="ent-link"
                onClick={() => void connecting.cancel()}
                type="button"
              >
                Cancel
              </button>
            </div>
          )}
          {trouble?.offer === "browser" && ready && (
            <ExternalLink
              className="ent-btn contorno"
              href={browserAddress(address)}
            >
              Open in browser
            </ExternalLink>
          )}
        </div>
      )}
    </form>
  );
}
