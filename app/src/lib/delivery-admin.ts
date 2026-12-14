import { queryOptions } from "@tanstack/react-query";
import { client, tryClient } from "./client";
import type { Reachability } from "./delivery";
import type { DeliveryAccount } from "./delivery-accounts";

/**
 * A company channel account, as the Client channels screen reads it.
 *
 * The admin fields are optional because the server route that carries them (all company accounts,
 * who accepted the unofficial-WhatsApp risk, and a ready wa.me link) is landing with Nexus. Until
 * then the screen falls back to the accounts the signed-in admin owns, and shows what it has.
 */
export type CompanyAccount = DeliveryAccount & {
  ownerId?: string;
  ownerName?: string;
  /** The Bot that takes new customers, named by the server: it may be another administrator's. */
  agentId?: string | null;
  agentName?: string | null;
  riskAcceptedAt?: string | null;
  riskAcceptedByName?: string | null;
  /** A `wa.me` link the owner can open, or null when the number is not known to the screen. */
  waLink?: string | null;
};

/** One message the safety guards refused to send, with its stable code. */
export type RefusedDelivery = {
  id: string;
  transport: string;
  accountId: string | null;
  accountLabel: string | null;
  /** The customer's name when the server knows it. */
  contactName: string | null;
  text: string;
  errorCode: string;
  createdAt: string;
};

/** A customer the company talks to, with the reply window the server computed. */
export type CompanyClient = {
  id: string;
  accountId: string;
  transport: string;
  accountLabel: string;
  contactName: string;
  lastInboundAt: string | null;
  windowEndsAt: string | null;
};

export type CompanyDelivery = {
  accounts: CompanyAccount[];
  refused: RefusedDelivery[];
  clients: CompanyClient[];
  /** Where the list came from, so the screen can say when it is partial. */
  source: "admin" | "own";
};

/** The sentence for every guard code the server stores, written once as the source text. */
export const refusalKey: Record<string, string> = {
  delivery_contact_never_wrote:
    "This contact never wrote, so I can't start the conversation. Ask them to send the first message.",
  delivery_duplicate: "This message was already sent, so I won't repeat it.",
  delivery_duplicate_broadcast: "The same text to many contacts was blocked.",
  delivery_rate_limited: "Too many messages in a short time. Wait a little.",
  delivery_personal_recipient:
    "In personal mode I only talk to your own numbers.",
  delivery_window_closed:
    "The 24-hour window closed. Only a template approved by Meta can reopen the conversation.",
  delivery_template_not_approved: "This template is not approved by Meta.",
  delivery_opted_out:
    "They asked not to receive more messages. If they write BACK, the conversation starts again.",
  delivery_account_disabled:
    "The channel is off. Turn the account on before sending.",
  delivery_agent_paused:
    "The agent is paused on this channel. Resume it before sending.",
  delivery_risk_ack_required: "Confirm the risk notice before connecting.",
};
export const refusalSentence = (code: string) =>
  refusalKey[code] ?? "The message was blocked before it went out.";

/**
 * The company's client channels: every account in company mode and the messages the guards
 * refused. The dedicated admin route is the real source; without it (today) the same endpoint the
 * owner already uses gives the accounts and the outbox rows, so the screen works with what exists.
 */
export function companyDeliveryQueryOptions() {
  return queryOptions({
    queryKey: ["delivery", "company"],
    queryFn: async (): Promise<CompanyDelivery> => {
      const admin = await Promise.all([
        tryClient("/api/delivery/admin/accounts"),
        tryClient("/api/delivery/admin/failures?limit=50"),
        tryClient("/api/delivery/admin/clients?limit=100"),
      ]);
      if (admin.every((response) => response.ok)) {
        const [accounts, failures, clients] = await Promise.all(
          admin.map((response) => response.json()),
        );
        return {
          accounts:
            (accounts as { accounts?: CompanyAccount[] }).accounts ?? [],
          refused:
            (failures as { failures?: RefusedDelivery[] }).failures ?? [],
          clients: (clients as { clients?: CompanyClient[] }).clients ?? [],
          source: "admin",
        };
      }
      // A server that predates the admin routes still lists the admin's own company accounts and
      // the outbox rows. The screen says the same thing with less: no customer directory.
      const reach = (await (
        await client("/api/delivery", {
          fallback: "Não foi possível carregar os canais de clientes.",
        })
      ).json()) as Reachability;
      const accounts = (reach.accounts ?? [])
        .filter((account) => account.mode === "company")
        .map((account) => ({ ...account }));
      const labels = new Map(
        accounts.map((account) => [account.id, account.label]),
      );
      const refused = reach.deliveries
        .filter((delivery) => delivery.errorCode)
        .map((delivery) => ({
          id: delivery.id,
          transport: delivery.transport,
          accountId: delivery.accountId ?? null,
          accountLabel: delivery.accountId
            ? (labels.get(delivery.accountId) ?? null)
            : null,
          contactName: null,
          text: "",
          errorCode: delivery.errorCode ?? "",
          createdAt: delivery.createdAt,
        }));
      return { accounts, refused, clients: [], source: "own" };
    },
    refetchInterval: 15_000,
  });
}
