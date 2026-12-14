/**
 * Fixed provider endpoints: a profile or a request cannot choose where its key is sent.
 *
 * TWO KINDS OF PROBE, and the difference is the whole of #129's command-code bug.
 *
 * A `models` probe reads the provider's catalogue. It is only usable as a key check when that
 * catalogue is PRIVATE — that is, when a control key is refused — because the check proves the key
 * by comparing what the endpoint says about a key that cannot be real with what it says about the
 * person's. `openai-api` answers 401 to junk, so it works.
 *
 * A `chat` probe sends one throwaway request to the endpoint the key actually calls. That is the only
 * honest check when the catalogue is public: CommandCode answers `200` to `GET /models` with NO key
 * at all, so every key "passed" the control, the control was counted as unreachable, and the person
 * was told their working key could not be verified. A public catalogue can never prove a key; a
 * refusal from the chat endpoint proves it, and an `ok` proves it too — the point is that the answer
 * DIFFERS between a junk key and a real one.
 */
type Probe =
  | { url: string; mode?: "anthropic" | "google"; kind: "models" }
  | {
      url: string;
      /** The model a throwaway chat names. Cheap, and one every account of the provider can reach. */
      model: string;
      /** One token, so the probe costs the smallest amount the provider will sell. */
      kind: "chat";
    };

const models = (url: string, mode?: "anthropic" | "google"): Probe => ({
  url,
  mode,
  kind: "models",
});

const PROBES: Record<string, Probe> = {
  "openai-api": models("https://api.openai.com/v1/models"),
  anthropic: models("https://api.anthropic.com/v1/models", "anthropic"),
  minimax: models("https://api.minimax.io/anthropic/v1/models", "anthropic"),
  "minimax-cn": models(
    "https://api.minimaxi.com/anthropic/v1/models",
    "anthropic",
  ),
  openrouter: models("https://openrouter.ai/api/v1/key"),
  deepseek: models("https://api.deepseek.com/v1/models"),
  xai: models("https://api.x.ai/v1/models"),
  gemini: models(
    "https://generativelanguage.googleapis.com/v1beta/models",
    "google",
  ),
  groq: models("https://api.groq.com/openai/v1/models"),
  mistral: models("https://api.mistral.ai/v1/models"),
  "kimi-coding": models("https://api.moonshot.ai/v1/models"),
  "kimi-coding-cn": models("https://api.moonshot.cn/v1/models"),
  zai: models("https://api.z.ai/api/paas/v4/models"),
  "opencode-go": models("https://opencode.ai/zen/go/v1/models"),
  "opencode-zen": models("https://opencode.ai/zen/v1/models"),
  stepfun: models("https://api.stepfun.ai/step_plan/v1/models"),
  arcee: models("https://api.arcee.ai/api/v1/models"),
  gmi: models("https://api.gmi-serving.com/v1/models"),
  actual: models("https://api.actual.inc/v1/models"),
  alibaba: models(
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
  ),
  "alibaba-cn": models(
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
  ),
  "alibaba-coding-plan": models(
    "https://coding-intl.dashscope.aliyuncs.com/v1/models",
  ),
  "alibaba-coding-plan-cn": models(
    "https://coding.dashscope.aliyuncs.com/v1/models",
  ),
  "alibaba-token-plan": models(
    "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models",
  ),
  "alibaba-token-plan-cn": models(
    "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models",
  ),
  nvidia: models("https://integrate.api.nvidia.com/v1/models"),
  "ai-gateway": models("https://ai-gateway.vercel.sh/v1/models"),
  kilocode: models("https://api.kilo.ai/api/gateway/models"),
  huggingface: models("https://huggingface.co/api/whoami-v2"),
  xiaomi: models("https://api.xiaomimimo.com/v1/models"),
  "tencent-tokenhub": models("https://tokenhub.tencentmaas.com/v1/models"),
  "ollama-cloud": models("https://ollama.com/api/whoami"),
  /*
   * COMMANDCODE'S CATALOGUE IS PUBLIC (#129). `GET /provider/v1/models` answers 200 with no key and
   * with any key, so it cannot tell a real key from a control one — and the old probe, which
   * required the control to be REFUSED, read that as "unreachable" and rejected every working key.
   * The chat endpoint does refuse junk (`401 authentication_error`), so the proof moved there. The
   * model is a cheap Claude one the catalogue always lists.
   */
  commandcode: {
    url: "https://api.commandcode.ai/provider/v1/messages",
    model: "claude-sonnet-5",
    kind: "chat",
  },
  "commandcode-anthropic": {
    url: "https://api.commandcode.ai/provider/v1/messages",
    model: "claude-sonnet-5",
    kind: "chat",
  },
  deepinfra: models("https://api.deepinfra.com/v1/openai/models"),
  fireworks: models("https://api.fireworks.ai/inference/v1/models"),
  "meta-ai": models("https://api.meta.ai/v1/models"),
  "nebius-token-factory": models(
    "https://api.tokenfactory.nebius.com/v1/models",
  ),
  novita: models("https://api.novita.ai/v1/models"),
  router: models("https://api.router.com/v1/models"),
  upstage: models("https://api.upstage.ai/v1/models"),
};

export const supportsProbe = (provider: string) =>
  Object.hasOwn(PROBES, provider);

/** The headers a probe of this shape sends. Never logged, never echoed back. */
function headersFor(
  spec: Probe,
  value: string,
  json = false,
): Record<string, string> {
  const base: Record<string, string> = json
    ? { "content-type": "application/json" }
    : {};
  if (spec.kind === "chat")
    return {
      ...base,
      "x-api-key": value,
      authorization: `Bearer ${value}`,
      accept: "application/json",
      "anthropic-version": "2023-06-01",
    };
  if (spec.mode === "anthropic")
    return {
      ...base,
      "x-api-key": value,
      "anthropic-version": "2023-06-01",
      accept: "application/json",
    };
  if (spec.mode === "google")
    return { ...base, "x-goog-api-key": value, accept: "application/json" };
  return {
    ...base,
    authorization: `Bearer ${value}`,
    accept: "application/json",
  };
}

/** A throwaway body for a chat probe: one token, and a message nobody reads back. */
const chatBody = (spec: Extract<Probe, { kind: "chat" }>) =>
  JSON.stringify({
    model: spec.model,
    max_tokens: 1,
    messages: [{ role: "user", content: "ping" }],
  });

/** The provider's machine-readable error type, never the body itself. */
function errorTypeOf(body: string): string | null {
  if (!body) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const nested = record.error;
    const holder =
      nested && typeof nested === "object"
        ? (nested as Record<string, unknown>)
        : record;
    return typeof holder.type === "string" &&
      /^[a-z_]{1,40}$/i.test(holder.type)
      ? holder.type
      : null;
  } catch {
    return null;
  }
}

/**
 * One structured line per validation, never the key and never the provider's body.
 *
 * The person debugging a refused key needs to know whether the control was refused, what the
 * endpoint answered and whether it was a permission or an authentication error. The key and the
 * body can carry a credential or private account text, so neither is logged.
 */
function logValidation(
  provider: string,
  controlStatus: number,
  status: number,
  errorType: string | null,
): void {
  console.info(
    JSON.stringify({
      type: "model-account-validation",
      provider,
      controlStatus,
      status,
      errorType,
    }),
  );
}

/**
 * Prove a key against a fixed endpoint. The result is the closed vocabulary the routes answer with.
 *
 * A PUBLIC CATALOGUE IS STILL A USABLE PROBE, just a different one: nothing in the catalogue proves
 * the key, so a `chat` probe is used instead and an `ok` from it proves the key by itself. For a
 * private catalogue the control is what proves the endpoint can reject, and the person's key is
 * then read against it.
 */
export async function validateAccountKey(
  provider: string,
  key: string,
  request: typeof fetch = fetch,
) {
  const spec = PROBES[provider];
  if (!spec) return "unsupported" as const;
  const timeout = () => AbortSignal.timeout(15_000);

  if (spec.kind === "chat") {
    /*
     * The control must be REFUSED here too, for the same reason as below: an endpoint that accepts
     * anything says nothing about the person's key. CommandCode refuses junk on this path with 401;
     * a 403 here is not proof that the endpoint can tell keys apart, so it is unreachable.
     *
     * A 403 ON THE PERSON'S KEY IS NOT ALWAYS A BAD KEY (#255). CommandCode answers 403
     * `permission_error` / `MODEL_NOT_IN_PLAN` when the key is valid but its plan does not include
     * the probe's model. That body is the proof the key authenticated; the model list is the only
     * part this deployment cannot choose (every `/messages` model is a premium Claude one). A 401,
     * or a 403 whose body is authentication_error or unreadable, stays invalid.
     */
    let controlStatus = 0;
    try {
      const control = await request(spec.url, {
        method: "POST",
        headers: headersFor(spec, "openbot-invalid-control-key", true),
        body: chatBody(spec),
        redirect: "error",
        signal: timeout(),
      });
      controlStatus = control.status;
      const controlBody = await control.text().catch(() => "");
      const controlError = errorTypeOf(controlBody);
      if (controlStatus !== 401) {
        logValidation(provider, controlStatus, 0, controlError);
        return "unreachable" as const;
      }
      const response = await request(spec.url, {
        method: "POST",
        headers: headersFor(spec, key, true),
        body: chatBody(spec),
        redirect: "error",
        signal: timeout(),
      });
      const status = response.status;
      const body = await response.text().catch(() => "");
      const errorType = errorTypeOf(body);
      const finish = (
        result: "ok" | "invalid" | "no_balance" | "unreachable",
      ) => {
        logValidation(provider, controlStatus, status, errorType);
        return result;
      };
      if (status === 401) return finish("invalid");
      if (status === 403) {
        if (errorType === "permission_error" || /MODEL_NOT_IN_PLAN/i.test(body))
          return finish("ok");
        return finish("invalid");
      }
      if (status === 402) return finish("no_balance");
      if (status === 429) return finish("ok");
      if (!response.ok) return finish("unreachable");
      return finish("ok");
    } catch {
      logValidation(provider, controlStatus, 0, "network");
      return "unreachable" as const;
    }
  }

  const headers = (value: string) => headersFor(spec, value);
  try {
    const control = await request(spec.url, {
      headers: headers("openbot-invalid-control-key"),
      redirect: "error",
      signal: timeout(),
    });
    const controlStatus = control.status;
    await control.body?.cancel().catch(() => undefined);
    if (
      controlStatus !== 401 &&
      controlStatus !== 403 &&
      !((spec.mode === "google" || provider === "xai") && controlStatus === 400)
    ) {
      logValidation(provider, controlStatus, 0, null);
      return "unreachable" as const;
    }
    const response = await request(spec.url, {
      headers: headers(key),
      redirect: "error",
      signal: timeout(),
    });
    const status = response.status;
    await response.body?.cancel().catch(() => undefined);
    const finish = (
      result: "ok" | "invalid" | "no_balance" | "unreachable",
    ) => {
      logValidation(provider, controlStatus, status, null);
      return result;
    };
    if (status === 401 || status === 403 || status === 400)
      return finish("invalid");
    if (status === 402) return finish("no_balance");
    if (!response.ok) return finish("unreachable");
    return finish("ok");
  } catch {
    return "unreachable" as const;
  }
}
