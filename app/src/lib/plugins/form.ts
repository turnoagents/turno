import { z } from "zod";
import i18n from "@/i18n";

/**
 * Adding an MCP server by its address. The server decides the rest (whether it needs a key, whether
 * the address is safe to reach), so this checks only what a person can fix before pressing Add.
 */
export const addServerFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, i18n.t("Give it a name."))
    .max(60, i18n.t("Keep the name under 60 characters.")),
  url: z
    .string()
    .trim()
    .min(1, i18n.t("Enter the server's address."))
    .refine(
      (value) => URL.canParse(value),
      i18n.t("Enter the full address, starting with https://."),
    )
    .refine(
      (value) =>
        !URL.canParse(value) || /^https?:$/.test(new URL(value).protocol),
      i18n.t("Enter a web address that starts with https://."),
    ),
  token: z.string(),
});

export type AddServerFormValues = z.infer<typeof addServerFormSchema>;
