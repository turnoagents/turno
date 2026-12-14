import { UsageTab } from "@/components/usage/admin-usage";
import { PricesTab } from "@/components/usage/admin-usage";
import type { UsageEnvelope } from "@/lib/usage/model";

/** The admin's usage tab on its own, for a test that has no router. */
export function AdminUsageBodyForTest({
  data,
  onAgents = () => undefined,
}: {
  data: UsageEnvelope;
  onAgents?: () => void;
}) {
  return (
    <UsageTab
      data={data}
      locale="pt-BR"
      onAgents={onAgents}
      onFx={() => undefined}
      onPrices={() => undefined}
    />
  );
}

/** The prices tab on its own. */
export function PricesTabForTest({ data }: { data: UsageEnvelope }) {
  return <PricesTab data={data} locale="pt-BR" />;
}
