import { approvalName } from "@openbot/shared/tool-name";
import i18n from "@/i18n";

/**
 * An approval's title in the interface's own language: the action and the app as separate pieces,
 * with the app's mark available beside them. An action the catalogue has not translated falls back
 * to "Action on {app}" rather than showing an English verb inside a Portuguese card; English keeps
 * its own words.
 */
export function approvalPresentation(action: {
  toolRef: string;
  scope: string;
}): {
  named: ReturnType<typeof approvalName>;
  action: string;
  app: string;
  title: string;
} {
  const named = approvalName(action);
  const app = named.app ? i18n.t(named.app) : "";
  const actionLabel =
    i18n.exists(named.action) || i18n.language.startsWith("en")
      ? i18n.t(named.action)
      : named.app
        ? i18n.t("Action on {{app}}", { app })
        : i18n.t(named.action);
  return {
    named,
    action: actionLabel,
    app,
    title: app ? `${actionLabel} · ${app}` : actionLabel,
  };
}
