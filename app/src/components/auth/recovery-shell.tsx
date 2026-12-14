import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  EntradaLogo,
  EntradaMarca,
  EntradaShell,
} from "@/components/auth/entrada";
import { appConfig } from "@/lib/generated/application-config";

/**
 * The public account screens — invitation, password reset, forgot password — wear the same shell
 * as the sign-in screen (#376, D18(b)).
 *
 * THEY USED TO WEAR A DIFFERENT ONE: a small card centred in the window, with the ring face above
 * it. Somebody who followed an invitation went from the split hero of "Entrar" to that card in the
 * middle of the same flow, which reads as a different product. The action column is the one Entrar
 * uses, so the title, the sentence and the fields land in the same place, and the brand half is
 * the same drawing.
 *
 * The screen's own name is the page's heading, so each route keeps one `h1`.
 */
export function RecoveryShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  return (
    <EntradaShell
      action={
        <>
          <EntradaLogo label={product} />
          <h1>{title}</h1>
          <p className="ent-sub">{description}</p>
          <div className="ent-bloco">{children}</div>
        </>
      }
      marca={
        <EntradaMarca
          label={product}
          text={t("Delegate, approve and follow everything in one place.")}
          title={t("A team of agents that works with you.")}
        />
      }
    />
  );
}
