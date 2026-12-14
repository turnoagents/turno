import { IconWorld, IconWorldOff } from "@tabler/icons-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DescribeField } from "@/components/boundaries/describe-rule";
import { ReadingStatus } from "@/components/boundaries/rule-reading";
import { PageRows } from "@/components/layout/page-shell";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { useBotNames } from "@/lib/agents/bot-names";
import {
  type NetworkAllowlistTranslation,
  translateNetworkAllowlist,
} from "@/lib/enterprise/network-allowlist";
import {
  type NetworkCandidate,
  type NetworkReplayHost,
  type NetworkReplayReport,
  networkReplayQueryOptions,
} from "@/lib/enterprise/queries";

/** What came back for one description, kept beside the words it came from. */
export type WrittenAllowlist = NetworkAllowlistTranslation & { text: string };

/**
 * "Describe the allowlist": a sentence in, allowlist entries out, written by the deployment's own
 * model. `onWritten` hands them to the dialog, which puts them in the Allowlist field where the admin
 * reads them, edits them if they want, and saves them themselves.
 */
export function DescribeAllowlist({
  onWritten,
}: {
  onWritten: (written: WrittenAllowlist) => void;
}) {
  const { t } = useTranslation();
  return (
    <DescribeField
      action={t("Write list")}
      description={t(
        "Say in a sentence where agents may connect, and your model writes the list. A second reading that never sees your words says what becomes reachable.",
      )}
      id="network-description-english"
      label={t("Describe the allowlist")}
      placeholder={t("Only Salesforce and Google Workspace")}
      write={async (described) => {
        const translation = await translateNetworkAllowlist(described);
        onWritten({ ...translation, text: described });
        return null;
      }}
    />
  );
}

/**
 * Beside a list the model wrote: whether every entry is valid, and what becomes reachable, read back
 * from the entries alone. Once the admin edits the list, the screen says the reading is about the
 * written list and not their edit.
 */
export function AllowlistReading({
  written,
  edited,
}: {
  written: WrittenAllowlist;
  edited: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ReadingStatus
      check={written.check}
      edited={
        edited
          ? t(
              "You've changed the list since it was written. The check and the reading above are for the written list, not your edit.",
            )
          : null
      }
      explanation={written.explanation}
      failed={t("Some entries aren't valid, so OpenBot won't save the list.")}
      heading={t("What becomes reachable")}
      passed={t("Every entry is valid. Agent computers can enforce this list.")}
      points={written.reachable}
      warning={written.warning}
    />
  );
}

/** How long the list rests before it is replayed, so typing is not a request per keystroke. */
const PREVIEW_DELAY_MS = 400;

/**
 * What the list in the dialog would change, over recent page visits: each visit judged again by the
 * computer's own network check, under this list and under the policy in force. Asked only once the
 * list differs from the one in force, and again as it is edited.
 */
export function AllowlistPreview({
  candidate,
}: {
  /** The policy as the dialog holds it, or null when there is nothing to compare yet. */
  candidate: NetworkCandidate | null;
}) {
  const { t } = useTranslation();
  // Settled by its contents, so a new object holding the same list is not a new replay.
  const key = candidate ? JSON.stringify(candidate) : null;
  const [settledKey, setSettledKey] = useState(key);
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  const settled = settledKey
    ? (JSON.parse(settledKey) as NetworkCandidate)
    : null;
  const preview = useQuery({
    ...networkReplayQueryOptions(
      settled ?? {
        scopeKind: "organization",
        scopeId: "",
        mode: "allow_all",
        rules: [],
        locked: false,
      },
    ),
    enabled: settled !== null,
    // The last answer stays up while the next loads, so the list does not blink between edits.
    placeholderData: keepPreviousData,
  });

  if (!settled || preview.isPending) return null;
  /*
   * A fieldset laid out as a field, not a Field: a Field holding the host rows' horizontal separators
   * balances its descriptions, which squeezed the headline and the honest line to half the dialog.
   */
  return (
    <fieldset
      aria-labelledby="network-preview"
      aria-live="polite"
      className="flex w-full min-w-0 flex-col gap-2 *:w-full"
    >
      <FieldLabel id="network-preview">{t("On recent page visits")}</FieldLabel>
      {preview.error ? (
        <p className="text-destructive text-sm" role="alert">
          {preview.error.message}
        </p>
      ) : (
        <ReplayAnswer report={preview.data} />
      )}
      <FieldDescription>
        {t(
          "Only page visits are recorded. Connections an agent's computer makes in other ways, such as from its shell or a page's own requests, aren't recorded, so they aren't counted here.",
        )}
      </FieldDescription>
    </fieldset>
  );
}

function ReplayAnswer({ report }: { report: NetworkReplayReport }) {
  const { t } = useTranslation();
  if (report.scanned === 0)
    return (
      <FieldDescription>
        {t(
          "No page visits recorded yet. You'll see what this list blocks once agents have opened pages.",
        )}
      </FieldDescription>
    );
  if (report.covered === 0)
    return (
      <FieldDescription>
        {t(
          "None of the last {{count}} page visits were by agents this policy applies to.",
          { count: report.scanned },
        )}
      </FieldDescription>
    );
  const blocked = report.hosts.filter((host) => host.change === "block");
  const allowed = report.hosts.filter((host) => host.change === "allow");
  return (
    <div className="flex flex-col gap-3">
      <FieldDescription>{replayWords(report)}</FieldDescription>
      {report.hosts.length > 0 ? (
        <div>
          <HostRows hosts={[...blocked, ...allowed]} />
          {report.sites > report.hosts.length ? (
            <p className="mt-2 text-muted-foreground text-xs">
              {t(
                "Showing the {{shown}} sites with the most visits, of {{total}}.",
                {
                  shown: report.hosts.length,
                  total: report.sites,
                },
              )}
            </p>
          ) : null}
        </div>
      ) : null}
      {report.undecided > 0 ? (
        <FieldDescription>
          {report.undecided === 1
            ? t("1 visit went to a site only an IP range could allow.")
            : t(
                "{{count}} visits went to sites only an IP range could allow.",
                { count: report.undecided },
              )}{" "}
          {t(
            "The computer decides those by address when it connects, so they aren't counted.",
          )}
        </FieldDescription>
      ) : null}
    </div>
  );
}

function visits(count: number): string {
  return count === 1
    ? i18n.t("1 visit")
    : i18n.t("{{count}} visits", { count });
}

/** The headline: of the visits this policy covers, what it would block and let through. */
function replayWords(report: NetworkReplayReport): string {
  const of = i18n.t(
    "Of the last {{visits}} by agents this policy applies to,",
    {
      visits: visits(report.covered),
    },
  );
  if (report.wouldBlock === 0 && report.wouldAllow === 0)
    return i18n.t(
      "{{of}} this list changes none. It may still block pages agents haven't opened yet.",
      { of },
    );
  const block =
    report.wouldBlock > 0
      ? i18n.t(
          report.wouldBlock === 1
            ? "would block {{count}} that is allowed today"
            : "would block {{count}} that are allowed today",
          { count: report.wouldBlock },
        )
      : null;
  const allow =
    report.wouldAllow > 0
      ? i18n.t(
          report.wouldAllow === 1
            ? "would allow {{count}} that is blocked today"
            : "would allow {{count}} that are blocked today",
          { count: report.wouldAllow },
        )
      : null;
  const changes =
    block && allow
      ? i18n.t("{{block}} and {{allow}}", { block, allow })
      : (block ?? allow);
  return i18n.t("{{of}} this list {{changes}}.", { of, changes });
}

const WHEN = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

/** One row per site, the verdict on the right in the Decision column's colours. */
function HostRows({ hosts }: { hosts: NetworkReplayHost[] }) {
  const { t } = useTranslation();
  const nameFor = useBotNames();
  return (
    <PageRows>
      {hosts.map((host, index) => {
        const block = host.change === "block";
        const [first, ...others] = host.bots.map(nameFor);
        const bots =
          others.length === 0
            ? first
            : others.length === 1
              ? t("{{name}} and 1 more agent", { name: first })
              : t("{{name}} and {{count}} more agents", {
                  name: first,
                  count: others.length,
                });
        return (
          <div key={`${host.change} ${host.host}`}>
            <Item size="sm">
              <ItemMedia
                aria-label={block ? t("Would block") : t("Would allow")}
                className="translate-y-0.5 self-start"
                role="img"
                variant="icon"
              >
                {block ? <IconWorldOff /> : <IconWorld />}
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="break-all">{host.host}</ItemTitle>
                <ItemDescription>
                  {bots
                    ? t("{{visits}} by {{bots}} · last on {{date}}", {
                        visits: visits(host.visits),
                        bots,
                        date: WHEN.format(new Date(host.lastVisit)),
                      })
                    : t("{{visits}} · last on {{date}}", {
                        visits: visits(host.visits),
                        date: WHEN.format(new Date(host.lastVisit)),
                      })}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="self-start">
                <span
                  className={
                    block
                      ? "font-medium text-destructive text-sm"
                      : "font-medium text-emerald-600 text-sm dark:text-emerald-400"
                  }
                >
                  {block ? t("Would block") : t("Would allow")}
                </span>
              </ItemActions>
            </Item>
            {index !== hosts.length - 1 && <Separator />}
          </div>
        );
      })}
    </PageRows>
  );
}
