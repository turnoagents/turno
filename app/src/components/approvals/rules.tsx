import { approvalName, ruleTitle } from "@openbot/shared/tool-name";
import {
  IconChevronRight,
  IconCreditCardOff,
  IconFolder,
  IconPlus,
  IconShieldCheck,
  IconTrash,
} from "@tabler/icons-react";
import { type UseMutationResult, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApprovalMark } from "@/components/approvals/approval-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import {
  type ApprovalRuleInput,
  type ApprovalRuleRow,
  BEHAVIOUR_LABELS,
  type HostCommandPolicy,
  RULE_BEHAVIOUR_LABELS,
  type RuleBehaviour,
} from "@/lib/approvals";
import { hostAccessQueryOptions } from "@/lib/computers/host-access";

/**
 * The tool pattern the rule form shows as its example. It has to match real tool names, which start
 * with the app as OpenBot lists it (`composio-gmail/GMAIL_SEND_EMAIL`): the earlier example,
 * `mcp/gmail/*`, matched no tool at all, so a rule typed from it never applied.
 */
export const TOOL_PATTERN_EXAMPLE = "composio-gmail/*";

/** A rule saved from a folder's card is on the id OpenBot gave that folder (`host-access/broker.ts`). */
const FOLDER_GRANT = "host-grant-";

export const HOST_LABELS: Record<HostCommandPolicy, string> = {
  ask: "Ask every time",
  allow: "Always allow",
  never: "Never",
};

/**
 * One value from a fixed set of labelled choices: a rule's behaviour, or how commands on a computer
 * are handled. The keys of `labels` are the values, in the order they are offered.
 */
export function LabelSelect<T extends string>({
  id,
  label,
  labels,
  value,
  disabled,
  onChange,
}: {
  id?: string;
  /** The trigger's accessible name, where no visible label names it. */
  label?: string;
  labels: Record<T, string>;
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next as T);
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} id={id}>
        <SelectValue>{labels[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(labels) as T[]).map((key) => (
          <SelectItem key={key} value={key}>
            {labels[key]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * A rule's title in the person's language. `ruleTitle` composes it from the tool and the place
 * ("Any action on Gmail", "Click on the button"), so the two shapes are translated around it and
 * the action itself goes through the catalog.
 */
export function ruleTitleInWords(title: string, t: TFunction): string {
  const known = t(title);
  if (known !== title) return known;
  const on = /^(.*) on (.+)$/.exec(title);
  if (on) {
    return t("{{action}} on {{place}}", {
      action: t(on[1] ?? ""),
      place: on[2],
      defaultValue: title,
    });
  }
  return title;
}

/**
 * Whether a rule is about paying: the design's "never pay without approval" team rule (#595).
 * The rule model has no kind, so the tool and the target are what name the subject.
 */
export function looksLikePayment(rule: {
  toolRef: string;
  scope: string;
}): boolean {
  const payment =
    /(?:^|[^a-z])(pay|payment|payments|stripe|checkout|billing)(?:[^a-z]|$)/i;
  return payment.test(rule.toolRef) || payment.test(rule.scope);
}

/** The short effect words of the row's subtitle: "Gmail · write", "folder · read". */
function effectWord(effect: string, t: TFunction): string | null {
  if (effect === "read") return t("read");
  if (effect === "write") return t("write");
  if (effect === "destructive") return t("deletion");
  if (effect === "delegate") return t("hand-off");
  return null;
}

/** The middle part of the subtitle: the app, the folder, the site or the computer. */
function ruleKind(
  rule: ApprovalRuleRow,
  t: TFunction,
  folderName?: string,
): string {
  if (rule.scope.startsWith(FOLDER_GRANT))
    return folderName
      ? t("folder").toLocaleLowerCase()
      : t("folder that's no longer shared");
  if (looksLikePayment(rule)) return t("payments");
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  const app = slash > 0 ? ref.slice(0, slash) : "";
  if (app && app !== "host" && app !== "computer" && !app.includes("*")) {
    return approvalName({ toolRef: rule.toolRef, scope: app }).app ?? t("app");
  }
  if (rule.scope !== "*" && !rule.scope.startsWith(FOLDER_GRANT))
    return rule.scope;
  if (
    app === "host" ||
    app === "computer" ||
    ref.startsWith("host_") ||
    ref.startsWith("computer_")
  )
    return t("computer");
  return t("app");
}

/** A folder rule's action, in the design's words: "reading files", "changing files". */
function folderAction(rule: ApprovalRuleRow, t: TFunction): string {
  const ref = rule.toolRef.replace(/^mcp\//, "");
  if (ref === "host/read_file") return t("reading files");
  if (ref === "host/write_file") return t("changing files");
  if (ref === "host/run_command") return t("running commands");
  return t("using files");
}

/**
 * A saved rule as the Approvals row says it (#595): the action with the behaviour in the title, and
 * "who · app · read/write" under it. The 30/11 design's three shapes get their own sentence:
 * "Ask before sending email from Gmail", "Let reading files in the Projects folder" and the locked
 * "Team rule: never pay without approval"; any other rule keeps a legible "Ask before: …" title
 * rather than a raw tool id.
 */
export function ruleRowCopy(
  rule: ApprovalRuleRow,
  t: TFunction,
  options: {
    botName?: string;
    folderName?: string;
    team?: boolean;
  } = {},
): { title: string; subtitle: string } {
  const { botName, folderName, team } = options;
  const raw = ruleTitle(rule).title;
  const action = ruleTitleInWords(raw, t);
  const named = approvalName({ toolRef: rule.toolRef, scope: rule.scope });
  const folder = rule.scope.startsWith(FOLDER_GRANT) && folderName;
  let title: string;
  if (team && looksLikePayment(rule)) {
    title = t("Team rule: never pay without approval");
  } else if (team) {
    title = t("Team rule: {{title}}", { title: action });
  } else if (
    named.app === "Gmail" &&
    named.action === "Send email" &&
    rule.behaviour === "ask"
  ) {
    title = t("Ask before sending email from Gmail");
  } else if (folder && rule.behaviour === "allow") {
    title = t("Let {{action}} in the {{folder}} folder", {
      action: folderAction(rule, t),
      folder: folderName,
    });
  } else if (folder && rule.behaviour === "ask") {
    title = t("Ask before {{action}} in the {{folder}} folder", {
      action: folderAction(rule, t),
      folder: folderName,
    });
  } else if (rule.behaviour === "ask") {
    title = t("Ask before: {{title}}", { title: action });
  } else if (rule.behaviour === "allow") {
    title = t("Allow: {{title}}", { title: action });
  } else if (rule.behaviour === "pre_approved") {
    title = t("Allow if pre-approved: {{title}}", { title: action });
  } else {
    title = t("Hand off to you: {{title}}", { title: action });
  }
  const who =
    rule.botId === "*"
      ? t("Any agent")
      : rule.botId.includes("*")
        ? t("Agents matching {{pattern}}", { pattern: rule.botId })
        : !botName || botName === GONE_BOT
          ? t("An agent no longer here")
          : botName;
  const effect = effectWord(rule.effect, t);
  const account = rule.account ? ` (${rule.account})` : "";
  const subtitle = [who, `${ruleKind(rule, t, folderName)}${account}`, effect]
    .filter(Boolean)
    .join(" · ");
  return { title, subtitle };
}

/**
 * The app a saved rule is about, for its mark. `approvalName` wants the app as its scope; a rule
 * saved for every scope ("*") still names the app in its tool ref, so the ref supplies it.
 */
function ruleMarkName(rule: { toolRef: string }) {
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  const app = ref.slice(0, slash);
  if (app === "host" || app.includes("*")) return null;
  return approvalName({ toolRef: rule.toolRef, scope: app });
}

/**
 * One saved rule, as a row: what it matches, and what a Bot does about it. A locked rule — a team
 * rule seen by a member, or a personal rule the team has switched off — states its behaviour and
 * offers nothing to change.
 */
export function RuleRow({
  rule,
  team,
  locked,
  disabled,
  onRevoke,
  onChange,
}: {
  rule: ApprovalRuleRow;
  team?: boolean;
  locked?: boolean;
  disabled: boolean;
  onRevoke: () => void;
  onChange: (behaviour: RuleBehaviour) => void;
}) {
  const { t } = useTranslation();
  const labels = Object.fromEntries(
    Object.entries(RULE_BEHAVIOUR_LABELS).map(([key, label]) => [
      key,
      team
        ? t("{{label}} (team rule)", {
            label: t(label),
            defaultValue: `${label} (team rule)`,
          })
        : t(label),
    ]),
  ) as Record<RuleBehaviour, string>;
  const named = ruleMarkName(rule);
  const botName = useBotNames();
  const folderRule = rule.scope.startsWith(FOLDER_GRANT);
  const folders = useQuery({
    ...hostAccessQueryOptions(),
    refetchInterval: false,
    enabled: folderRule,
  });
  const folderName = folders.data?.grants?.find(
    (grant) => grant.id === rule.scope && !grant.revoked,
  )?.displayName;
  const copy = ruleRowCopy(rule, t, {
    botName: rule.botId === "*" ? undefined : botName(rule.botId),
    folderName,
    team,
  });
  const paid = looksLikePayment(rule);
  return (
    <Item size="sm">
      <ItemMedia
        data-app={named?.appKey ?? ""}
        data-testid="approval-rule-icon"
        variant="default"
      >
        {folderRule ? (
          <IconFolder className="size-5" />
        ) : paid ? (
          <IconCreditCardOff className="size-5" />
        ) : named?.appKey ? (
          <ApprovalMark named={named} />
        ) : (
          <IconShieldCheck className="size-5" />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none">{copy.title}</ItemTitle>
        {locked ? (
          <Badge className="mt-1 self-start sm:hidden">{t("Locked")}</Badge>
        ) : (
          <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
            {copy.subtitle}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        {locked ? (
          <Badge className="max-sm:hidden">{t("Locked")}</Badge>
        ) : (
          <>
            <LabelSelect
              disabled={disabled}
              label={t("Behaviour for {{title}}", { title: copy.title })}
              labels={labels}
              onChange={onChange}
              value={rule.behaviour}
            />
            <Button
              className="max-sm:size-7 max-sm:px-0"
              disabled={disabled}
              onClick={onRevoke}
              size="sm"
              variant="outline"
            >
              {/* A phone has no room for the word; the icon keeps the action on the row. */}
              <IconTrash className="size-3.5 sm:hidden" />
              <span className="max-sm:sr-only">{t("Remove")}</span>
            </Button>
          </>
        )}
      </ItemActions>
    </Item>
  );
}

const EMPTY_RULE: ApprovalRuleInput = {
  botId: "*",
  toolRef: "",
  effect: "*",
  scope: "*",
  behaviour: "ask",
};

/**
 * An action class and a behaviour, added from a row that opens a dialog. `*` matches anything, so
 * `composio-gmail/*` is every Gmail tool and a target of `*.example.com` is every page on that site.
 */
export function RuleForm({
  label,
  save,
  botField = true,
  forBot,
  trigger = "row",
}: {
  label: string;
  /** The write that adds the rule. The dialog closes when it succeeds and shows why when it fails. */
  save: UseMutationResult<unknown, Error, ApprovalRuleInput>;
  /** Off where the rule applies to every Bot, so there is no Bot to name. */
  botField?: boolean;
  /** The Bot every rule from this form is for, already known from the page it is on. */
  forBot?: string;
  /**
   * `row` is the last line of a list; `button` is the secondary button in a section's header, as
   * the 30/11 Approvals design draws it (#595). Both open the same dialog.
   */
  trigger?: "row" | "button";
}) {
  const { t } = useTranslation();
  const blank = forBot ? { ...EMPTY_RULE, botId: forBot } : EMPTY_RULE;
  const [rule, setRule] = useState<ApprovalRuleInput>(blank);
  const [open, setOpen] = useState(false);
  const id = useId();
  const behaviourLabels = Object.fromEntries(
    Object.entries(BEHAVIOUR_LABELS).map(([key, label]) => [key, t(label)]),
  ) as Record<RuleBehaviour, string>;
  // Closing without saving drops what was typed, so the dialog opens blank next time.
  const close = () => {
    setOpen(false);
    setRule(blank);
  };
  // Opening starts clean: the last attempt's failure belongs to the draft it was about.
  const show = () => {
    save.reset();
    setOpen(true);
  };
  const field = (key: keyof ApprovalRuleInput, title: string, hint: string) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${key}`}>{title}</FieldLabel>
      <Input
        id={`${id}-${key}`}
        onChange={(event) => {
          // Read before the updater runs: React restores a controlled input's DOM value first.
          const value = event.target.value;
          setRule((prior) => ({ ...prior, [key]: value }));
        }}
        placeholder={hint}
        value={rule[key]}
      />
    </Field>
  );
  return (
    <>
      {trigger === "button" ? (
        <Button onClick={show} size="sm" type="button" variant="secondary">
          {label}
        </Button>
      ) : (
        <Item render={<button onClick={show} type="button" />} size="sm">
          <ItemMedia variant="icon">
            <IconPlus />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{label}</ItemTitle>
            <ItemDescription>
              {t("A tool or app, and what an agent does before using it.")}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      )}
      <Dialog onOpenChange={(next) => (next ? show() : close())} open={open}>
        {/*
         * A NARROWER PLATE (CEO 15/11, #130). Five short fields sat in a 512px window, which read as
         * a settings page rather than as one rule; 420px keeps the fields in one column and the whole
         * rule on screen without scrolling.
         */}
        <DialogContent className="gap-3 p-4 sm:max-w-[26rem]">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            {/*
             * THE HELP IS ONE LINE UNTIL IT IS ASKED FOR (CEO 15/11, #130). Four lines of pattern
             * syntax under the title made a five-field form look like a manual; the person adding a
             * rule for Gmail does not need the wildcard grammar to fill in one row. The same words
             * are one click away.
             */}
            <DialogDescription>
              {t("Use * to match anything. A tool starts with its app's name.")}
            </DialogDescription>
            <details className="text-muted-foreground text-xs">
              <summary className="cursor-pointer select-none">
                {t("How the patterns work")}
              </summary>
              <p className="mt-1">
                {t(
                  "{{example}} means every Gmail tool. A target of *.example.com means every page on that site.",
                  { example: TOOL_PATTERN_EXAMPLE },
                )}
              </p>
            </details>
          </DialogHeader>
          <DialogBody className="mt-1">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={id}
              onSubmit={(event) => {
                event.preventDefault();
                // A failed save keeps the dialog and the draft, so the person can correct it.
                save.mutate(rule, { onSuccess: close });
              }}
            >
              <FieldGroup className="gap-2.5">
                {field(
                  "toolRef",
                  t("Tool or app"),
                  `${TOOL_PATTERN_EXAMPLE}, computer_click, host/*`,
                )}
                {field(
                  "effect",
                  t("Kind of action"),
                  t("* , write, read, delegate"),
                )}
                {field(
                  "scope",
                  t("Target"),
                  t("*, a site, a folder, an agent name"),
                )}
                {botField
                  ? field("botId", t("Agent"), t("* for every agent"))
                  : null}
                <Field>
                  <FieldLabel htmlFor={`${id}-behaviour`}>
                    {t("Behaviour")}
                  </FieldLabel>
                  <LabelSelect
                    id={`${id}-behaviour`}
                    labels={behaviourLabels}
                    onChange={(behaviour) =>
                      setRule((prior) => ({ ...prior, behaviour }))
                    }
                    value={rule.behaviour}
                  />
                </Field>
              </FieldGroup>
            </form>
            {save.error ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {save.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-2">
            <Button onClick={close} size="sm" variant="outline">
              {t("Cancel")}
            </Button>
            <Button
              disabled={save.isPending || !rule.toolRef.trim()}
              form={id}
              size="sm"
              type="submit"
            >
              {save.isPending ? t("Saving…") : t("Save rule")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
