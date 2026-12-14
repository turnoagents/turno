import type { ReactNode } from "react";
import favicon from "../../../shared/entrada/favicon.svg";
import logoClaro from "../../../shared/entrada/logotipo-turno.svg";
import logoEscuro from "../../../shared/entrada/logotipo-turno-escuro.svg";
import { markFor } from "../marks";
import { FACE_SVG, type FaceName } from "./faces";

/**
 * The "Entrada" system (#309, #304): the door, the sign-in and the preparation share one shell, two
 * full-height halves. ACTION on the left, one block centred in the half; BRAND on the right, with
 * pieces of the real Turno interface. Below 760 px the brand becomes a strip on top. The drawing and
 * the measures are `Shared/turno/entregas/2026-11-18/309-iris-ref/`; the rules are in
 * `shared/entrada/entrada.css`, which the web app's sign-in screen uses too.
 *
 * The theme follows the system (`ent-system`), as the window does. No orb: the orb is OpenBot's.
 */
export function EntShell({
  action,
  marca,
}: {
  action: ReactNode;
  marca: ReactNode;
}) {
  return (
    <div className="ent ent-system">
      <section className="ent-acao">
        <div className="ent-centro">
          <div className="ent-coluna">{action}</div>
        </div>
      </section>
      {marca}
    </div>
  );
}

/** The Turno logotype, light or dark by the theme: an image, since it carries its own name. */
export function EntLogo({ strip = false }: { strip?: boolean }) {
  return (
    <div className={strip ? "ent-logo ent-logo-faixa" : "ent-logo"}>
      <img alt="Turno" className="ent-l-claro" src={logoClaro} />
      <img alt="Turno" className="ent-l-escuro" src={logoEscuro} />
    </div>
  );
}

/** The mark of a provider at the start of its button; none when this build has none. */
export function ProviderGlyph({ id }: { id: "google-color" | "microsoft" }) {
  const uri = markFor(id);
  if (!uri) return null;
  return <img alt="" aria-hidden="true" className="ent-mk" src={uri} />;
}

export const spinner = (
  <span aria-hidden="true" className="ent-giro" data-spinner="" />
);

/** The real face of one of Turno's agents (the app's family, static), or Turno's own. */
export function EntFace({
  who,
  big = false,
}: {
  who: FaceName | "turno";
  big?: boolean;
}) {
  const className = big ? "ent-face g" : "ent-face";
  if (who === "turno")
    return (
      <span className={className}>
        <img alt="" aria-hidden="true" src={favicon} />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className={className}
      // Our own constants (`faces.ts`), never text from outside.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static SVG written in this repository.
      dangerouslySetInnerHTML={{ __html: FACE_SVG[who] }}
    />
  );
}

const alertIcon = (size: number) => (
  <svg
    aria-hidden="true"
    fill="none"
    height={size}
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth={size > 16 ? 1.75 : 2}
    viewBox="0 0 24 24"
    width={size}
  >
    <circle cx="12" cy="12" r="9.25" />
    <path d="M12 7.5v5.2M12 16.3h.01" />
  </svg>
);

/** The alert glyph at the size of the state line (22 px box, 18 px drawing). */
export const EntAlertIcon = () => alertIcon(20);

/** What went wrong, in a calm notice: the sentence and nothing that reads as a crash. */
export function EntNotice({
  children,
  id,
}: {
  children: ReactNode;
  id?: string;
}) {
  return (
    <div className="ent-aviso" id={id} role="alert">
      {alertIcon(18)}
      <span>{children}</span>
    </div>
  );
}

export function EntFieldError({
  children,
  id,
}: {
  children: ReactNode;
  id?: string;
}) {
  return (
    <div className="ent-msg-erro" id={id} role="alert">
      {alertIcon(14)}
      <span>{children}</span>
    </div>
  );
}

/** The brand half. `stage` is what is drawn; `title` and `text` are the caption at its foot. */
export function EntMarca({
  stage,
  title,
  text,
  dots,
  leaving = false,
  sceneId,
  hoverProps,
  reference,
  playing,
}: {
  stage: ReactNode;
  title: string;
  text: string;
  /** Preparation only: how many scenes there are and which one is showing. */
  dots?: { count: number; at: number };
  leaving?: boolean;
  sceneId?: string;
  hoverProps?: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
  };
  reference?: React.Ref<HTMLElement>;
  playing?: boolean;
}) {
  return (
    <aside
      aria-label="Turno"
      className="ent-marca"
      data-playing={playing ? "" : undefined}
      data-scene={sceneId}
      ref={reference}
      {...hoverProps}
    >
      <EntLogo strip />
      <div
        aria-hidden="true"
        className={`ent-palco${leaving ? " ent-cena-saindo" : ""}`}
        key={sceneId}
      >
        {stage}
      </div>
      <div className="ent-legenda">
        <div>
          <h2>{title}</h2>
          <p>{text}</p>
          {dots && (
            <div aria-hidden="true" className="ent-pontos">
              {ENT_SCENES.slice(0, dots.count).map((scene, index) => (
                <i
                  className={index === dots.at ? "on" : undefined}
                  key={scene.id}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

/* ── The pieces of the Turno interface the brand half shows (illustration, not the person's data) ── */

const bubble = (
  <div className="ent-msg eu">
    <div className="ent-bolha">Prepare Friday’s launch.</div>
  </div>
);

function Chip({
  who,
  name,
  busy,
}: {
  who: FaceName;
  name: string;
  busy?: boolean;
}) {
  return (
    <span className="ent-chip">
      <EntFace who={who} />
      {name}
      <i className={`ent-ponto-estado${busy ? " pulsa" : ""}`} />
    </span>
  );
}

function Delegation({ extra = false }: { extra?: boolean }) {
  return (
    <div
      className="ent-frag"
      style={{ width: extra ? "min(460px,86%)" : "min(440px,84%)" }}
    >
      {bubble}
      <div className="ent-msg">
        <EntFace who="turno" />
        <div>
          <div className="ent-quem">Turno</div>
          <div className="ent-txt">
            I asked Lia for the email and Davi for the contact list. I’ll tell
            you when it’s ready.
          </div>
          <div className="ent-chips">
            <Chip busy name="Lia" who="lia" />
            <Chip name="Davi" who="davi" />
            {extra && <Chip name="Ana" who="ana" />}
          </div>
        </div>
      </div>
    </div>
  );
}

function ApprovalCard({
  preview = false,
  delay = 0,
}: {
  preview?: boolean;
  delay?: number;
}) {
  return (
    <div
      className="ent-frag ent-cartao-aprovacao"
      style={
        {
          width: "min(400px,80%)",
          "--atraso": `${delay}ms`,
        } as React.CSSProperties
      }
    >
      <div className="ent-cab">
        <EntFace who="lia" />
        <span>
          <b>Lia</b> wants to send an email
        </span>
      </div>
      <div className="ent-corpo">
        <span>To</span> 248 contacts
        <br />
        <span>Subject</span> Friday launch
        {preview && (
          <>
            <br />
            <span>Preview</span> “The autumn harvest is here. Reserve your box
            by Thursday…”
          </>
        )}
      </div>
      <div className="ent-acoes">
        <span className="ent-mini p">Approve</span>
        <span className="ent-mini o">Decline</span>
      </div>
    </div>
  );
}

/** The door's brand half: a delegation and the approval it asks for. */
export function DoorStage() {
  return (
    <div className="ent-pilha">
      <Delegation />
      <ApprovalCard delay={260} />
    </div>
  );
}

function DelegationScene() {
  return (
    <div className="ent-pilha">
      <Delegation extra />
    </div>
  );
}

function ApprovalScene() {
  return (
    <div className="ent-pilha">
      <ApprovalCard preview />
      <div
        className="ent-frag"
        style={
          {
            width: "min(340px,70%)",
            "--atraso": "220ms",
          } as React.CSSProperties
        }
      >
        <div className="ent-rotina">
          <EntFace who="davi" />
          <span>
            <b>Sales report</b>
          </span>
          <span className="ent-hora">Mon 8:00</span>
        </div>
        <div className="ent-rotina">
          <EntFace who="bruno" />
          <span>
            <b>Cash reconciliation</b>
          </span>
          <span className="ent-hora">Every day 6:00 PM</span>
        </div>
      </div>
    </div>
  );
}

const TILES: [string, string, number, number][] = [
  ["Gmail", "gmail", -150, -118],
  ["Google Calendar", "google-calendar", 150, -118],
  ["Slack", "slack", -150, 118],
  ["WhatsApp", "whatsapp", 150, 118],
];

function AppsScene() {
  return (
    <div className="ent-conexoes">
      <svg
        aria-hidden="true"
        className="ent-fios"
        preserveAspectRatio="xMidYMid meet"
        viewBox="-300 -240 600 480"
      >
        <path d="M-150 -118 Q -60 -90 0 0" />
        <path d="M150 -118 Q 60 -90 0 0" />
        <path d="M-150 118 Q -60 90 0 0" />
        <path d="M150 118 Q 60 90 0 0" />
      </svg>
      <div className="ent-hub">
        <img alt="" aria-hidden="true" src={favicon} />
      </div>
      {TILES.map(([name, id, x, y], index) => {
        const uri = markFor(id);
        return (
          <div
            className="ent-tile"
            key={id}
            style={
              {
                transform: `translate(${x}px,${y}px)`,
                "--atraso": `${index * 120}ms`,
              } as React.CSSProperties
            }
          >
            {uri && <img alt="" src={uri} />}
            <span className="ent-ok">
              <svg
                aria-hidden="true"
                fill="none"
                height="12"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="3"
                viewBox="0 0 24 24"
                width="12"
              >
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </svg>
            </span>
            <span className="ent-nome">{name}</span>
          </div>
        );
      })}
    </div>
  );
}

export type EntScene = {
  id: string;
  title: string;
  text: string;
  stage: ReactNode;
};

/** The three scenes the preparation rotates through: delegating, approving, connected apps. */
export const ENT_SCENES: EntScene[] = [
  {
    id: "delegate",
    title: "Agents that delegate",
    text: "One agent asks another for help, and the work goes on.",
    stage: <DelegationScene />,
  },
  {
    id: "approve",
    title: "You're in charge",
    text: "You decide what agents do on their own. Routines run on schedule.",
    stage: <ApprovalScene />,
  },
  {
    id: "apps",
    title: "Your apps, connected",
    text: "Gmail, Calendar, Slack and WhatsApp work with your agents.",
    stage: <AppsScene />,
  },
];
