import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../../auth/guards";
import { EMAIL_PROVIDER_PRESETS } from "./providers";
import type { EmailAppPasswordService } from "./store";

export interface EmailAppPasswordRoutesDeps {
  service: EmailAppPasswordService;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}

export function createEmailAppPasswordRoutes(deps: EmailAppPasswordRoutesDeps) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", deps.requireUser);

  app.get("/status", async (context) => {
    const actor = context.var.actor;
    const status = await deps.service.getStatus(actor.id);
    return context.json({
      ...status,
      providers: EMAIL_PROVIDER_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        domains: p.domains,
        helpUrl: p.helpUrl,
      })),
    });
  });

  app.post("/discover", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      email?: unknown;
    } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    if (!email) {
      return context.json({ error: "Enter an email address." }, 400);
    }
    const result = await deps.service.discover(email);
    return context.json(result);
  });

  app.post("/connect", async (context) => {
    const actor = context.var.actor;
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return context.json({ error: "Invalid request body." }, 400);
    }
    const email = typeof body.email === "string" ? body.email : "";
    const password = typeof body.password === "string" ? body.password : "";
    const smtpHost =
      typeof body.smtpHost === "string" && body.smtpHost.trim()
        ? body.smtpHost.trim()
        : undefined;
    const smtpPort =
      typeof body.smtpPort === "number"
        ? body.smtpPort
        : typeof body.smtpPort === "string" && body.smtpPort.trim()
          ? Number(body.smtpPort)
          : undefined;
    const smtpSecure =
      typeof body.smtpSecure === "boolean" ? body.smtpSecure : undefined;
    const imapHost =
      typeof body.imapHost === "string" && body.imapHost.trim()
        ? body.imapHost.trim()
        : undefined;
    const imapPort =
      typeof body.imapPort === "number"
        ? body.imapPort
        : typeof body.imapPort === "string" && body.imapPort.trim()
          ? Number(body.imapPort)
          : undefined;
    const imapSecure =
      typeof body.imapSecure === "boolean" ? body.imapSecure : undefined;
    const autoSavesSent =
      typeof body.autoSavesSent === "boolean" ? body.autoSavesSent : undefined;

    const result = await deps.service.connect(actor.id, {
      email,
      password,
      ...(smtpHost !== undefined ? { smtpHost } : {}),
      ...(smtpPort !== undefined ? { smtpPort } : {}),
      ...(smtpSecure !== undefined ? { smtpSecure } : {}),
      ...(imapHost !== undefined ? { imapHost } : {}),
      ...(imapPort !== undefined ? { imapPort } : {}),
      ...(imapSecure !== undefined ? { imapSecure } : {}),
      ...(autoSavesSent !== undefined ? { autoSavesSent } : {}),
    });

    if (!result.ok) {
      return context.json(
        {
          error: result.error,
          ...(result.helpUrl ? { helpUrl: result.helpUrl } : {}),
        },
        400,
      );
    }

    return context.json({ status: result.status });
  });

  app.delete("/disconnect", async (context) => {
    const actor = context.var.actor;
    const result = await deps.service.disconnect(actor.id);
    return context.json(result);
  });

  return app;
}
