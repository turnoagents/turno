/**
 * A test-only preload: point the account proxy's Codex upstream at the fake model.
 *
 * `PROXY_UPSTREAMS` is the fixed host each provider's calls go to; a test cannot reach the real
 * ChatGPT backend, and it must not. The e2e starts the fake model and sets `E2E_FAKE_MODEL_URL`;
 * this preload runs before the server imports the supervisor, so the map is already the fake when
 * the first profile proxy starts. No product code and no environment of a real deployment change.
 */
import { PROXY_UPSTREAMS } from "../../server/src/model-accounts/profile-proxy";

const fake = process.env.E2E_FAKE_MODEL_URL?.trim();
if (fake) {
  const base = fake.replace(/\/+$/, "");
  // The proxy appends /responses, so the base ends at /v1, as the real Codex base does not.
  (PROXY_UPSTREAMS as Record<string, string>)["openai-codex"] = base.endsWith(
    "/v1",
  )
    ? base
    : `${base}/v1`;
  /*
   * CommandCode's OpenAI-compatible chat line, for the plan-refusal proof (#381 R03). The proxy
   * appends /chat/completions; the fixture answers that model with the provider's real 403.
   */
  (PROXY_UPSTREAMS as Record<string, string>)["commandcode"] = base;
}
