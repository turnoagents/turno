import {
  EMPTY_WHAT_IF_ACTION,
  type WhatIfAction,
} from "@openbot/shared/what-if";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { WhatIfPanel } from "@/components/admin/what-if-panel";
import { SettingsPage } from "@/components/settings/settings-page";

/**
 * `action` is an action to start from, as JSON: what "Try a change" on an Audit row's "Why did this
 * happen?" hands over, so the admin can change one thing and check again.
 */
export const Route = createFileRoute("/_authed/admin/what-if")({
  validateSearch: z.object({ action: z.string().optional() }),
  component: WhatIfPage,
});

/** An action handed over in the address, or none. Only the action's own fields are read. */
function actionFrom(raw: string | undefined): WhatIfAction | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const action = { ...EMPTY_WHAT_IF_ACTION };
    for (const key of Object.keys(action) as (keyof WhatIfAction)[])
      if (typeof parsed[key] === "string")
        (action as Record<string, string>)[key] = parsed[key] as string;
    return action;
  } catch {
    return null;
  }
}

function WhatIfPage() {
  const { t } = useTranslation();
  const search = Route.useSearch();
  return (
    <SettingsPage
      description={t(
        "Ask what Turno would do if an agent took an action. Every control answers in the order Turno checks them, and you see which one decides.",
      )}
      title={t("What would happen")}
    >
      <WhatIfPanel
        initialAction={actionFrom(search.action) ?? EMPTY_WHAT_IF_ACTION}
      />
    </SettingsPage>
  );
}
