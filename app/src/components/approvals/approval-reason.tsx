import { useTranslation } from "react-i18next";

/**
 * Why the gate is asking, in the verdict's own words (#625).
 *
 * The sentence comes from the server (`reason`), never assembled here: it names the folder, the
 * rule or the reviewer that stopped the action, and only the server knows which one it was. The
 * label stays beside it on a wide card and wraps under it on a narrow one, as the Figma draws both.
 */
const EXTERNAL_ORIGIN_REASON =
  /^Request from outside \((.+)\)\. Check before allowing\.$/;

export function ApprovalReason({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const externalMatch = EXTERNAL_ORIGIN_REASON.exec(text);
  const translated = externalMatch
    ? t("Request from outside ({{channel}}). Check before allowing.", {
        channel: externalMatch[1],
      })
    : t(text);
  return (
    <p
      className={`text-pretty text-(--text-muted) text-xs leading-[18px] ${className ?? ""}`}
      data-slot="approval-reason"
    >
      <span className="font-medium">{t("Asking because:")}</span> {translated}
    </p>
  );
}
