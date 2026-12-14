import i18n from "@/i18n";
import type { CatalogueItem, PluginServer } from "./queries";

/**
 * What an app gives the person's Bots, said in the language the page is reading.
 *
 * THE CATALOGUE'S TRANSLATED LINE COMES FIRST, because it is the one sentence somebody wrote for
 * this screen: a vendor's own blurb is written for a vendor's site, and the catalogue's summary is
 * the short answer a Bot gains by being connected. The vendor's description is still read — it can
 * be the translated one — and the original is the last resort for an app the catalogue does not
 * name.
 *
 * `id` is a server id or catalogue key where the caller has one. The title is the fallback for a
 * broker app whose local server id has no catalogue entry, which is the ordinary state of an app in
 * Browse apps before somebody adds it.
 */
export function appGainText(input: {
  id?: string | null;
  name: string;
  description?: string | null;
  servers?: readonly PluginServer[];
  catalogue?: readonly CatalogueItem[];
}): string | null {
  const title = input.name.trim().toLowerCase();
  const server = input.id
    ? input.servers?.find((entry) => entry.id === input.id)
    : undefined;
  const byId = input.id
    ? input.catalogue?.find((entry) => entry.key === input.id)
    : undefined;
  const byTitle = input.catalogue?.find(
    (entry) => entry.title.trim().toLowerCase() === title,
  );
  const candidates = [
    input.description,
    server?.summary,
    byId?.summary,
    byTitle?.summary,
  ]
    .map((candidate) => candidate?.trim())
    .filter((candidate): candidate is string => Boolean(candidate));

  // A sentence this deployment already translated is better than an English one, wherever it is.
  const translated = candidates.find((candidate) => i18n.exists(candidate));
  if (translated) return i18n.t(translated);

  /*
   * No translated line: the catalogue's short summary is still ours, and is better than a vendor's
   * paragraph. The vendor's description is what is left for an app the catalogue does not name.
   */
  return (
    server?.summary?.trim() ||
    byId?.summary?.trim() ||
    byTitle?.summary?.trim() ||
    input.description?.trim() ||
    null
  );
}
