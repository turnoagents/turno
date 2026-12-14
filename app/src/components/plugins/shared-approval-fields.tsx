import i18n from "@/i18n";
import {
  describeApproval,
  type SharedUseApproval,
} from "@/lib/plugins/shared-use";

export function sharedSectionSentence(
  effect: "read" | "write",
  shared: boolean,
): string | null {
  if (!shared) return null;
  return effect === "write"
    ? i18n.t("Anyone who can use this agent can do this as the shared account.")
    : i18n.t(
        "Anyone who can use this agent can read what this account can read.",
      );
}

/**
 * Who may use a shared account through one Bot: the audience the Bot has now, offered as the
 * default, and only ever NARROWED here. Named people are offered only when the Bot is published to
 * named people, because that list is what a `people` approval records.
 */
export function SharedApprovalFields({
  value,
  onChange,
}: {
  value: SharedUseApproval;
  onChange: (next: SharedUseApproval) => void;
}) {
  const named = value.audience === "people" || value.members.length > 0;
  const options: { audience: SharedUseApproval["audience"]; label: string }[] =
    [
      { audience: "owner", label: i18n.t("Only its owner") },
      ...(named
        ? [
            {
              audience: "people" as const,
              label: i18n.t("Named: {{names}}", {
                names: describeApproval({
                  ...value,
                  audience: "people",
                  outsideInput: false,
                }),
              }),
            },
          ]
        : []),
      { audience: "team", label: i18n.t("Everyone") },
    ];
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="font-medium">
        {i18n.t("Who can use the shared account through this agent")}
      </legend>
      {options.map((option) => (
        <label className="flex items-center gap-2" key={option.audience}>
          <input
            checked={value.audience === option.audience}
            name="shared-audience"
            onChange={() =>
              onChange({
                ...value,
                audience: option.audience,
                members: option.audience === "people" ? value.members : [],
              })
            }
            type="radio"
          />
          {option.label}
        </label>
      ))}
      <label className="flex items-center gap-2">
        <input
          checked={value.outsideInput}
          onChange={(event) =>
            onChange({ ...value, outsideInput: event.target.checked })
          }
          type="checkbox"
        />
        {i18n.t("Messages from outside (email, Slack, webhooks) can use it")}
      </label>
    </fieldset>
  );
}
