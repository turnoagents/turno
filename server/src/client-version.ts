/**
 * The HTTP half of the app-version gate: an app older than the server serves is answered with
 * `CLIENT_UPDATE_REQUIRED` before any route it asked for runs.
 *
 * The reading of the header and the comparison live in `@openbot/shared/client-version`, so the
 * app and the server cannot disagree about what `web/1.2.0` means. This module only decides what a
 * refusal looks like on the wire.
 */

import {
  CLIENT_HEADER,
  CLIENT_UPDATE_REQUIRED,
  type ClientVersionRefusal,
  clientVersionRefusal,
  type MinimumClients,
} from "@openbot/shared/client-version";
import type { MiddlewareHandler } from "hono";

export type ClientVersionGateOptions = {
  minimumClients: MinimumClients;
  /** Where the person updates the app. */
  downloadUrl: string;
};

/** What a refused app receives, in one shape, with the code it switches on. */
export function clientUpdateBody(
  refusal: ClientVersionRefusal,
  downloadUrl: string,
) {
  return {
    error: CLIENT_UPDATE_REQUIRED,
    message: "Update Turno to keep using it.",
    client: refusal.kind,
    version: refusal.version,
    minimumVersion: refusal.minimumVersion,
    downloadUrl,
  };
}

/**
 * Refuse an app below its kind's minimum, and only that: a request with no `Turno-Client` header is
 * a program of somebody's own (an integration, a script) and passes, as the issue requires.
 *
 * `Vary` is set on every answer, refused or not, because a proxy that cached one app's answer for
 * another would otherwise decide the gate for it.
 */
export function createClientVersionGate(
  options: ClientVersionGateOptions,
): MiddlewareHandler {
  return async (context, next) => {
    context.header("Vary", CLIENT_HEADER);
    const refusal = clientVersionRefusal(
      context.req.header(CLIENT_HEADER),
      options.minimumClients,
    );
    if (!refusal) {
      await next();
      return;
    }
    return context.json(clientUpdateBody(refusal, options.downloadUrl), 400);
  };
}
