import type { WhatIfText } from "@openbot/shared/what-if";
import i18n from "@/i18n";

/**
 * A sentence from the "What would happen" check, said in the person's language.
 *
 * The server sends the sentence as a template and what goes in it (`WhatIfText`), never as finished
 * English. The template is the catalogue key, so one nobody has translated yet reads in English. A
 * hole filled with a plain string is somebody's own words (a rule's name, a host, a person) and goes
 * in exactly as written; a hole filled with a message is more of the sentence and is translated too.
 *
 * The holes are filled here rather than by `t()`, so the product-name processor reads only the
 * template and never a name a person gave a rule.
 */
export function whatIfText(text: WhatIfText | string): string {
  if (typeof text === "string") return text;
  if (text.t === "") return "";
  const template = i18n.t(text.t, { skipInterpolation: true });
  const values = text.v ?? {};
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : whatIfText(value);
  });
}
