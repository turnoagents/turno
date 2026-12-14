import { useTranslation } from "react-i18next";
import { Aviso } from "@/components/ui/aviso";
import { Button } from "@/components/ui/button";
import { useAiReadiness } from "@/lib/models/readiness";
import { cn } from "@/lib/utils";

/**
 * THE ONE SENTENCE FOR A DEPLOYMENT WITH NO AI (#560).
 *
 * The production test found a company with no account: the screen said its agents used the
 * company's AI, the picker said no model could run, and a message stayed unanswered. This notice
 * says the true thing and gives the way out, in the two voices the product needs: the administrator
 * who can add the company's account, and the member who can only ask and, when the administrator
 * allows it, add their own.
 *
 * `AiAccountPrompt` is the words and the button without queries, so the composer can draw it inside
 * a test. `AiAccountNotice` is the same thing reading the session and the model list once.
 */
export function AiAccountPrompt({
  admin,
  adminName,
  canAddPersonal,
  companyScope = true,
  className,
  variant = "section",
}: {
  admin: boolean;
  adminName: string | null;
  canAddPersonal: boolean;
  /** Whether the admin CTA targets the company pool; false in personal/solo (#437). */
  companyScope?: boolean;
  className?: string;
  variant?: "banner" | "composer" | "section";
}) {
  const { t } = useTranslation();
  const text = admin
    ? t(
        "Your agents don't work without an AI account. Connect one to get started.",
      )
    : adminName
      ? t(
          "Agents don't work without an AI account. Ask {{name}} to connect the company's, or add your own.",
          { name: adminName },
        )
      : t(
          "Agents don't work without an AI account. Ask an administrator to connect the company's, or add your own.",
        );
  const action = admin
    ? {
        href: companyScope
          ? "/settings/ai?add=company#empresa"
          : "/settings/ai?add=1",
        label: t("Add account"),
      }
    : { href: "/settings/ai?add=1", label: t("Add mine") };
  const canAct = admin || canAddPersonal;

  return (
    <Aviso
      className={cn(
        variant === "banner" &&
          // The notice lives inside the page panel (12 px corners), so it is a card inside it with
          // the panel's own 12 px inset and a smaller 10 px corner: flush against the panel's edge,
          // its 16 px corner sat on top of the panel's 12 px one (CEO, 13/12: "veja o problema de
          // design"). On a phone, a card inside the page margins (CEO, 11/12).
          "mx-4 mt-1 mb-2 w-auto shrink-0 rounded-[10px] px-3 py-2 text-[13px] leading-[18px] md:mx-3 md:mt-3 md:mb-1 md:items-center md:py-1.5 md:pr-2 md:pl-3.5 [&>div]:min-w-0 [&>div]:flex-1 [&>svg]:mt-px md:[&>svg]:mt-0",
        variant === "composer" && "rounded-2xl px-4 py-3",
        className,
      )}
      data-slot="ai-account-notice"
      role="status"
      tone="attention"
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
        <span className="min-w-0 text-pretty">{text}</span>
        {canAct ? (
          <Button
            render={<a href={action.href} />}
            size={variant === "banner" ? "xs" : "sm"}
            variant="outline"
          >
            {action.label}
          </Button>
        ) : null}
      </div>
    </Aviso>
  );
}

/** The same notice, for the frame and the composer, reading the one readiness answer. */
export function AiAccountNotice({
  className,
  variant = "section",
}: {
  className?: string;
  variant?: "banner" | "composer" | "section";
}) {
  const readiness = useAiReadiness();
  if (!readiness.known || !readiness.missing) return null;
  return (
    <AiAccountPrompt
      admin={readiness.admin}
      adminName={readiness.adminName}
      canAddPersonal={readiness.canAddPersonal}
      companyScope={readiness.companyScope}
      className={className}
      variant={variant}
    />
  );
}
