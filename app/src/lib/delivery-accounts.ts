/** Client for the S1 channel-account routes. Secrets and pairing values live only in memory. */
export type DeliveryAccount = {
  id: string;
  transport: "whatsapp" | "whatsapp_cloud" | "telegram" | "whatsapp_agent";
  mode: "personal" | "company";
  label: string;
  maskedExternalId: string | null;
  status: "pairing" | "connected" | "action_required" | "error" | "disabled";
  errorCode: string | null;
};
export type Target = { channelId: string; agentId: string };
export type QrPairing = { kind: "qr"; value: string; expiresAt: string };
export type WhatsAppResult = {
  account: DeliveryAccount;
  pairing: QrPairing | null;
  linkCommand: string | null;
};
export type WhatsAppStatus = {
  account: DeliveryAccount;
  pairing: QrPairing | null;
  pairingErrorCode: string | null;
  /** The `link <code>` command, while the code is open. */
  linkCommand?: string | null;
};
export type TelegramStatus = {
  account: DeliveryAccount;
  pairing: { kind: "code"; command: string; expiresAt: string } | null;
};
export type TelegramResult = {
  account: DeliveryAccount;
  botUsername: string;
  pairing: { kind: "code"; command: string; expiresAt: string } | null;
  webhookUrl: string | null;
  secretToken: string | null;
};
export type CloudResult = {
  account: DeliveryAccount;
  webhookUrl: string;
  verifyToken: string;
};
export class DeliveryAccountError extends Error {
  constructor(
    readonly code: string | null,
    readonly status: number,
  ) {
    super("Delivery request failed");
  }
}
async function request<T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api/delivery${path}`, {
    method,
    credentials: "include",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    throw new DeliveryAccountError(
      typeof data?.code === "string" ? data.code : null,
      response.status,
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
export function startWhatsApp(
  target: Target & { mode: "personal" | "company"; riskAccepted?: boolean },
) {
  return request<WhatsAppResult>("/whatsapp/personal/start", "POST", target);
}
export function whatsappStatus(id: string) {
  return request<WhatsAppStatus>(
    `/whatsapp/personal/${encodeURIComponent(id)}/status`,
    "GET",
  );
}
export function telegramStatus(id: string) {
  return request<TelegramStatus>(
    `/telegram/${encodeURIComponent(id)}/status`,
    "GET",
  );
}
export function connectTelegram(
  target: Target & {
    botToken: string;
    mode: "personal" | "company";
    webhook: boolean;
  },
) {
  return request<TelegramResult>("/telegram/connect", "POST", target);
}
export function connectCloud(
  target: Target & {
    phoneNumberId: string;
    wabaId: string;
    accessToken: string;
    appSecret: string;
    /** Left out means the server generates one. */
    verifyToken?: string;
    apiVersion?: string;
  },
) {
  return request<CloudResult>("/whatsapp-cloud/connect", "POST", target);
}
export function removeDeliveryAccount(id: string) {
  return request<void>(`/accounts/${encodeURIComponent(id)}`, "DELETE");
}
/** Change who answers on a connected account, and (a personal one) the conversation it writes in. */
export function retargetDeliveryAccount({
  id,
  channelId,
  agentId,
}: Target & { id: string }) {
  return request<Target>(`/accounts/${encodeURIComponent(id)}/target`, "PUT", {
    channelId,
    agentId,
  });
}
/** Official WhatsApp (#816): the API key from WhatsApp › Settings › Agents. It goes to the Vault. */
export type WhatsAppAgentAccount = {
  id: string;
  agentId: string;
  label: string;
  status: DeliveryAccount["status"];
  errorCode: string | null;
  hasKey: boolean;
};
export function whatsappAgentAccounts() {
  return request<{
    accounts: WhatsAppAgentAccount[];
    activeCount: number;
    maxAccounts: number;
  }>("/whatsapp-agent/accounts", "GET");
}
export function connectWhatsAppAgent(target: Target & { apiKey: string }) {
  return request<{ account: WhatsAppAgentAccount }>(
    "/whatsapp-agent/connect",
    "POST",
    target,
  );
}
export function replaceWhatsAppAgentKey(id: string, apiKey: string) {
  return request<{ account: WhatsAppAgentAccount }>(
    `/whatsapp-agent/${encodeURIComponent(id)}/key`,
    "PUT",
    { apiKey },
  );
}
export function disconnectWhatsAppAgent(id: string) {
  return request<void>(`/whatsapp-agent/${encodeURIComponent(id)}`, "DELETE");
}
