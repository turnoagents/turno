import type { ReactNode } from "react";
import appIcon from "../../app/public/app-icon.svg";
import { TurnoMark } from "./TurnoLogo";

/**
 * The screen between opening Turno and the app being there: checking what was saved, opening,
 * shutting down, a check that failed (#369).
 *
 * One column in the middle of the window, in the "Entrada" system (`shared/entrada/entrada.css`)
 * the door, the update card and the sign-in pages already speak: the app icon over the "turno•"
 * logotype, the same type, the system's light or dark. Nothing here asks for a click except a
 * failure's own buttons, so the whole of it is a heading, one line of what is happening and, when
 * there are rows to show, the rows.
 */
export function LaunchScreen({
  title,
  tone = "working",
  before,
  children,
}: {
  title: string;
  /** What the screen puts above its heading, such as a choice that has to be made first. */
  before?: ReactNode;
  /** `problem` draws the icon's badge in the alert colour instead of the spinner. */
  tone?: "working" | "problem";
  children?: ReactNode;
}) {
  return (
    <main className="ent-main launch-main">
      <div className="ent ent-system launch" data-tone={tone}>
        <div className="launch-card">
          <div className="launch-brand">
            <span className="launch-icon">
              <img alt="" height="72" src={appIcon} width="72" />
              <span aria-hidden="true" className="launch-badge" />
            </span>
            <TurnoMark className="launch-logo" height={26} />
          </div>
          {before}
          <h1>{title}</h1>
          {children}
        </div>
      </div>
    </main>
  );
}

/** The one line of what is happening, with the Entrada spinner. */
export function LaunchStatus({
  working = true,
  children,
}: {
  working?: boolean;
  children: ReactNode;
}) {
  return (
    <p className="launch-status" role="status">
      {working && (
        <span aria-hidden="true" className="ent-giro" data-spinner="" />
      )}
      <span>{children}</span>
    </p>
  );
}
