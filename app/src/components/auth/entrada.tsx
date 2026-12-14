import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import logoClaro from "../../../../shared/entrada/logotipo-turno.svg";
import logoEscuro from "../../../../shared/entrada/logotipo-turno-escuro.svg";
import familiaMov from "../../../../shared/entrada/mascotes/familia-entrar.mov";
import familiaWebm from "../../../../shared/entrada/mascotes/familia-entrar.webm";
import familiaPoster from "../../../../shared/entrada/mascotes/familia-entrar.webp";

/**
 * The "Entrada" shell on the web (#809, Figma "Onboarding · 1 entrar"): brand scene on the left
 * (logo + waving felt family + caption) and the sign-in / create-account / recovery column on the
 * right. Below 760 px the logo and family sit cleanly above the form on a single canvas.
 *
 * The dark theme follows the app's `.dark` class. Rules live in `shared/entrada/entrada.css`
 * under `.ent.ent-v2` so the desktop shell stays untouched.
 */
export function EntradaShell({
  action,
  marca,
}: {
  action: ReactNode;
  marca: ReactNode;
}) {
  return (
    <div className="ent ent-v2 min-h-dvh">
      {/* The first of the seven onboarding steps, as the Figma frame draws it. */}
      <div aria-hidden="true" className="ent-progresso">
        {[0, 1, 2, 3, 4, 5, 6].map((step) => (
          <i key={step} />
        ))}
      </div>
      {marca}
      <section className="ent-acao">
        <div className="ent-centro">
          <div className="ent-coluna">{action}</div>
        </div>
      </section>
    </div>
  );
}

/** The Turno logotype, light or dark by the theme. The picture carries the name. */
export function EntradaLogo({
  label,
  strip = false,
}: {
  label: string;
  strip?: boolean;
}) {
  return (
    <div className={strip ? "ent-logo ent-logo-faixa" : "ent-logo"}>
      <img alt={label} className="ent-l-claro" src={logoClaro} />
      <img alt={label} className="ent-l-escuro" src={logoEscuro} />
    </div>
  );
}

/**
 * The family of agents, animated (CEO, 13/12): the "familia-entrar" clip, cut out with alpha at the
 * Figma "Família" frame's 620×230 ratio. It plays once and rests on its calm last frame: its first
 * and last frames differ, so a loop would jump. The poster is the first frame, so swapping to the
 * video shows no change; the video fades in only once it is actually playing. Safari and the Mac
 * app read the HEVC-with-alpha file, the others the VP9 one. Reduced motion keeps the poster.
 */
function FamiliaAnimada() {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [still, setStill] = useState(false);

  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (reduce?.matches) {
      setStill(true);
      return;
    }
    const element = video.current;
    if (!element) return;
    let frame = 0;
    const onPlaying = () => {
      frame = requestAnimationFrame(() => setPlaying(true));
    };
    element.addEventListener("playing", onPlaying);
    element.play().catch(() => setStill(true));
    return () => {
      element.removeEventListener("playing", onPlaying);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className={`ent-familia-v2${playing ? " tocando" : ""}`}
    >
      <img
        alt=""
        className="ent-familia-poster"
        decoding="async"
        src={familiaPoster}
      />
      {still ? null : (
        <video
          className="ent-familia-video"
          muted
          playsInline
          preload="auto"
          ref={video}
        >
          <source src={familiaMov} type='video/quicktime; codecs="hvc1"' />
          <source src={familiaWebm} type="video/webm" />
        </video>
      )}
    </div>
  );
}

/**
 * The brand half from the Figma "Onboarding · 1 entrar" design: neutral surface, the official
 * cobalt-eyed Turno logotype, the animated family of agents, and their names underneath.
 */
export function EntradaMarca({
  label,
}: {
  title?: string;
  text?: string;
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <aside aria-label={label} className="ent-marca">
      <div className="ent-palco-v2">
        <EntradaLogo label={label} />
        <FamiliaAnimada />
        <p className="ent-familia-legenda">
          {t("{{names}} and {{last}}", {
            names: "Amélie, Joana, Turno, Frank",
            last: "François",
          })}
        </p>
      </div>
    </aside>
  );
}

const alert = (size: number) => (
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

/** What went wrong with the sign-in as a whole, calm and in words. */
export function EntradaNotice({ children }: { children: ReactNode }) {
  return (
    <div className="ent-aviso" role="alert">
      {alert(18)}
      <span>{children}</span>
    </div>
  );
}

/** What is wrong with one field, under it. */
export function EntradaFieldError({
  children,
  id,
}: {
  children: ReactNode;
  id?: string;
}) {
  return (
    <div className="ent-msg-erro" id={id} role="alert">
      {alert(14)}
      <span>{children}</span>
    </div>
  );
}

/** The spinner on a button that is working. */
export const entradaSpinner = (
  <span aria-hidden="true" className="ent-giro" data-spinner="" />
);

/** "ou" with a line on each side, optionally saying what the next block is. */
export function EntradaDivider({ children }: { children: ReactNode }) {
  return <div className="ent-divisor">{children}</div>;
}
