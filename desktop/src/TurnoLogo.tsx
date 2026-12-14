import logoClaro from "../../shared/entrada/logotipo-turno.svg";
import logoEscuro from "../../shared/entrada/logotipo-turno-escuro.svg";

/**
 * The Turno logotype ("turno•"), one picture whose dark version the system theme picks.
 *
 * The same mark the door and the preparation lead with (`entrada/Entrada.tsx`), so every screen
 * says which product it is without a second drawing of it. The picture carries the name: no orb,
 * which is OpenBot's.
 */
export function TurnoMark({
  className,
  height,
}: {
  className?: string;
  height: number;
}) {
  return (
    <picture className={className}>
      <source media="(prefers-color-scheme: dark)" srcSet={logoEscuro} />
      <img alt="Turno" height={height} src={logoClaro} style={{ height }} />
    </picture>
  );
}

/** Heading the screens that sign in and accept the license. */
export function TurnoLogo() {
  return <TurnoMark className="account-logo" height={32} />;
}
