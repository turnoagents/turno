/**
 * The OpenBot model spelling the Turno runtime can run, or null when nothing here offers it.
 *
 * ONE MAPPING FOR BOTH IMPORTERS. The CLI that reads `openbot.db` and the package reader both came
 * to their own copy of this decision; the team's Claude and CommandCode agents exposed the drift.
 * `commandcode` and `commandcode-claude` were unknown, and a `claude-code/...` provider prefix was
 * not read, so those agents silently fell to the default model even though Turno has the account.
 *
 * The provider is what the source names; the model is kept as the source spells it, except Claude's
 * dotted versions (`claude-sonnet-5.5`), which Turno lists with hyphens. `commandcode-claude` is the
 * OpenBot name for the CommandCode account that serves Claude; Turno calls that account
 * `commandcode-anthropic`.
 */
export type MappedModel = {
  provider: string;
  model: string;
  effort?: string;
};

const CLAUDE = /^claude[-.]/i;

function claudeModel(model: string): string {
  return model.replaceAll(".", "-");
}

function effortOf(effort: string | null): { effort?: string } {
  const value = effort?.trim().toLowerCase();
  return value ? { effort: value } : {};
}

export function mapModel(
  raw: string | null,
  effort: string | null,
): MappedModel | null {
  const value = raw?.trim();
  if (!value) return null;
  const slash = value.indexOf("/");
  const rawProvider = slash < 0 ? "" : value.slice(0, slash);
  const provider = rawProvider.trim().toLowerCase();
  const model = slash < 0 ? value : value.slice(slash + 1);
  if (!model) return null;

  if (provider === "opencode-go")
    return { provider: "opencode-go", model, ...effortOf(effort) };

  if (provider === "commandcode")
    return { provider: "commandcode", model, ...effortOf(effort) };

  if (provider === "commandcode-claude" || provider === "commandcode-anthropic")
    return {
      provider: "commandcode-anthropic",
      model: claudeModel(model),
      ...effortOf(effort),
    };

  if (
    provider === "anthropic" ||
    provider === "claude" ||
    provider === "claude-code"
  )
    return CLAUDE.test(model)
      ? {
          provider: "claude-code",
          model: claudeModel(model),
          ...effortOf(effort),
        }
      : null;

  /*
   * `codex` IS THE OPENAI ACCOUNT, NOT A MODEL OF ITS OWN. Lume's `gpt-6-luna` exists in Turno
   * under `openai`; the old OpenBot spelled the account `codex` in `provider` and the model
   * standalone. Read as "no equivalent", the agent fell to the default model for nothing.
   */
  if (
    provider === "openai" ||
    provider === "openai-codex" ||
    provider === "codex"
  )
    return { provider: "openai", model, ...effortOf(effort) };

  if (!provider && CLAUDE.test(value))
    return {
      provider: "claude-code",
      model: claudeModel(value),
      ...effortOf(effort),
    };

  /* An old OpenBot DeepSeek agent with no provider prefix was an OpenCode Go model. */
  if (!provider && /^deepseek[-.]/i.test(value))
    return { provider: "opencode-go", model: value, ...effortOf(effort) };

  return null;
}

/**
 * THE MODEL AN IMPORTED BOT MAY KEEP (#544).
 *
 * A mapping is only a spelling the runtime knows; it is not a promise that this deployment can
 * answer on it. An agent imported from OpenBot arrives naming, say, Claude Opus on a plan the
 * person never connected here, and the first message after the import was refused for a model
 * outside their account. So a model is kept only when an account of that provider is connected;
 * otherwise the Bot is imported without a model and runs on the catalogue's default — which the
 * server now guarantees is reachable.
 *
 * Returns null when nothing may be kept, which is the same "no model saved" state a Bot created
 * without a choice has.
 */
export function importedModel(
  mapped: MappedModel | null,
  connected: (provider: string) => boolean,
): MappedModel | null {
  if (!mapped) return null;
  return connected(mapped.provider) ? mapped : null;
}
