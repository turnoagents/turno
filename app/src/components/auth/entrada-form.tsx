import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * The button and the field of the account screens, in the sign-in screen's own look (#376,
 * D18(b)).
 *
 * WHY NOT THE APP'S `Button`: the entrance shell resets every bare `button` inside it
 * (`:where(.ent) button` in `shared/entrada/entrada.css`), so the app's filled primary lost its
 * background and read as plain text — "Ir para entrar" with no box at all, in the first capture of
 * the invitation screen. Inside `.ent` the house control is `.ent-btn`, which is what Entrar uses.
 */
export function EntradaButton({
  children,
  primary = true,
  ...props
}: {
  children: ReactNode;
  /** The filled action: `.ent-btn.primario`. Without it, the outlined one. */
  primary?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className">) {
  return (
    <button
      className={`ent-btn ${primary ? "primario" : "contorno"}`}
      {...props}
    >
      {children}
    </button>
  );
}

/** A labelled field with the sign-in screen's box, as `PasswordSignIn` draws it. */
export function EntradaField({
  children,
  hint,
  htmlFor,
  label,
}: {
  children: ReactNode;
  /** A short line under the box, for a rule the field has to state. */
  hint?: ReactNode;
  htmlFor: string;
  label: string;
}) {
  return (
    <div className="ent-campo">
      <div className="ent-linha">
        <label htmlFor={htmlFor}>{label}</label>
      </div>
      <div className="ent-caixa">{children}</div>
      {hint ? <span className="ent-dica">{hint}</span> : null}
    </div>
  );
}
