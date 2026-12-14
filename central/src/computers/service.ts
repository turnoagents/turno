import { authenticateHttp } from "../auth";
import type { ComputerStore } from "./store";

/**
 * The account's computer list and key registry (#302).
 *
 * The computer token names the computer; the body only carries the display name and the public key.
 * A phone reads the list for its account and pins each key on first contact; a changed key is a
 * warning, not a silent rotation. There is no code and no approval here: the computer's backend
 * asks the person when an unknown device opens its channel.
 */
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function publicP256Jwk(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const key = value as Record<string, unknown>;
  if (key.kty !== "EC" || key.crv !== "P-256") return null;
  if (typeof key.d === "string") return null;
  const x = key.x;
  const y = key.y;
  if (typeof x !== "string" || typeof y !== "string") return null;
  if (!BASE64URL.test(x) || !BASE64URL.test(y)) return null;
  try {
    if (Buffer.from(x, "base64url").length !== 32) return null;
    if (Buffer.from(y, "base64url").length !== 32) return null;
  } catch {
    return null;
  }
  return { kty: "EC", crv: "P-256", x, y };
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = [...value]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join("")
    .trim()
    .slice(0, 80);
  return name.length > 0 ? name : null;
}

export function createComputersHandler(options: {
  store: ComputerStore;
  secret: string;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  return async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const removedId = url.pathname.startsWith("/v1/computers/")
      ? decodeURIComponent(url.pathname.slice("/v1/computers/".length))
      : null;
    if (url.pathname !== "/v1/computers" && removedId === null) return null;
    const identity = authenticateHttp(request, options.secret, now());
    if (!identity)
      return Response.json(
        { error: "Unauthorized.", code: "unauthorized" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );

    /*
     * THE COMPUTER LEAVES THE LIST WHEN THE SWITCH GOES OFF (28/11). The address names the
     * computer, and the token must be that same computer's: a phone token, another account's token
     * or a computer trying to remove its neighbour cannot take a row out of somebody's list.
     */
    if (request.method === "DELETE") {
      if (!removedId)
        return Response.json(
          { error: "Method not allowed.", code: "method_not_allowed" },
          { status: 405, headers: { "cache-control": "no-store" } },
        );
      if (
        identity.role !== "computer" ||
        !identity.computerId ||
        identity.computerId !== removedId
      )
        return Response.json(
          {
            error: "A computer token for this computer is required.",
            code: "computer_refused",
          },
          { status: 403, headers: { "cache-control": "no-store" } },
        );
      const removed = options.store.remove(identity.accountId, removedId);
      return removed
        ? new Response(null, {
            status: 204,
            headers: { "cache-control": "no-store" },
          })
        : Response.json(
            { error: "There is no such computer.", code: "computer_not_found" },
            { status: 404, headers: { "cache-control": "no-store" } },
          );
    }
    if (removedId !== null)
      return Response.json(
        { error: "Method not allowed.", code: "method_not_allowed" },
        { status: 405, headers: { "cache-control": "no-store" } },
      );

    if (request.method === "GET") {
      const computers = options.store.list(identity.accountId).map((item) => ({
        computerId: item.computerId,
        name: item.name,
        publicKeyJwk: item.publicKeyJwk,
        registeredAt: item.registeredAt,
        updatedAt: item.updatedAt,
      }));
      return Response.json(
        { computers },
        { headers: { "cache-control": "no-store" } },
      );
    }

    if (request.method === "POST") {
      if (identity.role !== "computer" || !identity.computerId)
        return Response.json(
          { error: "A computer token is required.", code: "computer_required" },
          { status: 403, headers: { "cache-control": "no-store" } },
        );
      const body = (await request.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!body)
        return Response.json(
          { error: "Send a JSON body.", code: "invalid_body" },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      const name = cleanName(body.name);
      if (!name)
        return Response.json(
          { error: "Name the computer.", code: "name_invalid" },
          { status: 422, headers: { "cache-control": "no-store" } },
        );
      const key = publicP256Jwk(body.publicKeyJwk);
      if (!key)
        return Response.json(
          {
            error: "The computer public key is not a P-256 public key.",
            code: "key_invalid",
          },
          { status: 422, headers: { "cache-control": "no-store" } },
        );
      const record = options.store.upsert({
        accountId: identity.accountId,
        computerId: identity.computerId,
        name,
        publicKeyJwk: key,
        now: now(),
      });
      return Response.json(
        {
          computerId: record.computerId,
          name: record.name,
          registeredAt: record.registeredAt,
          updatedAt: record.updatedAt,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    return Response.json(
      { error: "Method not allowed.", code: "method_not_allowed" },
      { status: 405, headers: { "cache-control": "no-store" } },
    );
  };
}
