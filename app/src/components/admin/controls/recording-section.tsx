import { IconClock, IconSend, IconTerminal2 } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { actionRecordsQueryOptions } from "@/lib/enterprise/queries";
import { ControlsSection } from "./controls-section";

/** Admin, Audit: Action Recording, its recent commands, and the OpenTelemetry export. */
export function RecordingSection() {
  const { t } = useTranslation();
  return (
    <ControlsSection
      description={
        <>
          {t(
            "Stream audit events and agent actions to your OpenTelemetry collector or SIEM when this is configured.",
          )}
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-primary underline-offset-2 hover:underline">
              {t("See how to configure")}
            </summary>
            <p className="mt-2 text-muted-foreground">
              {t("This is set in the server environment as")}{" "}
              <code className="rounded bg-muted px-1 font-mono">
                OTEL_EXPORTER_OTLP_ENDPOINT
              </code>
              .
            </p>
          </details>
        </>
      }
      title={t("Recording and export")}
    >
      {({ data, setSetting, saving }) => (
        <>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconClock />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Action Recording")}</ItemTitle>
                <ItemDescription>
                  {data.settings.actionRecording
                    ? t(
                        "Shell commands agents run are recorded with secrets removed, and kept {{days}} days.",
                        { days: data.actionRecordRetentionDays },
                      )
                    : t("Off. Commands show in Audit only.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t("Action Recording")}
                  checked={data.settings.actionRecording}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setSetting("actionRecording", checked)
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconSend />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("OpenTelemetry export")}</ItemTitle>
                <ItemDescription>
                  {data.otel.configured
                    ? t("Exporting over OTLP/HTTP.")
                    : t("Not set up. An administrator can configure it.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {data.otel.configured ? t("On") : t("Off")}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
          {data.settings.actionRecording ? <RecordedActions /> : null}
        </>
      )}
    </ControlsSection>
  );
}

function RecordedActions() {
  const { t } = useTranslation();
  const actions = useQuery(actionRecordsQueryOptions());
  if (actions.isPending) return null;
  if (actions.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {t("Couldn't load recorded actions. Reload the page.")}
      </p>
    );
  if (actions.data.length === 0)
    return (
      <PageEmpty icon={IconTerminal2} title={t("No commands recorded yet")} />
    );
  return (
    <PageRows>
      {actions.data.map((action, index) => (
        <div key={action.id}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            <ItemContent>
              <ItemTitle className="font-mono text-xs">
                {action.command}
              </ItemTitle>
              <ItemDescription>
                {action.surface === "local"
                  ? t("Member's machine")
                  : t("Agent {{id}}", { id: action.botId ?? "?" })}{" "}
                · {action.outcome} ·{" "}
                {new Date(action.createdAt).toLocaleString()}
              </ItemDescription>
            </ItemContent>
          </Item>
        </div>
      ))}
    </PageRows>
  );
}
