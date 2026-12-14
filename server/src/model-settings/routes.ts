import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { RuntimeModel } from "../copilot";
import type { AvailableModels } from "../model-catalogue";
import {
  PERSONAL_PROVIDERS,
  type PersonalProvider,
  providerListings,
  testProviderKey,
} from "./providers";
import type { ModelSettingsStore } from "./store";

/**
 * A person's own model settings: the key, the provider and the model.
 *
 * The installation is the fallback, never a copy: a person who has not chosen anything reads the
 * deployment's current provider and model, and an administrator changing the deployment changes it
 * for them too. The key is write-only here; no response carries it or a piece of it.
 */
export function createModelSettingsRoutes(deps: {
  store: ModelSettingsStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  deployment: () => RuntimeModel;
  deploymentKeyConfigured: () => Promise<boolean>;
  catalogue: { available: () => Promise<AvailableModels> };
  /** The admin switch. Off, personal keys are neither offered nor used. */
  byokEnabled: () => boolean;
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);

  const isPersonal = (value: string): value is PersonalProvider =>
    (PERSONAL_PROVIDERS as readonly string[]).includes(value);

  async function current(userId: string) {
    const setting = await deps.store.read(userId);
    const deployment = deps.deployment();
    const chosen = setting && deps.byokEnabled() ? setting : null;
    return {
      provider: chosen?.provider ?? deployment.provider,
      model: chosen?.model ?? deployment.defaultModel,
      credential: {
        status: chosen
          ? await deps.store.credentialStatus(userId, chosen.provider)
          : (await deps.deploymentKeyConfigured())
            ? ("configured" as const)
            : ("missing" as const),
        updatedAt: chosen?.updatedAt.toISOString() ?? null,
      },
      source: chosen ? ("you" as const) : ("install" as const),
      appliesTo: "new-runs" as const,
      fallback: {
        provider: deployment.provider,
        model: deployment.defaultModel,
      },
      byok: deps.byokEnabled(),
    };
  }

  async function readBody(request: Request) {
    if (!request.headers.get("content-type")?.includes("application/json"))
      return null;
    try {
      return (await request.json()) as {
        provider?: unknown;
        model?: unknown;
        apiKey?: unknown;
      };
    } catch {
      return null;
    }
  }

  routes.get("/", async (context) =>
    context.json(await current(context.var.actor.id)),
  );

  routes.get("/providers", async (context) => {
    const deployment = deps.deployment();
    let models = [
      { id: deployment.defaultModel, label: deployment.defaultModel },
    ];
    try {
      const listed = await deps.catalogue.available();
      if (listed.provider === deployment.provider && listed.models.length > 0)
        models = listed.models.map((model) => ({
          id: model.id,
          label: model.label,
        }));
    } catch {
      // The picker still works with the default; the catalogue is best-effort here.
    }
    return context.json(
      providerListings({
        perPersonKey: deps.byokEnabled(),
        deployment: { provider: deployment.provider, models },
      }),
    );
  });

  routes.put("/", async (context) => {
    context.header("Cache-Control", "no-store");
    if (!deps.byokEnabled())
      return context.json({ error: "byok_disabled" }, 403);
    const body = await readBody(context.req.raw);
    if (
      !body ||
      typeof body.provider !== "string" ||
      typeof body.model !== "string" ||
      !body.model.trim() ||
      (body.apiKey !== undefined && typeof body.apiKey !== "string")
    )
      return context.json({ error: "provider_and_model_required" }, 400);
    if (!isPersonal(body.provider))
      return context.json({ error: "provider_not_available" }, 422);
    const provider = body.provider;
    const model = body.model.trim();
    const apiKey =
      typeof body.apiKey === "string" && body.apiKey.trim()
        ? body.apiKey.trim()
        : await deps.store.keyFor(context.var.actor.id);
    if (!apiKey) return context.json({ error: "api_key_required" }, 422);

    const tested = await testProviderKey(provider, apiKey, model, {
      environment: deps.environment,
      fetch: deps.fetch,
    });
    if (tested.outcome === "invalid")
      return context.json({ error: "invalid_api_key" }, 400);
    if (tested.outcome === "no_balance")
      return context.json(
        { error: "insufficient_quota", detail: tested.detail },
        402,
      );
    if (tested.outcome === "model_not_found")
      return context.json(
        { error: "model_not_available", models: tested.models },
        422,
      );
    if (tested.outcome === "unreachable")
      return context.json({ error: "provider_unreachable" }, 502);

    try {
      await deps.store.save(context.var.actor.id, { provider, model, apiKey });
    } catch (error) {
      if (error instanceof Error && error.message === "api_key_required")
        return context.json({ error: "api_key_required" }, 422);
      throw error;
    }
    return context.json(await current(context.var.actor.id));
  });

  routes.delete("/", async (context) => {
    await deps.store.clear(context.var.actor.id);
    return context.body(null, 204);
  });

  return routes;
}
