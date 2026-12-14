/**
 * WHICH BUILD THIS PAGE IS, AND WHICH ONE THE SERVER SERVES NOW.
 *
 * A tab left open across a release keeps running the page it loaded. The OpenBot still serves it, so
 * nothing fails, but it misses every fix since: on OpenBot Cloud a window open since before 1.2.15
 * drew a morning brief as raw JSON. The page now asks its own OpenBot, which build its `index.html`
 * names, and compares it with the one it loaded (`servedPageQueryOptions`, read by
 * `components/layout/new-version-banner.tsx`).
 *
 * The build is named by the address of the entry script: Vite puts the build's hash in that file's
 * name, and every release writes a different one. The question is the page's own `/`, which the
 * server sends with `no-cache` and answers anybody, so it is the same question a reload asks, in a
 * browser and in OpenBot Desktop's window alike. No server change.
 */

/** The build a document is: the address of its entry script, which carries the build's hash. */
export function entryScriptOf(
  document: ParentNode,
  base: string,
): string | null {
  const src = document
    .querySelector('script[type="module"][src]')
    ?.getAttribute("src");
  if (!src) return null;
  try {
    return new URL(src, base).href;
  } catch {
    return null;
  }
}

/** The build this page is. */
export function thisBuild(): string | null {
  return entryScriptOf(document, document.baseURI);
}

/**
 * Whether the OpenBot answered, and the build it serves now when its answer is its `index.html`.
 *
 * Any answer is an answer. Only no answer at all (the request failed) means loading the page again
 * would end on the browser's "can't connect". An answer that is not the app's page still means a
 * page load gets somewhere: OpenBot Cloud sits behind Cloudflare, which can answer with its own
 * challenge where a page load passes the challenge and lands on the app.
 */
export async function askServedBuild(): Promise<{
  build: string | null;
} | null> {
  let response: Response;
  try {
    response = await fetch("/", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "text/html" },
    });
  } catch {
    return null;
  }
  try {
    if (
      !response.ok ||
      !(response.headers.get("content-type") ?? "").includes("text/html")
    )
      return { build: null };
    const html = await response.text();
    // A document `DOMParser` makes is inert: its scripts never run and its images never load.
    return {
      build: entryScriptOf(
        new DOMParser().parseFromString(html, "text/html"),
        response.url || window.location.href,
      ),
    };
  } catch {
    return { build: null };
  }
}
