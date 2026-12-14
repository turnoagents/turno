import { TurnoMark } from "./TurnoLogo";

/** One part of setup, named for what it is about rather than counted. */
export type Section = "Install" | "AI" | "Start";

/*
 * Setup installs, connects an AI, and starts. These are names and not "Step 1 of 4" because a
 * section can hold several screens, and a step that holds two steps reads as a miscount.
 */
const SECTIONS: Section[] = ["Install", "AI", "Start"];

/**
 * Where you are in setup, and what is left: every section by name, the current one marked.
 *
 * Beside Turno's logotype, so every step says which product is being set up.
 */
export function Sections({ at }: { at: Section }) {
  const names = SECTIONS;
  const current = names.indexOf(at);
  return (
    <div className="setup-header">
      <TurnoMark className="setup-logo" height={28} />
      <ol className="steps-of sections" aria-label="Setup">
        {names.map((name, index) => (
          <li
            key={name}
            aria-current={index === current ? "step" : undefined}
            className={
              index === current
                ? "current"
                : index < current
                  ? "done"
                  : undefined
            }
          >
            {name}
          </li>
        ))}
      </ol>
    </div>
  );
}
