import { IconArrowUpRight, IconChevronDown } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import appIcon from "../../app/public/app-icon.svg";
import { ExternalLink } from "./ExternalLink";
import { desktopLocale } from "./i18n";
import { asProblem } from "./Problem";
import { boundary } from "./tauri-boundary";

/**
 * What the shell offers. The same answer OpenBot's own page reads for its update banner, so the
 * setup window and the app never offer two different things, and closing one closes both.
 */
export type AppUpdate = {
  /** The version to offer; null when there is none, or the person closed the offer on it. */
  version: string | null;
  /** This app's own version. */
  current: string;
  installing: {
    downloaded: number;
    total: number | null;
    restarting: boolean;
    /** Conversations the shell is waiting to finish before it restarts (#762). */
    waitingConversations?: number | null;
  } | null;
  /**
   * What is new in `version`, as the release feed's `notes`: a JSON string with the lines in each
   * language, `{"pt":["…"],"en":["…"]}`, each line the title of an issue closed in that version.
   * Missing, or any other text (the older feeds said only "Turno X — beta"), means no list.
   */
  notes?: string | null;
  /** False on a build that never updates itself: an internal or candidate build, or one without the updater. */
  updatesItself: boolean;
};

/**
 * How often the window asks the shell again. The shell reads the update feed itself, at launch and
 * about every 15 minutes (`app_update.rs`), so asking it is a read of memory, not of the network.
 */
const ASK_EVERY_MS = 5_000;
const ASK_WHILE_INSTALLING_MS = 500;

/**
 * The one screen that is not part of setup: a newer Turno exists, install it.
 *
 * A card that floats at the top of the window, over whatever screen is there: it takes no room of
 * its own, so nothing moves when it appears (#363). It starts small (the version and Update) and
 * opens to say what is new. Downloading, restarting and a failed install all happen inside it.
 *
 * Nothing installs without the click. An app that installs itself without saying so restarts in
 * the middle of somebody's sentence. "Not now" closes the offer until a newer version comes out,
 * here and in OpenBot's own banner alike.
 *
 * A failed check is silent: the shell keeps its last good answer, and a laptop on a plane has
 * nothing to fix. A build without the updater (internal, candidate, unsigned) is never offered
 * anything. A failed *install* is not silent: by then they asked for something and it did not
 * happen.
 *
 * Nothing here decides whether the download is genuine. The updater verifies the minisign signature
 * published beside each archive against the public key compiled into the app, and refuses the
 * archive if it does not match.
 */
export function UpdateOffer() {
  const [offer, setOffer] = useState<AppUpdate | null>(null);
  const [declined, setDeclined] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const found = await boundary().invoke<AppUpdate>("app_update_offer");
        if (current) setOffer(found);
      } catch {
        // A shell with nothing to say is not news.
      }
      if (current)
        timer = setTimeout(
          ask,
          installing ? ASK_WHILE_INSTALLING_MS : ASK_EVERY_MS,
        );
    };
    void ask();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [installing]);

  const progress = offer?.installing ?? null;
  const busy = installing || progress !== null;

  // Open, the card closes on Escape and on a press outside it, and the focus goes back to its arrow.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    const onPress = (event: PointerEvent) => {
      if (card.current && !card.current.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [open]);

  const install = useCallback(async (force = false) => {
    setInstalling(true);
    setOpen(false);
    setFailure(null);
    try {
      // Returns only when it failed: on success the app restarts into the new version.
      await boundary().invoke(
        "install_app_update",
        force ? { force: true } : undefined,
      );
    } catch (error) {
      setInstalling(false);
      setFailure(asProblem(error).said);
    }
  }, []);

  const decline = useCallback(async (version: string) => {
    // Gone at once, and for the rest of this run even if it could not be remembered.
    setDeclined(version);
    try {
      await boundary().invoke("dismiss_app_update", { version });
    } catch {
      // Remembering it is a courtesy. The offer still went away when asked.
    }
  }, []);

  const version = offer?.version;
  if (!offer || !version || version === declined) return null;
  const locale = desktopLocale();
  const lines = parseNotes(offer.notes, locale);
  const shown = open && !busy;
  const percent = percentOf(progress);

  return (
    <section
      aria-label="Turno update"
      className="update-card"
      data-open={shown ? "true" : "false"}
      ref={card}
    >
      <div className="update-card-row">
        <img alt="" className="update-card-icon" src={appIcon} />
        <div className="update-card-title">
          <span className="update-card-kicker">New version</span>
          <span className="update-card-version">
            <strong>{version}</strong>
            {isBeta(version) && <span className="update-card-badge">beta</span>}
          </span>
        </div>
        {busy ? (
          progress?.waitingConversations ? (
            <div className="update-card-actions">
              <span className="update-card-status" role="status">
                {waitingForConversations(progress.waitingConversations)}
              </span>
              <button
                className="update-card-primary"
                onClick={() => void install(true)}
                type="button"
              >
                Update now
              </button>
            </div>
          ) : (
            <div className="update-card-progress">
              <div
                aria-label="Update progress"
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={percent ?? undefined}
                aria-valuetext={describe(progress)}
                className="update-card-bar"
                data-indeterminate={percent === null ? "true" : "false"}
                role="progressbar"
              >
                <i
                  style={
                    percent === null ? undefined : { width: `${percent}%` }
                  }
                />
              </div>
              <span className="update-card-status" role="status">
                {describe(progress)}
              </span>
            </div>
          )
        ) : (
          <div className="update-card-actions">
            {/* Open, the panel has its own Update and restart: one way to start it, not two. */}
            {!shown && (
              <button
                className="update-card-primary"
                onClick={() => void install()}
                type="button"
              >
                {failure ? "Try again" : "Update"}
              </button>
            )}
            <button
              aria-controls="update-card-more"
              aria-expanded={shown}
              aria-label={shown ? "Hide what's new" : "Show what's new"}
              className="update-card-more"
              onClick={() => setOpen((was) => !was)}
              ref={toggle}
              type="button"
            >
              <IconChevronDown aria-hidden="true" size={16} stroke={2} />
            </button>
          </div>
        )}
      </div>
      {failure && !busy && (
        <p className="update-card-error" role="alert">
          Turno could not install the update: {failure}
        </p>
      )}
      <div className="update-card-panel" id="update-card-more" inert={!shown}>
        <div className="update-card-panel-inner">
          <div className="update-card-news">
            {lines.length > 0 && (
              <>
                <h2>What's new</h2>
                <ul>
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </>
            )}
            <ExternalLink
              className="update-card-link"
              href={changelogUrl(version, locale)}
            >
              <span>See all what's new</span>
              <IconArrowUpRight aria-hidden="true" size={14} stroke={2} />
            </ExternalLink>
          </div>
          <div className="update-card-buttons">
            <button
              className="update-card-primary"
              onClick={() => void install()}
              type="button"
            >
              Update and restart
            </button>
            <button
              className="update-card-quiet"
              onClick={() => void decline(version)}
              type="button"
            >
              Not now
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A beta build says so beside its version; a final release has nothing to add. */
function isBeta(version: string): boolean {
  return /-beta(\.|$)/i.test(version);
}

/** How many lines of news the card shows before "See all": the changelog page has the rest. */
const MOST_NOTES = 5;

/**
 * The lines of news in this person's language, from the feed's `notes`. Anything that is not the
 * agreed JSON (older feeds sent one plain sentence) gives none, and the card shows only its link.
 */
export function parseNotes(
  notes: string | null | undefined,
  locale: "pt-BR" | "en",
): string[] {
  if (!notes) return [];
  try {
    const parsed: unknown = JSON.parse(notes);
    if (!parsed || typeof parsed !== "object") return [];
    const entry = (parsed as Record<string, unknown>)[
      locale === "en" ? "en" : "pt"
    ];
    if (!Array.isArray(entry)) return [];
    return entry
      .filter((line): line is string => typeof line === "string")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, MOST_NOTES);
  } catch {
    return [];
  }
}

/** The full list of news for this version, on the site, in the window's language. */
export function changelogUrl(version: string, locale: "pt-BR" | "en"): string {
  const anchor = `v${encodeURIComponent(version)}`;
  return locale === "en"
    ? `https://turnoagents.com/en/novidades#${anchor}`
    : `https://turnoagents.com/novidades#${anchor}`;
}

/** The download's progress as a whole percent; null until the shell knows the total. */
function percentOf(progress: AppUpdate["installing"]): number | null {
  if (progress?.restarting) return 100;
  if (!progress?.total) return null;
  return Math.min(
    100,
    Math.round((progress.downloaded / progress.total) * 100),
  );
}

/** "Downloading… 25%", "Waiting for N conversations to finish", then "Restarting…". */
export function describe(progress: AppUpdate["installing"]): string {
  if (progress?.restarting) return "Restarting…";
  if (progress?.waitingConversations)
    return waitingForConversations(progress.waitingConversations);
  if (!progress?.total) return "Downloading…";
  return `Downloading… ${Math.min(100, Math.round((progress.downloaded / progress.total) * 100))}%`;
}

/** How many conversations the shell is waiting on before it restarts (#762). */
export function waitingForConversations(count: number): string {
  const conversations = count === 1 ? "conversation" : "conversations";
  return `Waiting for ${count} ${conversations} to finish`;
}
