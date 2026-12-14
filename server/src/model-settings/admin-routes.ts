import { defaultModelFor } from "@openbot/shared/model-providers";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import type { RuntimeModel } from "../copilot";
import type { AvailableModels } from "../model-catalogue";
import {
  type createDeploymentModelSettings,
  type DeploymentProvider,
  isInstallationProvider,
  PROVIDER_KEY_VARIABLE,
} from "./deployment";
import { testProviderKey } from "./providers";

/**
 * The installation's provider and model, for the Admin screen.
 *
 * This is not the per-person setting beside it: one decision for every run that has not brought a
 * key of its own. The key is written to the 0600 file `deployment.ts` owns and is never read back
 * into a response. A change applies to runs that start after it; a run already in flight finishes
 * on the model it began with.
 *
 * Google and ChatGPT are listed so the screen can show them, and refused here because the built-in
 * run path drives only OpenAI and Anthropic today. The account route for ChatGPT is the M5b one.
 */
export function createAdminModelSettingsRoutes(deps: {
  store: ReturnType<typeof createDeploymentModelSettings>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  deployment: () => RuntimeModel;
  catalogue: { available: () => Promise<AvailableModels> };
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /**
   * Re-provision the Hermes profiles with the model just saved. Absent when this deployment has no
   * Hermes profiles. A failure is not a failed save: the file is the source of truth for new runs,
   * and the profiles pick the change up on the next sync or restart.
   */
  syncProfiles?: (model: {
    provider: "openai" | "anthropic";
    defaultModel: string;
  }) => Promise<void>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (context, next) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    await next();
  });

  const environment = deps.environment ?? process.env;
  const personal = (
    provider: DeploymentProvider,
  ): provider is "openai" | "anthropic" =>
    provider === "openai" || provider === "anthropic";

  /**
   * Whether the installation's signed-in plan serves this provider.
   *
   * A plan is a credential with no API key: the ChatGPT harness reaches OpenAI's models and the
   * Claude harness reaches Anthropic's. Without this, the screen's own models were refused with
   * `api_key_required` even though the installation was running on the plan.
   */
  const planServes = (
    provider: DeploymentProvider,
    plan: ReturnType<typeof deps.deployment>["plan"],
  ): boolean =>
    (plan?.provider === "chatgpt" && provider === "openai") ||
    (plan?.provider === "claude" && provider === "anthropic");

  const environmentKey = (provider: DeploymentProvider) => {
    if (!isInstallationProvider(provider) || provider === "openai-chatgpt")
      return null;
    const variable =
      PROVIDER_KEY_VARIABLE[provider as keyof typeof PROVIDER_KEY_VARIABLE];
    return environment[variable]?.trim() || null;
  };

  /**
   * A company account model that can be the default: the same `provider/model` the allowlist and
   * the picker use. `openai-chatgpt` is the ChatGPT plan, whose listing names the `openai` vendor;
   * every other account vendor names itself. The model must carry an `account`, so a personal
   * account (absent from `/available`) can never become the deployment's default.
   */
  const accountModel = async (provider: string, model: string) => {
    const listed = await deps.catalogue.available();
    const found = listed.models.find(
      (item) =>
        item.id === model &&
        item.account !== undefined &&
        (provider === "openai-chatgpt"
          ? item.provider === "openai" && item.account.via === "subscription"
          : item.provider === provider),
    );
    return found ?? null;
  };

  async function current() {
    const stored = await deps.store.read();
    const deployment = deps.deployment();
    const provider = stored?.provider ?? deployment.provider;
    const model = stored?.model ?? deployment.defaultModel;
    const key = stored
      ? ((await deps.store.keyFor(provider)) ?? environmentKey(provider))
      : environmentKey(provider);
    const accountBacked = stored?.accountBacked === true;
    return {
      provider,
      model,
      accountBacked,
      credential: {
        status:
          key || accountBacked || planServes(provider, deployment.plan)
            ? ("configured" as const)
            : ("missing" as const),
        updatedAt: stored?.updatedAt.toISOString() ?? null,
      },
      source: stored ? ("admin" as const) : ("env" as const),
      appliesTo: "new-runs" as const,
    };
  }

  routes.get("/", async (context) => context.json(await current()));

  routes.get("/providers", async (context) => {
    const deployment = deps.deployment();
    let models = [
      { id: deployment.defaultModel, label: deployment.defaultModel },
    ];
    try {
      const listed = await deps.catalogue.available();
      // The installation form shows only the installation's own models; account models belong to
      // the default section above and have their own accounts.
      const installationModels = listed.models.filter(
        (model) => model.account === undefined,
      );
      if (
        listed.provider === deployment.provider &&
        installationModels.length > 0
      )
        models = installationModels.map((model) => ({
          id: model.id,
          label: model.label,
        }));
    } catch {
      // The default is enough to save; the catalogue fills the rest when it answers.
    }
    const personalRow = (id: "openai" | "anthropic", label: string) => ({
      id,
      label,
      auth: "api_key" as const,
      available: true,
      models:
        deployment.provider === id && models.length > 0
          ? models
          : [{ id: defaultModelFor(id), label: defaultModelFor(id) }],
    });
    return context.json([
      personalRow("openai", "OpenAI"),
      personalRow("anthropic", "Anthropic (Claude)"),
      {
        id: "google",
        label: "Google",
        auth: "api_key" as const,
        // The built-in run path has no Google driver yet; listed for the screen, refused on save.
        available: false,
        models: [],
      },
      {
        id: "openai-chatgpt",
        label: "ChatGPT",
        auth: "account" as const,
        available: false,
        models: [],
      },
    ]);
  });

  routes.put("/", async (context) => {
    context.header("Cache-Control", "no-store");
    const body = (await context.req.json().catch(() => null)) as {
      provider?: unknown;
      model?: unknown;
      apiKey?: unknown;
    } | null;
    if (
      !body ||
      typeof body.provider !== "string" ||
      typeof body.model !== "string" ||
      !body.model.trim() ||
      (body.apiKey !== undefined && typeof body.apiKey !== "string")
    )
      return context.json({ error: "provider_and_model_required" }, 400);
    const provider = body.provider as DeploymentProvider;
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider))
      return context.json({ error: "provider_not_available" }, 422);
    if (provider === "google")
      return context.json({ error: "provider_not_available" }, 422);
    const model = body.model.trim();
    const stored = await deps.store.read();

    /*
     * An account model is already connected: its listing proves the model, and the proxy holds the
     * credential. `openai-chatgpt` is the ChatGPT plan; any other non-installation provider is the
     * account vendor itself. No key is read, tested or written for these.
     */
    const accountBackedProvider =
      provider === "openai-chatgpt" || !isInstallationProvider(provider);
    if (accountBackedProvider) {
      const found = await accountModel(provider, model).catch(() => null);
      if (!found) return context.json({ error: "model_not_available" }, 422);
      await deps.store.save({ provider, model, accountBacked: true });
      return context.json({
        ...(await current()),
        hermesProfiles: "not_configured",
      });
    }

    if (!personal(provider))
      return context.json({ error: "provider_not_available" }, 422);
    /*
     * A plan is the installation's credential, and it lists the models it can run. Choosing one of
     * them is the same decision as choosing an API-key model, minus the key: validate it against
     * the listing and save it. The plan stays on `runtimeModel`, so runs keep going through the
     * harness while the model name changes.
     */
    const deployment = deps.deployment();
    if (planServes(provider, deployment.plan)) {
      const listed = await deps.catalogue.available().catch(() => null);
      const found = listed?.models.find(
        (item) => item.id === model && item.account === undefined,
      );
      if (found) {
        await deps.store.save({ provider, model });
        return context.json({
          ...(await current()),
          hermesProfiles: "not_configured",
        });
      }
    }
    const apiKey =
      (typeof body.apiKey === "string" && body.apiKey.trim()
        ? body.apiKey.trim()
        : stored?.provider === provider
          ? await deps.store.keyFor(provider)
          : null) ?? environmentKey(provider);
    if (!apiKey) {
      // An OpenAI/Anthropic key default with no installation key can still be served by a company
      // account of that vendor; use it rather than refusing a model `/available` listed.
      const found = await accountModel(provider, model).catch(() => null);
      if (found) {
        await deps.store.save({ provider, model, accountBacked: true });
        return context.json({
          ...(await current()),
          hermesProfiles: "not_configured",
        });
      }
      return context.json({ error: "api_key_required" }, 422);
    }

    const tested = await testProviderKey(provider, apiKey, model, {
      environment,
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
    await deps.store.save({
      provider,
      model,
      apiKey,
      accountBacked: false,
    });
    let hermesProfiles: "synced" | "next_restart" | "not_configured" =
      "not_configured";
    if (deps.syncProfiles) {
      try {
        await deps.syncProfiles({
          provider: provider as "openai" | "anthropic",
          defaultModel: model,
        });
        hermesProfiles = "synced";
      } catch {
        // The save succeeded; the profiles keep the old model until the next sync or restart.
        hermesProfiles = "next_restart";
      }
    }
    return context.json({ ...(await current()), hermesProfiles });
  });

  routes.delete("/credential", async (context) => {
    const provider = context.req.query("provider") as
      | DeploymentProvider
      | undefined;
    if (
      !provider ||
      !isInstallationProvider(provider) ||
      provider === "openai-chatgpt"
    )
      return context.json({ error: "provider_not_available" }, 422);
    await deps.store.clearCredential(provider);
    return context.body(null, 204);
  });

  return routes;
}
