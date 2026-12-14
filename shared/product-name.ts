/**
 * The product's own name, as the deployment's package calls it (`tenant.product_name`), for the
 * words a Bot's prompt says about the platform it runs on ("OpenBot asks the person before it
 * happens"). A Bot repeats what it is told: told "OpenBot", it answers "I am OpenBot" to a person
 * who bought Turno, so the prompt is a screen like any other.
 *
 * The prompt text is written once, in the upstream name. This swaps it on the way out, the way the
 * app's `brandText` does for the interface. The server sets the name once at start, from the package
 * it loaded; until then, and in a process that never sets it, the text goes out as written.
 */
const UPSTREAM = "OpenBot";

let current = UPSTREAM;

export function setProductName(name: string): void {
  current = name.trim() || UPSTREAM;
}

export function productName(): string {
  return current;
}

/**
 * The upstream name read as a word of the sentence, and only that: not a package or variable
 * (`@openbot/shared`, `OPENBOT_EDITION`, `openbot-agent-bot`), a path, or part of a longer word.
 * `OpenBot's` and `OpenBot desktop` read as the name.
 */
const AS_A_WORD = /(?<![\w@./:-])OpenBot(?![\w-]|\.\w|\/)/g;

export function brandPrompt(text: string, name: string = current): string {
  return name === UPSTREAM ? text : text.replace(AS_A_WORD, () => name);
}
