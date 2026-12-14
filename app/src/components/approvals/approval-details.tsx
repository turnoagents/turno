import { describeCron } from "@openbot/shared/cron-words";
import { approvalDetails } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { scheduleText } from "@/lib/routines/form";
import { cn } from "@/lib/utils";

/**
 * What an approval would do, as labelled lines: "Text: hello", "Vehicle: Hatch compacto 2021".
 *
 * `approvalDetails` already strips the handles the model cites and keeps what a person is being
 * asked to allow. A vertical's own target can carry a fact its arguments do not — the demo
 * follow-up names the vehicle the lead asked about — so that one is added here, where both the
 * conversation's card and the Bot page's waiting row read the same lines.
 */
function targetDetails(action: {
  toolRef: string;
  target: unknown;
}): { label: string; value: string }[] {
  if (action.toolRef !== "revenda/register_followup") return [];
  const target =
    action.target &&
    typeof action.target === "object" &&
    !Array.isArray(action.target)
      ? (action.target as { leadName?: unknown; vehicle?: unknown })
      : {};
  const text = (value: unknown) =>
    typeof value === "string" ? value.trim() : "";
  // The title used to end "… on Ana Ribeiro"; it now names the action and the app, so who the
  // follow-up is for is its own line, ahead of what was asked about.
  const lead = text(target.leadName);
  const vehicle = text(target.vehicle);
  return [
    ...(lead ? [{ label: "Lead", value: lead }] : []),
    ...(vehicle ? [{ label: "Vehicle", value: vehicle }] : []),
  ];
}

/** A tool that creates or changes a routine, whatever namespace it was called through. */
const ROUTINE_TOOL = /(?:^|[/_])(?:create|update)_routine$/;

type Detail = { label: string; value: string };

/**
 * Values that are an address and must not break inside the word in a narrow card. A single-line
 * address is shown whole where it fits and cut with an ellipsis where it does not, with the whole
 * value on the element's title; a message body keeps wrapping normally.
 */
const EMAIL_DETAILS = new Set(["To", "Cc", "Bcc"]);

/**
 * The order a person reads an approval in: who it goes to, what it says, and what it runs. Unknown
 * labels keep their place after these, so a routine or a vertical's own rows do not move.
 */
const DETAIL_ORDER: Record<string, number> = {
  To: 0,
  Cc: 1,
  Bcc: 2,
  Subject: 3,
  Message: 4,
  Command: 5,
  Folder: 6,
  default: 50,
};

/**
 * A routine an approval would create, in the words the Routines page uses (CEO, 15/11).
 *
 * The generic lines read the raw arguments: a cron ("0 9 * * 1"), an IANA zone and, for a routine a
 * team leader hands to a member, the member's Bot ID — none of which tells a person anything. This
 * names the routine, says what it does, WHO RUNS IT (the member, or the Bot asking when there is no
 * member) by the name the person knows, and when, as a sentence.
 */
export function routineDetails(
  args: Record<string, unknown>,
  askingBotId: string | undefined,
  nameOf: (id: string) => string | undefined,
): Detail[] {
  const text = (key: string) =>
    typeof args[key] === "string" ? (args[key] as string).trim() : "";
  const rows: Detail[] = [];
  if (text("title")) rows.push({ label: "Title", value: text("title") });
  if (text("instruction"))
    rows.push({ label: "Instruction", value: text("instruction") });
  const runner = text("assigneeBotId") || askingBotId || "";
  const runnerName = runner ? nameOf(runner) : undefined;
  if (runnerName) rows.push({ label: "Responsible", value: runnerName });
  if (text("cron")) {
    const when = scheduleText(describeCron(text("cron")));
    const zone = text("timezone");
    rows.push({
      label: "When",
      value: zone ? `${when} (${zone.replaceAll("_", " ")})` : when,
    });
  }
  return rows;
}

export function ApprovalDetails({
  action,
  className,
}: {
  action: {
    toolRef: string;
    scope: string;
    args: unknown;
    target: unknown;
    botId?: string;
  };
  className?: string;
}) {
  const { t } = useTranslation();
  const routine =
    ROUTINE_TOOL.test(action.toolRef) &&
    action.args !== null &&
    typeof action.args === "object" &&
    !Array.isArray(action.args);
  const agents = useQuery({ ...agentListQueryOptions(), enabled: routine });
  const nameOf = (id: string) =>
    agents.data?.find((agent) => agent.id === id)?.name;
  const details = routine
    ? routineDetails(
        action.args as Record<string, unknown>,
        action.botId,
        nameOf,
      )
    : [...approvalDetails(action.args, action), ...targetDetails(action)];
  details.sort(
    (left, right) =>
      (DETAIL_ORDER[left.label] ?? DETAIL_ORDER.default) -
      (DETAIL_ORDER[right.label] ?? DETAIL_ORDER.default),
  );
  if (details.length === 0) return null;
  return (
    <dl
      aria-label={t("What it would send")}
      className={cn(
        "max-h-52 space-y-1 overflow-auto rounded bg-muted p-3 text-xs",
        className,
      )}
    >
      {details.map((detail) => (
        <div key={detail.label}>
          <dt className="font-medium">{t(detail.label)}</dt>
          <dd
            className={cn(
              "min-w-0 text-muted-foreground",
              EMAIL_DETAILS.has(detail.label)
                ? "truncate"
                : "whitespace-pre-wrap break-words",
            )}
            title={EMAIL_DETAILS.has(detail.label) ? detail.value : undefined}
          >
            {detail.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
