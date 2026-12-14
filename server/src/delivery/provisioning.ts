/**
 * The first message from a company customer creates their Turno conversation: one channel per
 * outside contact, under the admin who connected the account, with the responsible Bot. The
 * customer is never a Turno user; the channel is the admin's view of that conversation.
 *
 * The channel is renamed to the contact after creation. A duplicate first message is handled by the
 * binding's unique key; the orphan-channel race is narrowed by checking for a binding first.
 */
import type { AgentActor } from "../agents/profile-types";
import type { ChannelStore } from "../channels/routes";
import type { DeliveryStore } from "./store";
import type {
  DeliveryAccount,
  DeliveryBinding,
  DeliveryContact,
} from "./types";
import { DeliveryRefusedError } from "./types";

export type ExternalProvisioner = (input: {
  account: DeliveryAccount;
  contact: DeliveryContact;
}) => Promise<DeliveryBinding>;

export function createExternalProvisioner(input: {
  store: Pick<DeliveryStore, "findBinding" | "bind">;
  channels: Pick<ChannelStore, "create" | "rename">;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
}): ExternalProvisioner {
  return async ({ account, contact }) => {
    if (account.ownerType !== "company")
      throw new DeliveryRefusedError(
        "Only a company account creates a customer conversation.",
      );
    if (!account.agentId)
      throw new DeliveryRefusedError(
        "The account has no responsible Bot configured.",
      );
    const existing = await input.store.findBinding(
      account.transport,
      account.externalId,
      contact.address,
      contact.address,
    );
    if (existing) return existing;
    const actor = await input.actorFor(account.ownerUserId);
    const channel = await input.channels.create(actor, [account.agentId]);
    const label = account.transport === "telegram" ? "Telegram" : "WhatsApp";
    const title = `${label} · ${contact.displayName || contact.address}`;
    try {
      await input.channels.rename(actor, channel.id, title);
    } catch {
      // The conversation exists even if the cosmetic rename failed; the contact is still bound.
    }
    return input.store.bind({
      ownerUserId: account.ownerUserId,
      channelId: channel.id,
      agentId: account.agentId,
      threadId: channel.threadId,
      transport: account.transport,
      identity: contact.address,
      realm: account.externalId,
      address: contact.address,
      accountId: account.id,
      audience: "external",
    });
  };
}
