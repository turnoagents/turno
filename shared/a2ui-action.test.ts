import { describe, expect, test } from "bun:test";
import { A2UI_ACTION_MAX_BYTES, validateA2UIAction } from "./a2ui-action";

describe("validateA2UIAction", () => {
  test("accepts the action CopilotKit sends for a form", () => {
    const verdict = validateA2UIAction({
      version: "1.0",
      action: {
        name: "submit",
        surfaceId: "reserva",
        sourceComponentId: "enviar",
        timestamp: "2026-11-11T12:00:00.000Z",
        context: { nome: "Ana", pessoas: 2 },
      },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.action).toEqual({
      name: "submit",
      surfaceId: "reserva",
      sourceComponentId: "enviar",
      timestamp: "2026-11-11T12:00:00.000Z",
      context: { nome: "Ana", pessoas: 2 },
    });
  });

  test("drops every password, secret and token field, at any depth", () => {
    const verdict = validateA2UIAction({
      action: {
        name: "submit",
        context: {
          nome: "Ana",
          password: "do-not-forward",
          senha: "nao-repassar",
          nested: { apiKey: "k", authorization: "Bearer x", keep: "yes" },
          token: "t",
        },
      },
      password: "top-level",
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(JSON.stringify(verdict.value)).not.toContain("do-not-forward");
    expect(JSON.stringify(verdict.value)).not.toContain("nao-repassar");
    expect(JSON.stringify(verdict.value)).not.toContain("Bearer x");
    expect(JSON.stringify(verdict.value)).toContain("Ana");
    expect(verdict.value).toEqual({
      action: {
        name: "submit",
        context: { nome: "Ana", nested: { keep: "yes" } },
      },
    });
  });

  test("refuses an action over the size cap", () => {
    const verdict = validateA2UIAction({
      action: { text: "x".repeat(A2UI_ACTION_MAX_BYTES) },
    });
    expect(verdict).toEqual({
      ok: false,
      reason: `the form action is larger than ${A2UI_ACTION_MAX_BYTES} bytes`,
    });
  });

  test("refuses something that is not an object", () => {
    expect(validateA2UIAction("submit").ok).toBe(false);
    expect(validateA2UIAction([]).ok).toBe(false);
    expect(validateA2UIAction(null).ok).toBe(false);
  });

  test("refuses a surfaceId that is not a short string", () => {
    expect(validateA2UIAction({ surfaceId: 3 }).ok).toBe(false);
    expect(validateA2UIAction({ surfaceId: "x".repeat(201) }).ok).toBe(false);
  });

  test("refuses an action whose userAction or data is not an object", () => {
    expect(validateA2UIAction({ userAction: "submit" }).ok).toBe(false);
    expect(validateA2UIAction({ data: [] }).ok).toBe(false);
  });
});
