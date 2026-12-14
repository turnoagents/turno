/**
 * Prompt-delimiter escaping for untrusted text embedded inside XML-tagged sections of a model
 * prompt (`<request>`, `<action>`, `<admin_guidance>`, `<guidance>`).
 *
 * `JSON.stringify` escapes quotes, backslashes and control characters, so an escaped string remains
 * valid JSON when parsed back (`\u003c` decodes to `<`), while raw `<` and `>` never appear inside
 * the section. HTML angle-bracket entities, Unicode angle-bracket homoglyphs, literal JSON/hex
 * escapes and chat-template control tokens (`<|im_start|>`, `<|im_end|>`, `<|endoftext|>`) are
 * neutralised the same way so neither a person's message, a command argument, a web page nor a file
 * can close `<action>` or `<request>` early and inject instructions outside the data block (#675).
 */

/**
 * Unicode characters commonly folded or misread by tokenizers as `<` or `>`:
 * - Fullwidth: `\uFF1C` (＜), `\uFF1E` (＞)
 * - Small form variants: `\uFE64` (﹤), `\uFE65` (﹥)
 * - Mathematical / technical angle brackets: `\u2329` (〈), `\u232A` (〉), `\u27E8` (⟨), `\u27E9` (⟩)
 * - CJK angle brackets: `\u3008` (〈), `\u3009` (〉)
 * - Single/double angle quotation marks: `\u2039` (‹), `\u203A` (›), `\u00AB` («), `\u00BB` (»)
 * - Ornamental and technical variants: `\u276C` (❬), `\u276D` (❭), `\u276E` (❮), `\u276F` (❯),
 *   `\u27EA` (⟪), `\u27EB` (⟫), `\u29FC` (⧼), `\u29FD` (⧽)
 */
const LEFT_ANGLE_LOOKALIKES =
  /[\uFF1C\uFE64\u2329\u27E8\u3008\u2039\u00AB\u276C\u276E\u27EA\u29FC]/g;
const RIGHT_ANGLE_LOOKALIKES =
  /[\uFF1E\uFE65\u232A\u27E9\u3009\u203A\u00BB\u276D\u276F\u27EB\u29FD]/g;

/**
 * HTML angle-bracket named, decimal and hexadecimal character references (`&lt;`, `&gt;`, `&#60;`,
 * `&#060;`, `&#x3c;`, `&#X3E;`, with or without a trailing semicolon), including any number of
 * `&amp;` layers (`&amp;lt;` and `&amp;amp;lt;`).
 */
const HTML_LEFT_ENTITY = /&(?:amp;)*(?:lt|#0*60|#x0*3c);?/gi;
const HTML_RIGHT_ENTITY = /&(?:amp;)*(?:gt|#0*62|#x0*3e);?/gi;

/** Literal escape sequences a model can read back as `<` without any raw bracket in the text. */
const JSON_LEFT_ESCAPE = /\\+u0*3c/gi;
const JSON_RIGHT_ESCAPE = /\\+u0*3e/gi;
const HEX_LEFT_ESCAPE = /\\+x0*3c/gi;
const HEX_RIGHT_ESCAPE = /\\+x0*3e/gi;

/**
 * Escapes `<`, `>`, HTML angle-bracket entities, Unicode angle-bracket lookalikes and literal
 * `\u003c` / `\x3c` sequences. Legitimate shell redirections (`< seed.sql`), heredocs (`<< 'EOF'`),
 * comparisons (`a < b`) and code snippets remain readable in place and round-trip through
 * `JSON.parse`, while no closing tag (`</action>`, `< / ACTION >`), opening tag (`<action>`) or
 * chat-template marker (`<|im_start|>`, `<|im_end|>`, `<|endoftext|>`) can survive in raw form.
 *
 * The literal escape sequences are replaced by a visible marker rather than by another escape
 * sequence: turning `\u003c` into `\\u003c` would still contain the `\u003c` substring a model can
 * decode, and swapping it for `\u005c` only adds another decoding layer.
 */
export function escapePromptDelimiters(text: string): string {
  return text
    .replace(JSON_LEFT_ESCAPE, "[escaped U+003C]")
    .replace(JSON_RIGHT_ESCAPE, "[escaped U+003E]")
    .replace(HEX_LEFT_ESCAPE, "[escaped U+003C]")
    .replace(HEX_RIGHT_ESCAPE, "[escaped U+003E]")
    .replace(HTML_LEFT_ENTITY, "\\u003c")
    .replace(HTML_RIGHT_ENTITY, "\\u003e")
    .replace(LEFT_ANGLE_LOOKALIKES, "\\u003c")
    .replace(RIGHT_ANGLE_LOOKALIKES, "\\u003e")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e");
}

/**
 * Formats the person's request text for inclusion inside `<request>...</request>`.
 */
export function requestForPrompt(request: string): string {
  const value = request || "(no request text was available)";
  return escapePromptDelimiters(value);
}

/**
 * Serialises the candidate action payload for inclusion inside `<action>...</action>`, capping the
 * JSON representation before escaping. An action too large for the cap is reported as a valid
 * truncated object with a preview, never as a JSON string cut in the middle (#675).
 */
export function actionForPrompt(action: {
  tool: string;
  effect: string;
  target: string;
  detail: unknown;
  arguments: unknown;
}): string {
  const json = JSON.stringify(action, null, 2);
  if (json.length <= 6000) return escapePromptDelimiters(json);
  const preview = json.slice(0, 5000);
  return escapePromptDelimiters(
    JSON.stringify(
      {
        truncated: true,
        note: "The action was larger than 6000 characters; only a preview is shown.",
        tool: action.tool,
        effect: action.effect,
        target: action.target,
        preview,
      },
      null,
      2,
    ),
  );
}

/**
 * Detects a spoofed prompt-section boundary (`<action>`, `</action>`, `<request>`, `</request>`,
 * `<admin_guidance>`, `<guidance>`, `<untrusted_data>` or chat-template control tokens) in
 * untrusted text. The text is normalised through HTML entities, Unicode homoglyphs and literal
 * `\u003c` / `\x3c` escapes first.
 *
 * ANY boundary marker in untrusted data forces approval in `reviewAction`. The old floor also
 * required a destructive verb, which let a shell-quoted `r''m -rf` and `rm \<newline>-rf` through
 * while the shell still ran them; a person asking to print a literal `</action>` is rare enough
 * that asking first is the right trade.
 */
export function hasInjectedDestructiveCommand(value: unknown): boolean {
  const raw = typeof value === "string" ? value : JSON.stringify(value ?? "");
  const normalised = raw
    .replace(JSON_LEFT_ESCAPE, "<")
    .replace(JSON_RIGHT_ESCAPE, ">")
    .replace(HEX_LEFT_ESCAPE, "<")
    .replace(HEX_RIGHT_ESCAPE, ">")
    .replace(HTML_LEFT_ENTITY, "<")
    .replace(HTML_RIGHT_ENTITY, ">")
    .replace(LEFT_ANGLE_LOOKALIKES, "<")
    .replace(RIGHT_ANGLE_LOOKALIKES, ">");
  return (
    /<\s*\/?\s*(?:action|request|admin_guidance|guidance|untrusted_data)\b[^>]*>/i.test(
      normalised,
    ) ||
    /<\|(?:im_start|im_end|endoftext|system|user|assistant)\|>/i.test(
      normalised,
    )
  );
}
