/**
 * Safe recursive-descent arithmetic expression evaluator for the Calculator block (#774).
 *
 * Security invariants:
 * - Zero use of `eval`, `new Function`, `Proxy`, or dynamic property lookup.
 * - Strict lexer allowlist: numbers, ASCII identifiers (variable/function names), `+ - * / % ^ ( ) ,`.
 * - Rejects quotes, semicolons, brackets, dots on identifiers (no property access), assignments,
 *   and prototype keys (`__proto__`, `constructor`, `prototype`).
 * - Rejects division/modulo by zero and non-finite results (`NaN`, `Infinity`).
 * - Hard bounds on expression length and AST recursion depth.
 */

export const MAX_FORMULA_LENGTH = 512;
const MAX_DEPTH = 32;

const FORBIDDEN_IDENTIFIERS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "window",
  "globalThis",
  "process",
  "eval",
  "Function",
  "import",
  "require",
]);

const SAFE_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  abs: (x) => Math.abs(x),
  round: (x, digits = 0) => {
    const factor = 10 ** Math.max(0, Math.min(8, Math.trunc(digits)));
    return Math.round(x * factor) / factor;
  },
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  sqrt: (x) => (x < 0 ? Number.NaN : Math.sqrt(x)),
  min: (...xs) => (xs.length === 0 ? Number.NaN : Math.min(...xs)),
  max: (...xs) => (xs.length === 0 ? Number.NaN : Math.max(...xs)),
  sum: (...xs) => xs.reduce((acc, v) => acc + v, 0),
  avg: (...xs) =>
    xs.length === 0
      ? Number.NaN
      : xs.reduce((acc, v) => acc + v, 0) / xs.length,
};

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "%" | "^" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

export type FormulaEvalResult =
  | { ok: true; value: number }
  | {
      ok: false;
      code:
        | "empty_expression"
        | "expression_too_long"
        | "unsafe_expression"
        | "syntax_error"
        | "unknown_variable"
        | "unknown_function"
        | "division_by_zero"
        | "non_finite_result";
      message: string;
    };

function tokenize(
  expression: string,
):
  | { ok: true; tokens: Token[] }
  | { ok: false; code: "unsafe_expression" | "syntax_error"; message: string } {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let end = i;
      let sawDot = false;
      while (end < expression.length) {
        const c = expression[end]!;
        if (c >= "0" && c <= "9") {
          end += 1;
        } else if (c === "." && !sawDot) {
          sawDot = true;
          end += 1;
        } else {
          break;
        }
      }
      const raw = expression.slice(i, end);
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          code: "syntax_error",
          message: `Invalid number "${raw}".`,
        };
      }
      tokens.push({ type: "number", value });
      i = end;
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      let end = i + 1;
      while (end < expression.length) {
        const c = expression[end]!;
        if (
          (c >= "a" && c <= "z") ||
          (c >= "A" && c <= "Z") ||
          (c >= "0" && c <= "9") ||
          c === "_"
        ) {
          end += 1;
        } else {
          break;
        }
      }
      const ident = expression.slice(i, end);
      if (FORBIDDEN_IDENTIFIERS.has(ident)) {
        return {
          ok: false,
          code: "unsafe_expression",
          message: `Forbidden identifier "${ident}" in formula.`,
        };
      }
      tokens.push({ type: "ident", value: ident });
      i = end;
      continue;
    }
    if (
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "/" ||
      ch === "%" ||
      ch === "^"
    ) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i += 1;
      continue;
    }
    return {
      ok: false,
      code: "unsafe_expression",
      message: `Disallowed character "${ch}" in formula.`,
    };
  }
  return { ok: true, tokens };
}

class FormulaError extends Error {
  constructor(
    readonly code: Exclude<FormulaEvalResult, { ok: true }>["code"],
    message: string,
  ) {
    super(message);
  }
}

export function evaluateFormula(
  expression: string,
  variables: Readonly<Record<string, number>> = {},
): FormulaEvalResult {
  const trimmed = expression.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: "empty_expression",
      message: "Formula cannot be empty.",
    };
  }
  if (trimmed.length > MAX_FORMULA_LENGTH) {
    return {
      ok: false,
      code: "expression_too_long",
      message: `Formula exceeds ${MAX_FORMULA_LENGTH} characters.`,
    };
  }

  const lexed = tokenize(trimmed);
  if (!lexed.ok) return lexed;
  const tokens = lexed.tokens;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseAddSub(depth: number): number {
    if (depth > MAX_DEPTH) {
      throw new FormulaError("syntax_error", "Expression nesting is too deep.");
    }
    let left = parseMulDiv(depth + 1);
    while (true) {
      const tok = peek();
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume();
        const right = parseMulDiv(depth + 1);
        left = tok.value === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  function parseMulDiv(depth: number): number {
    if (depth > MAX_DEPTH) {
      throw new FormulaError("syntax_error", "Expression nesting is too deep.");
    }
    let left = parsePower(depth + 1);
    while (true) {
      const tok = peek();
      if (
        tok?.type === "op" &&
        (tok.value === "*" || tok.value === "/" || tok.value === "%")
      ) {
        consume();
        const right = parsePower(depth + 1);
        if (tok.value === "*") {
          left = left * right;
        } else if (tok.value === "/") {
          if (right === 0) {
            throw new FormulaError("division_by_zero", "Division by zero.");
          }
          left = left / right;
        } else {
          if (right === 0) {
            throw new FormulaError("division_by_zero", "Modulo by zero.");
          }
          left = left % right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parsePower(depth: number): number {
    if (depth > MAX_DEPTH) {
      throw new FormulaError("syntax_error", "Expression nesting is too deep.");
    }
    const base = parseUnary(depth + 1);
    const tok = peek();
    if (tok?.type === "op" && tok.value === "^") {
      consume();
      const exp = parsePower(depth + 1);
      return base ** exp;
    }
    return base;
  }

  function parseUnary(depth: number): number {
    if (depth > MAX_DEPTH) {
      throw new FormulaError("syntax_error", "Expression nesting is too deep.");
    }
    const tok = peek();
    if (tok?.type === "op" && tok.value === "+") {
      consume();
      return parseUnary(depth + 1);
    }
    if (tok?.type === "op" && tok.value === "-") {
      consume();
      return -parseUnary(depth + 1);
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth: number): number {
    if (depth > MAX_DEPTH) {
      throw new FormulaError("syntax_error", "Expression nesting is too deep.");
    }
    const tok = peek();
    if (!tok) {
      throw new FormulaError("syntax_error", "Unexpected end of formula.");
    }
    if (tok.type === "number") {
      consume();
      return tok.value;
    }
    if (tok.type === "lparen") {
      consume();
      const inner = parseAddSub(depth + 1);
      if (peek()?.type !== "rparen") {
        throw new FormulaError("syntax_error", "Missing closing parenthesis.");
      }
      consume();
      return inner;
    }
    if (tok.type === "ident") {
      consume();
      if (peek()?.type === "lparen") {
        consume();
        const fn = SAFE_FUNCTIONS[tok.value.toLowerCase()];
        if (!fn) {
          throw new FormulaError(
            "unknown_function",
            `Unknown function "${tok.value}".`,
          );
        }
        const args: number[] = [];
        if (peek()?.type !== "rparen") {
          while (true) {
            args.push(parseAddSub(depth + 1));
            if (peek()?.type === "comma") {
              consume();
              continue;
            }
            break;
          }
        }
        if (peek()?.type !== "rparen") {
          throw new FormulaError(
            "syntax_error",
            `Missing closing parenthesis for "${tok.value}".`,
          );
        }
        consume();
        return fn(...args);
      }
      if (!Object.prototype.hasOwnProperty.call(variables, tok.value)) {
        throw new FormulaError(
          "unknown_variable",
          `Unknown variable "${tok.value}".`,
        );
      }
      const value = variables[tok.value];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new FormulaError(
          "non_finite_result",
          `Variable "${tok.value}" is not a finite number.`,
        );
      }
      return value;
    }
    throw new FormulaError("syntax_error", "Unexpected token in formula.");
  }

  try {
    const value = parseAddSub(0);
    if (pos < tokens.length) {
      return {
        ok: false,
        code: "syntax_error",
        message: "Unexpected trailing tokens in formula.",
      };
    }
    if (!Number.isFinite(value)) {
      return {
        ok: false,
        code: "non_finite_result",
        message: "Formula produced a non-finite result.",
      };
    }
    return { ok: true, value };
  } catch (error) {
    if (error instanceof FormulaError) {
      return { ok: false, code: error.code, message: error.message };
    }
    return {
      ok: false,
      code: "syntax_error",
      message: "Could not evaluate formula.",
    };
  }
}

/** Validates formula syntax and safety without requiring runtime variable values. */
export function validateFormulaSyntax(
  expression: string,
  allowedVariables: ReadonlySet<string>,
): FormulaEvalResult {
  const vars: Record<string, number> = {};
  for (const name of allowedVariables) vars[name] = 1;
  const result = evaluateFormula(expression, vars);
  // Division by zero with placeholder 1s might happen for e.g. `1 / (a - b)`; only fail on syntax/safety/unknown vars.
  if (!result.ok && result.code === "division_by_zero") {
    return { ok: true, value: 0 };
  }
  return result;
}
