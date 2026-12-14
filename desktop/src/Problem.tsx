import { useState } from "react";
import { ExternalLink } from "./ExternalLink";
import { boundary } from "./tauri-boundary";

/**
 * A failure, in both registers, wherever one happens.
 *
 * ONE IMPLEMENTATION, because there is one rule and every screen owes it: the sentence is the
 * headline and the real output lives behind a disclosure. A second copy is how one screen ends up
 * showing an engine dump as its title, and how another ends up rendering `[object Object]` because
 * it stringified a failure that was never a string.
 */
export type Problem = {
  said: string;
  /** The shell's own word for what went wrong, so a screen can choose its one way on. */
  kind?: string | null;
  detail?: string | null;
  connection?: "model" | "intelligence" | "installation" | null;
  database_reset?: string | null;
  /** Every volume a confirmed fresh-install reset removes, the database included. */
  leftover_reset?: string[] | null;
  /** Stopped containers that still hold those volumes, removed first by the same reset. */
  leftover_containers?: string[] | null;
};

/**
 * Exactly the leftover set a confirmed Start fresh may remove. The native problem names the
 * database (`database_reset`) or the whole verified set (`leftover_reset`); without either there is
 * no offer, and the screen is the ordinary failure. One derivation for App and PostgresSetup (the
 * Windows first run), so the two screens cannot disagree.
 */
export function leftoverVolumes(problem: Problem | null): string[] {
  if (problem?.leftover_reset?.length) return problem.leftover_reset;
  if (problem?.database_reset) return [problem.database_reset];
  return [];
}

export function leftoverContainers(problem: Problem | null): string[] {
  return problem?.leftover_containers ?? [];
}

/** Anything thrown, as a problem. A bare string keeps working and reads as it always did. */
export function asProblem(thrown: unknown): Problem {
  if (thrown && typeof thrown === "object" && "said" in thrown) {
    return thrown as Problem;
  }
  return { said: String(thrown) };
}

function SetupHelp() {
  // Whitelabel builds can choose their own support page. Never prefill it with error data.
  const url =
    import.meta.env.VITE_OPENBOT_SUPPORT_URL?.trim() ||
    "https://github.com/turnoagents/releases";
  return (
    <ExternalLink className="setup-help" href={url}>
      Get setup help
    </ExternalLink>
  );
}

/** What failed, as the troubleshooting logs say it: the sentence, then what lay beneath. */
export function failureText(problem: Problem): string {
  return problem.detail ? `${problem.said}\n${problem.detail}` : problem.said;
}

/**
 * Put text on the clipboard that is still being gathered. WebKit, the Mac's window, refuses a
 * clipboard write that comes after an await, because the click that allowed it is over. A
 * `ClipboardItem` handed a promise is written within the click and filled when the text arrives.
 */
async function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": text.then(
          (said) => new Blob([said], { type: "text/plain" }),
        ),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(await text);
}

/**
 * Get troubleshooting logs, beside every failure and in the Status window: one block of text with
 * the version, the system, what failed, the container engine's details and the end of both logs,
 * redacted on the native side. Copy puts it on the clipboard; Save to a file writes it to the log
 * folder and shows it in Finder or Explorer. The person is told to paste it into their own AI
 * assistant, which is how the first person to hit a full Docker disk found out, and that keys,
 * passwords and their email are already taken out.
 *
 * `text` is for a screen whose language is not the setup's, such as the Status window (D1): the
 * words change, never what the buttons do. Unset, the setup's own English.
 */
export type TroubleshootingText = {
  intro: string;
  copy: string;
  gathering: string;
  copied: string;
  save: string;
  saved: string;
  copyFailed: string;
  saveFailed: string;
};

export const SETUP_TROUBLESHOOTING: TroubleshootingText = {
  intro:
    "Send these logs to the Turno team. Turno hides anything shaped like a key, a token or an email address; read them before you send.",
  copy: "Copy logs",
  gathering: "Gathering logs…",
  copied: "Copied",
  save: "Save to a file",
  saved: "Saved in the log folder.",
  copyFailed: "Couldn't copy the logs. Try Save to a file.",
  saveFailed: "Couldn't save the logs. Try Copy logs.",
};

export function TroubleshootingLogs({
  problem = null,
  text = SETUP_TROUBLESHOOTING,
  prominent = false,
  links = false,
}: {
  problem?: Problem | null;
  text?: TroubleshootingText;
  /**
   * The copy button is the main action, not a quiet one: after the same step has failed twice,
   * the logs are what a person has to hand over (CEO, 22/11, #445).
   */
  prominent?: boolean;
  /**
   * A discreet pair of links, for a card whose one main action is already Start fresh (#613 r2).
   * The intro is dropped with it: the card says what happened in one sentence.
   */
  links?: boolean;
}) {
  const [busy, setBusy] = useState<"copy" | "save" | null>(null);
  const [copied, setCopied] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(
    null,
  );
  const failure = problem ? failureText(problem) : null;
  return (
    <div className={`troubleshooting${links ? " troubleshooting-links" : ""}`}>
      {!links && <p>{text.intro}</p>}
      <div className="row">
        <button
          type="button"
          className={links ? "text-link" : prominent ? "primary" : "quiet"}
          disabled={busy !== null}
          onClick={async () => {
            setSaid(null);
            setBusy("copy");
            try {
              await copyWhenReady(
                boundary().invoke<string>("troubleshooting_logs", { failure }),
              );
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setSaid({
                text: text.copyFailed,
                failed: true,
              });
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "copy" ? text.gathering : copied ? text.copied : text.copy}
        </button>
        <button
          type="button"
          className={links ? "text-link" : "quiet"}
          disabled={busy !== null}
          onClick={async () => {
            setSaid(null);
            setBusy("save");
            try {
              await boundary().invoke("save_troubleshooting_logs", { failure });
              setSaid({ text: text.saved, failed: false });
            } catch {
              setSaid({
                text: text.saveFailed,
                failed: true,
              });
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "save" ? text.gathering : text.save}
        </button>
      </div>
      {said && (
        <p className={said.failed ? "caution failed" : "caution"}>
          {said.text}
        </p>
      )}
    </div>
  );
}

/**
 * A sentence from the Rust side, with the command it names in a block of its own.
 *
 * THE COMMAND WAS LOST IN THE MIDDLE OF THE SENTENCE. "Install Compose v2: `brew install
 * docker-compose`, or install Docker Desktop" read as one paragraph, and the one thing a person has
 * to copy sat inside it, easy to select the prose along with it. A backticked run with arguments is
 * a command to run, so it moves to its own `<pre><code>`; a backticked single word is a name
 * (`docker-compose`, on the PATH) and stays where it belongs in the sentence.
 *
 * The punctuation that closed the command stays with it: the prose that follows begins at the next
 * word, so the block does not start a new line with a stray comma.
 */
export function Said({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g).filter((part) => part !== "");
  const blocks: Array<{ code: string } | { prose: string }> = [];
  let prose = "";
  for (const part of parts) {
    const command = /^`([^`]+)`$/.exec(part)?.[1];
    if (command !== undefined && /\s/.test(command)) {
      const before = prose.replace(/\s+$/, "");
      if (before) blocks.push({ prose: before });
      blocks.push({ code: command });
      prose = "";
      continue;
    }
    prose += part;
  }
  if (prose.trim()) blocks.push({ prose: prose.trim() });
  /*
   * Punctuation that closed the command belongs to the command: without this the sentence after the
   * block would start with a comma, which is what the sentence looked like with the command inline.
   */
  return (
    <>
      {blocks.map((block, at) => {
        if ("code" in block) {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the pieces come from one fixed sentence and never reorder.
            <pre className="said-command" key={at}>
              <code>{block.code}</code>
            </pre>
          );
        }
        const earlier = blocks.slice(0, at).some((one) => "code" in one);
        const said = earlier
          ? block.prose.replace(/^[,;.]\s*/, "")
          : block.prose;
        /*
         * Um nome entre crases no meio da frase (`docker-compose`, no PATH) vira código inline: os
         * crases apareciam à vista, que é pior que não marcar nada.
         */
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces come from one fixed sentence and never reorder.
          <p key={at}>
            {said
              .split(/(`[^`]+`)/g)
              .filter((part) => part !== "")
              .map((part, piece) => {
                const name = /^`([^`]+)`$/.exec(part)?.[1];
                return name ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the pieces come from one fixed sentence and never reorder.
                  <code key={piece}>{name}</code>
                ) : (
                  part
                );
              })}
          </p>
        );
      })}
    </>
  );
}

/**
 * PT | EN, IN THIS WINDOW'S OWN HEADER (#445, Atlas's review).
 *
 * THE APP'S CHOICE CANNOT REACH HERE. The setup window is served from `tauri://localhost` and the app
 * from `http://127.0.0.1:<port>`, and `localStorage` belongs to an origin: a language picked inside
 * the app is simply not visible in this window, and on a fresh install it does not exist yet. So the
 * window carries its own switch, stores its own key on its own origin, and the screen rebuilds.
 *
 * Portuguese stays the default (CEO, #121). The control is two plain words, unboxed, so it reads as a
 * choice rather than as another action beside the install's own.
 */
export function LocaleSwitch({
  locale,
  onChange,
}: {
  locale: "pt-BR" | "en";
  onChange: (locale: "pt-BR" | "en") => void;
}) {
  return (
    <fieldset aria-label="Language" className="locale-switch">
      <button
        aria-pressed={locale === "pt-BR"}
        className="quiet"
        onClick={() => onChange("pt-BR")}
        type="button"
      >
        PT
      </button>
      <span aria-hidden="true">|</span>
      <button
        aria-pressed={locale === "en"}
        className="quiet"
        onClick={() => onChange("en")}
        type="button"
      >
        EN
      </button>
    </fieldset>
  );
}

/** `onRetry`, where the screen has no other way to run what failed again: Try again, in the card. */
export function Failure({
  problem,
  onRetry,
  onBack,
  onCloseAndRetry,
  closeAndRetryLabel = "Close and try again",
  step,
  failedBefore = false,
  logs = true,
}: {
  problem: Problem;
  onRetry?: () => void;
  /** Where a screen can put the person back on solid ground instead of retrying. */
  onBack?: () => void;
  /** For a failure whose fix is closing what this app holds, then trying the same step again. */
  onCloseAndRetry?: () => void;
  closeAndRetryLabel?: string;
  /** The step that was running when it stopped, in the words the screen already uses. */
  step?: string | null;
  /**
   * This same step has already stopped once. Said plainly, because the second failure is the point
   * at which trying again stops being the useful thing to offer, and the logs become it (CEO, 22/11).
   */
  failedBefore?: boolean;
  /**
   * Whether the card offers the logs. A known refusal that already says what to do does not ask a
   * person to copy machine output first (#566); an unknown failure still does.
   */
  logs?: boolean;
}) {
  return (
    <div className="blocker" role="alert">
      <h2>That didn’t finish</h2>
      {step && (
        <p className="step-of">
          <span>Stopped at</span> <strong>{step}</strong>
        </p>
      )}
      {/*
       * ON THE SECOND IDENTICAL FAILURE, THE SENTENCE IS THE ONLY ONE (#445, Atlas's review). The
       * failure's own sentence ends in "Try again", and it sat right before "trying again is unlikely
       * to fix it": the card contradicted itself in two lines. The second time says only what it has
       * to say, and the button stays for whoever wants to try regardless.
       */}
      {!failedBefore && <Said text={problem.said} />}
      {failedBefore && (
        <p className="caution repeated">
          It stopped at the same step again. Copy the logs and send them to the
          Turno team.
        </p>
      )}
      {(onRetry || onBack || onCloseAndRetry) && (
        <div className="row">
          {onRetry && (
            <button
              className={failedBefore ? "quiet" : undefined}
              type="button"
              onClick={onRetry}
            >
              Try again
            </button>
          )}
          {onCloseAndRetry && (
            <button
              className={onRetry ? "quiet" : undefined}
              type="button"
              onClick={onCloseAndRetry}
            >
              {closeAndRetryLabel}
            </button>
          )}
          {onBack && (
            <button type="button" className="quiet" onClick={onBack}>
              Back
            </button>
          )}
        </div>
      )}
      {/* The real output, kept but not the headline. Whoever is debugging opens this; the person
          reading the sentence above never has to. */}
      {problem.detail && (
        // `key` reopens it on the repeat: a controlled `open` alone would not, once the person had
        // closed it (React writes the attribute once and then leaves the DOM to own it).
        <details
          className="detail-of"
          key={failedBefore ? "again" : "first"}
          open={failedBefore}
        >
          <summary>Technical details</summary>
          <pre>{problem.detail}</pre>
        </details>
      )}
      {logs && (
        <TroubleshootingLogs problem={problem} prominent={failedBefore} />
      )}
      <SetupHelp />
    </div>
  );
}

/** Whether the release laid out on this computer needs a newer app than this one to start it. */
export function appTooOld(problem: Problem | null | undefined): boolean {
  return problem?.kind === "app-too-old";
}

/**
 * The release laid out on this computer needs a newer app than this one to start it
 * (`deployment_release::start_problem`). Nothing failed and nothing is broken: Start left the
 * release stopped and this card offers this app's own update. No failed row, Retry, logs or
 * Repair, which would each say something broke.
 */
export function AppTooOld({
  problem,
  headed = true,
}: {
  problem: Problem;
  /** The screen's heading already says Update Turno; the card then only says why. */
  headed?: boolean;
}) {
  const [installing, setInstalling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  async function install() {
    setInstalling(true);
    setFailure(null);
    try {
      // Returns only when it failed: on success the app restarts into the new version.
      await boundary().invoke("install_app_update");
    } catch (error) {
      setFailure(asProblem(error).said);
      setInstalling(false);
    }
  }
  return (
    <div className="blocker" role="alert">
      {headed && <h2>Update Turno</h2>}
      <Said text={problem.said} />
      <div className="row">
        <button
          type="button"
          disabled={installing}
          onClick={() => void install()}
        >
          {installing ? "Updating Turno…" : "Update and restart"}
        </button>
      </div>
      {failure && <p className="caution">{failure}</p>}
    </div>
  );
}

/**
 * The same two registers where a whole panel would be too much.
 *
 * Used inside the provider rows, which are small and already have a heading. The sentence reads as
 * a caution and the output is still one click away, so a sign-in that fails inside a card is no
 * less diagnosable than one that fails on its own screen.
 */
export function InlineFailure({ problem }: { problem: Problem }) {
  return (
    <div className="inline-failure" role="alert">
      <div className="caution">
        <Said text={problem.said} />
      </div>
      {problem.detail && (
        <details className="detail-of">
          <summary>Technical details</summary>
          <pre>{problem.detail}</pre>
        </details>
      )}
      <SetupHelp />
    </div>
  );
}
