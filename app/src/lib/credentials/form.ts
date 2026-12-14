import { z } from "zod";
import i18n from "@/i18n";

export const credentialFormSchema = z.object({
  kind: z.enum(["model", "connector"]),
  provider: z.string().trim().min(1, i18n.t("Provider is required.")),
  keyId: z.string().trim().min(1, i18n.t("Key ID is required.")),
  plaintext: z.string().min(1, i18n.t("Secret is required.")),
});

export type CredentialFormValues = z.infer<typeof credentialFormSchema>;
