import type { Edition } from "../edition";
import type { WorkspaceModeStore } from "../workspace-mode";
import type { DeliveryAccount, DeliveryBinding } from "./types";

/** Guard existing bindings as well as new connections; read settings on each execution. */
export function createWorkspaceDeliveryPolicy(input: {
  edition: Edition;
  mode: Pick<WorkspaceModeStore, "get">;
  account(id: string): Promise<DeliveryAccount | null>;
}) {
  async function companyAllowed(): Promise<boolean> {
    return (
      input.edition === "personal" || (await input.mode.get()) === "company"
    );
  }
  async function allowBinding(binding: DeliveryBinding): Promise<boolean> {
    if (await companyAllowed()) return true;
    if (
      binding.transport === "slack" ||
      binding.transport === "teams" ||
      binding.audience === "external"
    )
      return false;
    if (binding.accountId) {
      const account = await input.account(binding.accountId);
      // A missing account must not turn a formerly corporate binding into a personal one.
      return (
        account !== null &&
        account.mode === "personal" &&
        account.ownerType === "person" &&
        account.ownerUserId === binding.ownerUserId
      );
    }
    return binding.transport === "sms";
  }
  return { companyAllowed, allowBinding };
}
