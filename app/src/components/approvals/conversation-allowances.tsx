import { approvalParts, approvalPhrase } from "@openbot/shared/tool-name";
import { IconCircleCheck, IconX } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import {
  type ActionKind,
  approvalInboxOptions,
  type ConversationGrant,
  isReviewerGrant,
  revokeConversationGrantMutationOptions,
} from "@/lib/approvals";
import { hostAccessQueryOptions } from "@/lib/computers/host-access";
import { useHiddenAllowances } from "@/lib/hidden-allowances";
import { queryClient } from "@/query-client";

/** A kind of action, as the start of a sentence about where it is allowed. */
const KIND_WORDS: Record<ActionKind, string> = {
  deleting: "Deleting",
  sending: "Sending to other people",
  sharing: "Sharing",
  publishing: "Posting",
  payments: "Paying",
  credentials: "Changing sign-in details",
  security_settings: "Changing security settings",
};

/**
 * The short action word of a reviewer answer. The panel's row is one line wide (#627 r3), so
 * "Sending to other people" would cut the phrase at the ×; the card's longer words stay where the
 * card has room for them.
 */
const REVIEWER_KIND_WORDS: Record<ActionKind, string> = {
  deleting: "Deleting",
  sending: "Sending",
  sharing: "Sharing",
  publishing: "Posting",
  payments: "Paying",
  credentials: "Sign-in",
  security_settings: "Security",
};

/**
 * What a conversation answer allows, as its line says it. An app's tool by its name, "Send message
 * on Slack". A step on a website covers that kind of step there, whichever button it presses, so it
 * says the kind: "Sending to other people on chat.example.com". A plain "Click on …" would read as
 * every click.
 */
function allowedWords(
  grant: ConversationGrant,
  t: TFunction,
  folders: ReadonlyMap<string, string>,
): string {
  /*
   * #627 r3: the reviewer's answer is about a kind of action, not a tool. Its line names the kind;
   * a ready label from the server wins, and one that already carries the prefix is not prefixed
   * twice.
   */
  if (isReviewerGrant(grant)) {
    const label = grant.label
      ? t(grant.label, { defaultValue: grant.label })
      : grant.kind
        ? t(REVIEWER_KIND_WORDS[grant.kind])
        : t("An action");
    if (/^(Checked by the reviewer|Conferido pelo revisor)/i.test(label))
      return label;
    return t("Checked by the reviewer: {{action}}", { action: label });
  }
  /*
   * A folder answer names the folder, not its grant id (#625). The scope is the id the host guard
   * uses; the name the person gave that folder is in the computer's own list, and the Figma says
   * "Run commands in turno-b14-teste", never "on host-grant-…".
   */
  if (grant.toolRef.startsWith("host/")) {
    const folder = folders.get(grant.scope) ?? grant.scope;
    if (grant.toolRef.endsWith("run_command"))
      return t("Run commands in {{folder}}", { folder });
    if (grant.toolRef.endsWith("read_file"))
      return t("Read {{folder}}", { folder });
    if (grant.toolRef.endsWith("write_file"))
      return t("Write files in {{folder}}", { folder });
  }
  if (grant.toolRef.startsWith("computer_") && grant.kind)
    return t("{{action}} on {{place}}", {
      action: t(KIND_WORDS[grant.kind]),
      place: grant.scope,
    });
  /*
   * #696: an app's tool is two translated parts, the action and the app, joined by a template.
   * Translating the assembled sentence would make every new app/verb pair a new catalogue entry;
   * the agent's own action words ("Send message", "Send email") already exist in pt-BR.
   */
  if (
    grant.toolRef.includes("/") &&
    !grant.toolRef.startsWith("host/") &&
    !grant.toolRef.startsWith("computer_")
  ) {
    const { action, place, joiner } = approvalParts(grant);
    const verb = action.charAt(0).toUpperCase() + action.slice(1);
    /*
     * A VERB THE CATALOGUE DOES NOT KNOW IS NOT HALF-TRANSLATED. `appToolName` names any vendor's
     * tool, so GITHUB_CREATE_ISSUE becomes "Create issue"; there is no pt-BR key for that, and
     * "Create issue no GitHub" is worse than the English sentence it already is. The whole phrase
     * falls back, untranslated, until the verb has an entry.
     */
    if (i18n.getResource("pt-BR", "translation", verb) === undefined) {
      const phrase = approvalPhrase(grant);
      const sentence = phrase.charAt(0).toUpperCase() + phrase.slice(1);
      return t(sentence, { defaultValue: sentence });
    }
    const actionLabel = t(verb);
    const placeLabel = t(place);
    if (joiner === "in")
      return t("{{action}} in {{app}}", {
        action: actionLabel,
        app: placeLabel,
      });
    if (joiner === "on")
      return t("{{action}} on {{app}}", {
        action: actionLabel,
        app: placeLabel,
      });
  }
  const phrase = approvalPhrase(grant);
  const sentence = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  return t(sentence, { defaultValue: sentence });
}

/** What the one quiet line says for the lines the person hid. Short enough for a phone. */
function hiddenWords(
  t: TFunction,
  count: number,
  othersShown: boolean,
): string {
  if (count === 1)
    return othersShown
      ? t("1 more action is allowed here.")
      : t("1 action is allowed here.");
  return othersShown
    ? t("{{count}} more actions are allowed here.", { count })
    : t("{{count}} actions are allowed here.", { count });
}

/**
 * What the person allowed for this conversation, above its composer: one line per action, each with
 * Turn off. Read from the same inbox the approval cards are, so a card answered with "Allow for this
 * conversation" shows its line here as soon as the inbox is read again.
 *
 * Turned off, the next such action in this conversation asks again. Nothing at all when nothing is
 * allowed here.
 */
export function ConversationAllowances({
  threadId,
  empty,
  compact = false,
}: {
  threadId: string;
  /** Drawn when nothing is allowed here; without it the section is simply absent. */
  empty?: ReactNode;
  /** The shield's panel (#625): one quiet line per answer, with × to turn it off. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const inbox = useQuery(approvalInboxOptions());
  const revoke = useMutation(
    revokeConversationGrantMutationOptions(queryClient),
  );
  const toolGrants = (inbox.data?.conversationGrants ?? []).filter(
    (grant) => grant.threadId === threadId,
  );
  /*
   * A server that lists the reviewer's answers apart (#627 r3) is folded into the same list, so the
   * panel draws one "Permitido nesta conversa" whatever shape the answer arrives in.
   */
  const reviewerGrants = (inbox.data?.reviewerGrants ?? [])
    .filter((grant) => grant.threadId === threadId)
    .map(
      (grant): ConversationGrant => ({
        id: grant.id,
        threadId: grant.threadId,
        botId: grant.botId,
        toolRef: "reviewer",
        effect: "*",
        scope: "*",
        ...(grant.kind ? { kind: grant.kind } : {}),
        ...(grant.label ? { label: grant.label } : {}),
        source: "reviewer",
        createdAt: grant.createdAt ?? "",
      }),
    );
  const grants = [...toolGrants, ...reviewerGrants];
  const { hidden, hide, show } = useHiddenAllowances(
    grants.map((grant) => grant.id),
  );
  const shown = grants.filter((grant) => !hidden.has(grant.id));
  const hostAccess = useQuery({
    ...hostAccessQueryOptions(),
    enabled: grants.some((grant) => grant.toolRef.startsWith("host/")),
    refetchInterval: false,
  });
  const folders = new Map(
    (hostAccess.data?.grants ?? []).map((grant) => [
      grant.id,
      grant.displayName,
    ]),
  );
  if (grants.length === 0) return empty ? empty : null;
  if (compact)
    return (
      <div className="flex flex-col gap-0.5">
        {shown.map((grant) => {
          const action = allowedWords(grant, t, folders);
          return (
            <div
              className="flex min-w-0 items-center gap-2 text-[13px] leading-[19px]"
              key={grant.id}
            >
              <span className="min-w-0 flex-1 truncate text-foreground">
                {action}
              </span>
              <button
                aria-label={t("Turn off: {{action}}", { action })}
                className="shrink-0 rounded-sm text-muted-foreground text-xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-60"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(grant.id)}
                type="button"
              >
                {t("Turn off")}
              </button>
              <button
                aria-label={t("Hide: {{action}}", { action })}
                className="grid size-4 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                onClick={() => hide(grant.id)}
                title={t("Hide. It stays allowed.")}
                type="button"
              >
                <IconX aria-hidden="true" className="size-3.5" stroke={1.5} />
              </button>
            </div>
          );
        })}
        {hidden.size > 0 ? (
          <div className="flex min-w-0 items-center gap-2 text-[13px] leading-[19px]">
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {hiddenWords(t, hidden.size, shown.length > 0)}
            </span>
            <button
              aria-label={
                hidden.size === 1
                  ? t("Show the hidden action")
                  : t("Show the {{count}} hidden actions", {
                      count: hidden.size,
                    })
              }
              className="shrink-0 rounded-sm text-muted-foreground text-xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--border-focus)"
              onClick={() => show([...hidden])}
              type="button"
            >
              {t("Show")}
            </button>
          </div>
        ) : null}
        {revoke.error ? (
          <p className="text-destructive text-xs" role="alert">
            {revoke.error.message}
          </p>
        ) : null}
      </div>
    );
  return (
    <section
      aria-label={t("Allowed in this conversation")}
      className="flex flex-col gap-1 pb-2"
    >
      {shown.map((grant) => {
        const action = allowedWords(grant, t, folders);
        return (
          <div
            className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-sm"
            key={grant.id}
          >
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            {isReviewerGrant(grant) ? (
              <p className="min-w-0 flex-1 truncate font-medium text-foreground">
                {action}
              </p>
            ) : (
              <p className="min-w-0 flex-1 truncate text-muted-foreground">
                <Trans
                  components={{
                    b: <span className="font-medium text-foreground" />,
                  }}
                  i18nKey="<b>{{action}}</b> is allowed in this conversation."
                  values={{ action }}
                />
              </p>
            )}
            <Button
              aria-label={t("Turn off: {{action}}", { action })}
              className="shrink-0"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(grant.id)}
              size="xs"
              variant="ghost"
            >
              {t("Turn off")}
            </Button>
            <Button
              aria-label={t("Hide: {{action}}", { action })}
              className="shrink-0"
              onClick={() => hide(grant.id)}
              size="icon-xs"
              title={t("Hide. It stays allowed.")}
              variant="ghost"
            >
              <IconX />
            </Button>
          </div>
        );
      })}
      {hidden.size > 0 ? (
        // The way back to Turn off for a hidden line: one line for all of them, drawn as the lines
        // are but with no box, so it reads as quieter than they do.
        <div className="flex min-w-0 items-center gap-2 rounded-lg border border-transparent py-1 pr-1 pl-2.5 text-sm">
          <IconCircleCheck
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <p className="min-w-0 flex-1 truncate text-muted-foreground">
            {hiddenWords(t, hidden.size, shown.length > 0)}
          </p>
          <Button
            aria-label={
              hidden.size === 1
                ? t("Show the hidden action")
                : t("Show the {{count}} hidden actions", {
                    count: hidden.size,
                  })
            }
            className="shrink-0"
            onClick={() => show([...hidden])}
            size="xs"
            variant="ghost"
          >
            {t("Show")}
          </Button>
        </div>
      ) : null}
      {revoke.error ? (
        <p className="text-destructive text-sm" role="alert">
          {revoke.error.message}
        </p>
      ) : null}
    </section>
  );
}
