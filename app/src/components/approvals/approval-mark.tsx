import type { approvalName } from "@openbot/shared/tool-name";
import { IconTerminal2 } from "@tabler/icons-react";
import { BrandMark } from "@/components/marks/brand-mark";
import { AppInitial } from "@/components/plugins/plugin-logo";
import { connectorMarkId } from "@/lib/connectors/marks";
import { markFor } from "@/lib/marks";

/**
 * The mark beside an approval: the app's own logo, its initial where the set has no artwork, or a
 * terminal for a command on the computer. The same rule the conversation's steps use (#185), so a
 * Gmail approval and a Gmail step cannot show two different faces for the same app.
 */
export function ApprovalMark({
  named,
  className = "size-4",
}: {
  named: ReturnType<typeof approvalName>;
  className?: string;
}) {
  if (named.app === "Computer")
    return (
      <span data-approval-mark="computer">
        <IconTerminal2 aria-hidden className={className} stroke={1.75} />
      </span>
    );
  if (!named.appKey) return null;
  const mark = connectorMarkId(named.appKey);
  return (
    <span data-approval-mark={mark ?? named.appKey}>
      {mark && markFor(mark) ? (
        <BrandMark
          className={className}
          id={mark}
          name={named.app ?? named.appKey}
        />
      ) : named.app ? (
        <AppInitial name={named.app} />
      ) : null}
    </span>
  );
}
