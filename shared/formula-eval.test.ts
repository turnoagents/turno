import { describe, expect, test } from "bun:test";
import { evaluateFormula, validateFormulaSyntax } from "./formula-eval";

describe("Calculator formula evaluator (#774)", () => {
  test("evaluates valid arithmetic expressions, precedence, parentheses, and variables", () => {
    expect(evaluateFormula("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
    expect(evaluateFormula("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
    expect(
      evaluateFormula("price * qty * (1 - discount / 100)", {
        price: 150,
        qty: 4,
        discount: 10,
      }),
    ).toEqual({ ok: true, value: 540 });
    expect(
      evaluateFormula("round(sum(a, b, c) / 3, 2)", { a: 10, b: 20, c: 25 }),
    ).toEqual({
      ok: true,
      value: 18.33,
    });
    expect(evaluateFormula("2 ^ 3 + -1")).toEqual({ ok: true, value: 7 });
  });

  test("rejects division and modulo by zero cleanly", () => {
    const div = evaluateFormula("revenue / months", {
      revenue: 1000,
      months: 0,
    });
    expect(div.ok).toBe(false);
    if (!div.ok) expect(div.code).toBe("division_by_zero");

    const mod = evaluateFormula("10 % 0");
    expect(mod.ok).toBe(false);
    if (!mod.ok) expect(mod.code).toBe("division_by_zero");
  });

  test("refuses code injection, prototype access, quotes, and unknown functions", () => {
    const attacks = [
      "process.exit(1)",
      'constructor.constructor("return process")()',
      "__proto__",
      'eval("1+1")',
      "1; alert(1)",
      '"hello"',
      "a['b']",
      "globalThis",
      'Function("return 1")()',
    ];
    for (const attack of attacks) {
      const res = evaluateFormula(attack, { a: 1 });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect([
          "unsafe_expression",
          "unknown_function",
          "syntax_error",
        ]).toContain(res.code);
      }
    }
  });

  test("validates syntax against allowed variables", () => {
    expect(validateFormulaSyntax("a + b * 2", new Set(["a", "b"])).ok).toBe(
      true,
    );
    const unknown = validateFormulaSyntax("a + secret", new Set(["a"]));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).toBe("unknown_variable");
  });
});
