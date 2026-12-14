import { appConfig } from "@/lib/generated/application-config";

/** The attributes a screen reader or a hover reads. */
const SPOKEN = [
  "aria-label",
  "aria-description",
  "title",
  "placeholder",
  "alt",
] as const;

/**
 * Every place under `root` where a person reads the upstream product name, in visible text or in
 * an attribute that is read aloud or on hover. Empty when the deployment's product name is the
 * upstream one, since then the name is the right one to read.
 */
export function upstreamNameOnScreen(root: ParentNode = document.body) {
  if (appConfig.brand.productName === "OpenBot") return [];
  const found: string[] = [];
  const walker = document.createTreeWalker(root as Node, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = (node as Text).parentElement;
    if (parent && /^(script|style|template)$/i.test(parent.tagName)) continue;
    /*
     * A source app named in the import screen is not this deployment's product. Its name is data
     * (the app being imported from), so it carries `data-source-app`; only that mark is skipped.
     */
    if (parent?.closest("[data-source-app]")) continue;
    const text = node.textContent ?? "";
    if (text.includes("OpenBot"))
      found.push(`text: ${text.trim().slice(0, 140)}`);
  }
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (element.closest("[data-source-app]")) continue;
    for (const name of SPOKEN) {
      const value = element.getAttribute(name);
      if (value?.includes("OpenBot")) {
        found.push(`${name}: ${value.slice(0, 140)}`);
      }
    }
  }
  return found;
}
