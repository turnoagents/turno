import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";

const TYPES: Record<string, string> = {
  mov: "video/quicktime",
  mp4: "video/mp4",
  webm: "video/webm",
};

/**
 * The app's own video files, with byte ranges.
 *
 * Safari, and the Mac app's window with it, asks for the first two bytes of a video and refuses to
 * play it unless the answer is a 206. Hono's `serveStatic` always answers 200 with the whole file,
 * and knows no type for `.mov`, so there the mascot never moved. Everything else is left to it.
 */
export function serveVideo(root: string): MiddlewareHandler {
  return async (context, next) => {
    const method = context.req.method;
    if (method !== "GET" && method !== "HEAD") return next();
    const path = context.req.path;
    // Plain names only: no escapes, no hidden files, no way up and out of the root.
    const match = /^(?:\/[\w-][\w.-]*)+\.(mov|mp4|webm)$/.exec(path);
    if (!match || path.includes("..")) return next();
    const type = TYPES[match[1] as string] as string;
    const file = join(root, path);
    const size = await stat(file).then(
      (info) => (info.isFile() ? info.size : null),
      () => null,
    );
    if (size === null) return next();

    const headers: Record<string, string> = {
      "accept-ranges": "bytes",
      "content-type": type,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(context.req.header("range") ?? "");
    // No range, or one this does not read (several parts at once): the whole file, as HTTP allows.
    if (!range || (!range[1] && !range[2])) {
      headers["content-length"] = String(size);
      return new Response(method === "HEAD" ? null : Bun.file(file), {
        headers,
      });
    }
    const start = range[1]
      ? Number(range[1])
      : Math.max(0, size - Number(range[2]));
    const end =
      range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end)
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${size}` },
      });
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
    headers["content-length"] = String(end - start + 1);
    return new Response(
      method === "HEAD" ? null : Bun.file(file).slice(start, end + 1),
      { status: 206, headers },
    );
  };
}
