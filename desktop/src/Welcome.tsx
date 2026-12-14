import { type ReactNode, useState } from "react";
import {
  ConnectToOpenBot,
  DEFAULT_TURNO_ADDRESS,
  useConnectToOpenBot,
} from "./ConnectToOpenBot";
import { DoorStage, EntLogo, EntMarca, EntShell } from "./entrada/Entrada";
import type { Problem } from "./Problem";

export { CREATE_ACCOUNT_URL } from "./ConnectToOpenBot";

const iconServer = (
  <svg
    aria-hidden="true"
    fill="none"
    height="14"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.75"
    viewBox="0 0 24 24"
    width="14"
  >
    <rect height="7" rx="2" width="18" x="3" y="4" />
    <rect height="7" rx="2" width="18" x="3" y="13" />
    <path d="M7 7.5h.01M7 16.5h.01" />
  </svg>
);

const iconComputer = (
  <svg
    aria-hidden="true"
    fill="none"
    height="14"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.75"
    viewBox="0 0 24 24"
    width="14"
  >
    <rect height="11.5" rx="2" width="17" x="3.5" y="4.5" />
    <path d="M8 20h8M12 16v4" />
  </svg>
);

/**
 * The door (#309): the first screen, one way in, in the "Entrada" system.
 *
 * Signing in opens `app.turnoagents.com` in the person's browser, through the same
 * `connect_to_openbot` the connected launch uses; Google and Microsoft carry their provider along,
 * so the browser lands on that provider's own sign-in. Creating an account happens in the browser.
 * Under the block, centred on its axis and as wide as its buttons: "Use your own server" reveals
 * the address field for a company that runs its own Turno, and, until the account knows where the
 * workspace runs, a small way out installs only on this computer.
 */
export function Welcome({
  onInstall,
  failure,
  saved,
}: {
  /** The local install, without an account: the small way out under the buttons. */
  onInstall: () => void;
  /** A failure from setup itself, shown inside this card rather than under it. */
  failure?: ReactNode;
  /** What is known of a Turno connected to before. */
  saved?: {
    address?: string;
    problem?: Problem | null;
    reopen?: () => Promise<void>;
  };
}) {
  const connecting = useConnectToOpenBot({ ...saved });
  const [ownServer, setOwnServer] = useState(
    Boolean(saved?.address && saved.address !== DEFAULT_TURNO_ADDRESS),
  );
  const showAddress = ownServer || connecting.trouble?.offer === "field";
  return (
    <EntShell
      action={
        <>
          <EntLogo />
          <h1>Welcome to Turno</h1>
          <p className="ent-sub">Sign in to open your workspace.</p>
          <ConnectToOpenBot connecting={connecting} showAddress={showAddress} />
          {failure}
          {connecting.phase !== "opening" && (
            <div className="ent-pe">
              {!showAddress && (
                <button
                  disabled={connecting.busy}
                  onClick={() => setOwnServer(true)}
                  type="button"
                >
                  {iconServer}
                  Use your own server
                </button>
              )}
              <button
                disabled={connecting.busy}
                onClick={onInstall}
                type="button"
              >
                {iconComputer}
                Use only this computer, without an account
              </button>
            </div>
          )}
        </>
      }
      marca={
        <EntMarca
          stage={<DoorStage />}
          text="Delegate, approve and follow everything in one place."
          title="A team of agents that works with you."
        />
      }
    />
  );
}
