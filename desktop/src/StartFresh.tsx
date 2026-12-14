import { useState } from "react";
import { TroubleshootingLogs, type Problem } from "./Problem";

/**
 * The leftover-data choice, in one card.
 *
 * On the Start step it is a choice, not a failure: somebody whose previous installation left data
 * most likely deleted its folder to start over, so starting fresh is the main action and it carries
 * on into Start. On the failure screen it is the way out of data whose encryption key is missing:
 * the same card, with the failure's title and one sentence, so the screen does not tell the story
 * twice (#613 r2).
 *
 * The old database is never deleted here: native setup renames it to a dated backup (Podman) or
 * copies it to `leftover-backups/` (Docker) before the new installation starts. The confirmation
 * says that, and what the person will no longer see.
 */
export function StartFresh({
  busy,
  containers,
  database,
  databaseVolume,
  onStartFresh,
  onRetry,
  problem,
  volumes,
}: {
  busy: boolean;
  /** Stopped containers that still hold the volumes. Starting fresh removes them first. */
  containers: string[];
  /** Whether the local OpenBot database is one of the volumes. */
  database: boolean;
  /** The verified Postgres volume, for the backup path in the details. */
  databaseVolume?: string;
  onStartFresh: (volumes: string[], containers: string[]) => Promise<void>;
  /** The secondary way on from the failure screen: start again without starting fresh. */
  onRetry?: () => void;
  /** When set, this is the failure screen, not the Start step's choice. */
  problem?: Problem;
  /** Exactly the volumes native setup verified, and the only ones starting fresh removes. */
  volumes: string[];
}) {
  const [confirming, setConfirming] = useState(false);
  const failure = problem !== undefined;
  // The verified database volume is the one the shell named or the one this card was given. The
  // `database` flag is a hint; a card that carries the real volume is never described as files.
  const databaseName =
    databaseVolume ??
    problem?.database_reset ??
    volumes.find((volume) => /_postgres-data$/.test(volume));
  const cardDatabase = database || Boolean(databaseName);
  const others = volumes.length > (cardDatabase ? 1 : 0);
  const includes = cardDatabase
    ? others
      ? "It includes its database of saved chats, agents and settings, and other files from the previous installation."
      : "It includes its database of saved chats, agents and settings."
    : "It includes files from the previous installation.";
  const consequence = cardDatabase
    ? others
      ? "A new installation does not reuse it. Start fresh keeps the old database in a dated backup, removes the other leftover files, and then starts Turno."
      : "A new installation does not reuse it. Start fresh keeps the old database in a dated backup, then starts Turno."
    : "A new installation does not reuse it. Start fresh removes the leftover files, then starts Turno.";
  const failureSentence = cardDatabase
    ? "Its encryption key isn't on this computer; Start fresh keeps the old database in a dated backup and opens a new Turno."
    : "It is from an older Turno; Start fresh removes the leftover files and opens a new Turno.";
  const backup = databaseName ?? "openbot_postgres-data";

  if (confirming) {
    return (
      <section aria-labelledby="start-fresh-confirm-title" className="blocker">
        <h2 id="start-fresh-confirm-title">Start fresh?</h2>
        <p>
          {cardDatabase
            ? others
              ? "Turno will keep the old database in a dated backup and remove the other leftover files. The new installation starts empty, so the old chats, agents and settings will not appear in it."
              : "Turno will keep the old database in a dated backup. The new installation starts empty, so the old chats, agents and settings will not appear in it."
            : "Turno will remove the leftover files and start a new installation. The old chats, agents and settings will not appear in it."}
        </p>
        <div className="row">
          <button
            type="button"
            disabled={busy}
            onClick={() => onStartFresh(volumes, containers)}
          >
            {busy ? "Starting fresh…" : "Start fresh"}
          </button>
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="start-fresh-title"
      className="blocker"
      role={failure ? "alert" : undefined}
    >
      <h2 id="start-fresh-title">
        {failure
          ? "I couldn't open the previous installation's data"
          : "A previous Turno installation left data here"}
      </h2>
      {failure ? <p>{failureSentence}</p> : <p>{includes}</p>}
      {!failure && <p>{consequence}</p>}
      <div className="row">
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(true)}
        >
          Start fresh
        </button>
        {failure && onRetry && (
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={onRetry}
          >
            Try again
          </button>
        )}
      </div>
      {failure && problem && <TroubleshootingLogs links problem={problem} />}
      <details>
        <summary>
          {cardDatabase ? "What Start fresh keeps" : "What Start fresh removes"}
        </summary>
        {cardDatabase && (
          <>
            <p>The old database is kept as a dated copy on this computer.</p>
            <ul>
              <li>
                <code>{`${backup}-backup-YYYYMMDD-HHMMSS`}</code>
              </li>
              <li>
                <code>{`leftover-backups/${backup}-backup-YYYYMMDD-HHMMSS`}</code>{" "}
                Docker Desktop
              </li>
            </ul>
            <p>
              If you still have the previous installation’s folder and its
              original encryption key, restore it and choose it under
              Installation options instead.
            </p>
          </>
        )}
        {!cardDatabase && (
          <p>
            To keep that data instead, restore the previous installation’s
            folder and choose it under Installation options.
          </p>
        )}
        <ul>
          {volumes.map((volume) => (
            <li key={volume}>
              <code>{volume}</code>
            </li>
          ))}
        </ul>
        {containers.length > 0 && (
          <>
            <p>
              It first removes these stopped parts of the previous installation,
              which still use that data:
            </p>
            <ul>
              {containers.map((container) => (
                <li key={container}>
                  <code>{container}</code>
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    </section>
  );
}
