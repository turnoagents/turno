/**
 * A picture that lives on the computer, shown in a page served from somewhere else.
 *
 * An `<img src="/api/agents/…/avatar">` cannot work in remote mode: the browser resolves it against
 * the page's own origin, which is the central, where the bytes do not exist — and an `<img>` cannot
 * carry the device credential or ride the channel. So the bytes are fetched through the channel and
 * turned into a `blob:` URL, which is the same trick `delivered-file-panel` already uses for a file.
 *
 * The three answers are deliberate:
 * - a string: the picture, ready to use as `src`;
 * - `null`: remote mode, and the bytes are not here yet — the caller draws its own fallback rather
 *   than pointing `src` at the central and requesting a 404 for every avatar on the screen;
 * - `undefined`: not remote, so the caller's original URL is still the right one.
 */
import { useEffect, useState } from "react";
import { remoteTransport } from "./install";

export function useMacImage(
  url: string | null | undefined,
): string | null | undefined {
  const [blob, setBlob] = useState<string | null>(null);
  const remote = remoteTransport();
  const remoteUrl =
    remote && url?.startsWith("/api") && !url.startsWith("blob:")
      ? url
      : undefined;

  useEffect(() => {
    if (!remote || !remoteUrl) return;
    let cancelled = false;
    let created: string | undefined;
    void remote
      .fetch(remoteUrl)
      .then((response) => (response.ok ? response.blob() : undefined))
      .then((body) => {
        if (!body || cancelled) return;
        created = URL.createObjectURL(body);
        setBlob(created);
      })
      .catch(() => {
        // A picture that does not load is a picture the fallback already covers; nothing to say.
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [remote, remoteUrl]);

  if (!remote || !remoteUrl) return undefined;
  return blob;
}
