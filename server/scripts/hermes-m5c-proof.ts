#!/usr/bin/env bun
/**
 * M5c proof: the Claude Code ACP client against a fake ACP agent.
 *
 * No network, no Claude account and no real CLI. The fake agent records the initialize
 * capabilities, the session/new MCP server, the prompt, the child environment and the responses to
 * one native permission (must be denied) and one Platform MCP permission (must be allowed).
 *
 * It needs a Python that can import Hermes's `agent.acp_client` (which imports `openai`). Point
 * M5C_HERMES_PYTHON at it and M5C_HERMES_SOURCE at the Hermes checkout:
 *
 *   M5C_HERMES_PYTHON=/tmp/m5c-venv/bin/python \
 *   M5C_HERMES_SOURCE=$HOME/.hermes/hermes-agent \
 *   M5C_EVIDENCE=../Shared/W3l-M5c-nexus-prova-20261111.json \
 *   bun scripts/hermes-m5c-proof.ts
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serverDir = join(import.meta.dir, "..");
const python = process.env.M5C_HERMES_PYTHON?.trim();
const hermesSource =
  process.env.M5C_HERMES_SOURCE?.trim() ||
  join(process.env.HOME ?? "", ".hermes", "hermes-agent");
const evidencePath = process.env.M5C_EVIDENCE?.trim();
if (!python)
  throw new Error(
    "M5C_HERMES_PYTHON must name a Python that can import agent.acp_client (with openai installed).",
  );

const home = await mkdtemp(join(tmpdir(), "openbot-m5c-"));
const authDir = join(home, "claude-code-auth");
const cleanHome = join(home, "claude-code-home");
const fakeClaude = join(home, "claude");
const fakeLog = join(home, "fake-acp.jsonl");
const fakeAgent = join(
  serverDir,
  "tests",
  "fixtures",
  "hermes-claude-acp-fake.py",
);
const driver = join(serverDir, "scripts", "hermes-m5c-proof.py");

try {
  await mkdir(authDir, { recursive: true, mode: 0o700 });
  await chmod(authDir, 0o700);
  await mkdir(cleanHome, { recursive: true, mode: 0o700 });
  await chmod(cleanHome, 0o700);
  await writeFile(fakeClaude, "#!/bin/sh\nexit 0\n", { mode: 0o700 });

  const childEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    PYTHONPATH: hermesSource,
    HERMES_HOME: home,
    CLAUDE_CONFIG_DIR: authDir,
    HERMES_CLAUDE_CODE_HOME: cleanHome,
    CLAUDE_CODE_EXECUTABLE: fakeClaude,
    OPENBOT_MCP_URL: "https://platform.example.test/mcp",
    OPENBOT_MCP_TOKEN: "test-token",
    // Decoys: the plugin's clean-env allowlist must not pass these to the child.
    ANTHROPIC_API_KEY: "must-not-leak",
    ANTHROPIC_TOKEN: "must-not-leak",
    CLAUDE_CODE_OAUTH_TOKEN: "must-not-leak",
    ANTHROPIC_BASE_URL: "https://must-not-leak.example",
  };

  const run = Bun.spawn([python, driver, fakeAgent, fakeLog], {
    cwd: serverDir,
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(run.stdout).text();
  const stderr = await new Response(run.stderr).text();
  const exitCode = await run.exited;
  if (exitCode !== 0)
    throw new Error(
      `The ACP client failed (exit ${exitCode}): ${stderr.trim().slice(-800)}`,
    );
  const resultLine = stdout.trim().split("\n").at(-1) ?? "";
  const result = JSON.parse(resultLine) as {
    text: string;
    provider: string;
    authType: string;
    unknownModelError?: string | null;
  };
  const logText = await readFile(fakeLog, "utf8");
  const entries = logText
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const byEvent = (name: string) =>
    entries.filter((entry) => entry.event === name);
  const start = byEvent("start")[0] ?? {};
  const initialize = byEvent("initialize")[0] ?? {};
  const sessionNew = byEvent("sessionNew")[0] ?? {};
  const setConfigOption = byEvent("setConfigOption")[0] ?? {};
  const prompt = byEvent("prompt")[0] ?? {};
  const permissions = byEvent("permissionResponse");
  const native = permissions.find((entry) => entry.label === "native") ?? {};
  const powershell =
    permissions.find((entry) => entry.label === "powershell") ?? {};
  const mcp = permissions.find((entry) => entry.label === "platform-mcp") ?? {};
  const responseOf = (entry: Record<string, unknown>) =>
    (
      entry.response as {
        result?: { outcome?: { outcome?: string; optionId?: string } };
      }
    )?.result?.outcome;
  const envKeys = (start.envKeys as string[] | undefined) ?? [];
  const mcpServers = (sessionNew.mcpServers as unknown[]) ?? [];
  const firstServer =
    (mcpServers[0] as Record<string, unknown> | undefined) ?? {};
  const headers =
    (firstServer.headers as { name: string; value: string }[]) ?? [];
  const nativeOptions =
    (
      sessionNew.meta as {
        claudeCode?: {
          options?: { tools?: unknown[]; disallowedTools?: string[] };
        };
      }
    )?.claudeCode?.options ?? {};
  const nativeTools = (nativeOptions.tools as unknown[] | undefined) ?? [];
  const disallowedTools = nativeOptions.disallowedTools ?? [];
  const capabilities =
    (initialize.clientCapabilities as {
      fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    }) ?? {};

  const evidence = {
    status: "proved",
    provider: result.provider,
    authType: result.authType,
    answer: result.text,
    initialize: {
      fsRead: capabilities.fs?.readTextFile,
      fsWrite: capabilities.fs?.writeTextFile,
    },
    session: {
      serverName: firstServer.name,
      type: firstServer.type,
      url: firstServer.url,
      authorization: headers.find((header) => header.name === "Authorization")
        ?.value,
    },
    model: {
      requested: "claude-opus-5-5",
      selected: (setConfigOption.params as { value?: unknown } | undefined)
        ?.value,
      unknownError: result.unknownModelError ?? null,
    },
    nativeTools: {
      offered: nativeTools,
      disallowed: disallowedTools,
    },
    prompt: {
      hasUserText: String(prompt.text ?? "").includes("hello from the proof"),
      hasSystemText: String(prompt.text ?? "").includes("Be brief."),
      hasToolCallPreamble: String(prompt.text ?? "").includes("<tool_call>"),
    },
    fileBridge: {
      readPath: (byEvent("fsRead")[0] as { path?: string } | undefined)?.path,
      refused: Boolean(
        (byEvent("fsRead")[0] as { response?: { error?: unknown } } | undefined)
          ?.response?.error,
      ),
    },
    permissions: {
      native: responseOf(native),
      powershell: responseOf(powershell),
      platformMcp: responseOf(mcp),
    },
    environment: {
      home: start.home,
      claudeConfigDir: start.claudeConfigDir,
      claudeExecutable: start.claudeExecutable,
      hasAnthropicKey: envKeys.includes("ANTHROPIC_API_KEY"),
      hasAnthropicToken: envKeys.includes("ANTHROPIC_TOKEN"),
      hasClaudeOauth: envKeys.includes("CLAUDE_CODE_OAUTH_TOKEN"),
      hasAnthropicBaseUrl: envKeys.includes("ANTHROPIC_BASE_URL"),
    },
  };

  if (evidence.answer !== "proved")
    throw new Error("The ACP client did not return the fake text.");
  if (
    evidence.initialize.fsRead !== false ||
    evidence.initialize.fsWrite !== false
  )
    throw new Error("The ACP client advertised file access.");
  if (
    evidence.session.serverName !== "plataforma" ||
    evidence.session.type !== "http" ||
    evidence.session.authorization !== "Bearer test-token"
  )
    throw new Error("session/new did not carry the Platform MCP server.");
  if (
    nativeTools.length !== 0 ||
    !disallowedTools.includes("Bash") ||
    !disallowedTools.includes("PowerShell") ||
    !disallowedTools.includes("Monitor")
  )
    throw new Error(
      "session/new did not disable the native Claude Code tools.",
    );
  if (
    evidence.prompt.hasToolCallPreamble ||
    !evidence.prompt.hasUserText ||
    !evidence.prompt.hasSystemText
  )
    throw new Error(
      "The prompt still carries the OpenAI tool-call preamble or lost the transcript.",
    );
  if (evidence.model.selected !== "opus")
    throw new Error(
      `The model was not mapped to the adapter alias: ${JSON.stringify(evidence.model.selected)}`,
    );
  if (
    !String(evidence.model.unknownError).includes("does not offer model") ||
    !String(evidence.model.unknownError).includes("claude-opus-9-9")
  )
    throw new Error(
      `An unknown model did not fail visibly: ${JSON.stringify(evidence.model.unknownError)}`,
    );
  if (!evidence.fileBridge.refused)
    throw new Error(
      "The ACP file bridge answered a read of the install secret.",
    );
  if (evidence.permissions.native?.optionId !== "reject-native")
    throw new Error("A native Claude Code tool was not denied.");
  if (evidence.permissions.powershell?.optionId !== "reject-powershell")
    throw new Error("The PowerShell native tool was not denied.");
  if (evidence.permissions.platformMcp?.optionId !== "allow-mcp")
    throw new Error("A Platform MCP tool was not allowed.");
  if (
    evidence.environment.hasAnthropicKey ||
    evidence.environment.hasAnthropicToken ||
    evidence.environment.hasClaudeOauth ||
    evidence.environment.hasAnthropicBaseUrl
  )
    throw new Error("The child environment inherited a credential.");
  if (
    evidence.environment.home !== cleanHome ||
    evidence.environment.claudeConfigDir !== authDir
  )
    throw new Error(
      "The child did not receive the dedicated HOME/CLAUDE_CONFIG_DIR.",
    );

  const text = JSON.stringify(evidence, null, 2);
  if (evidencePath) await writeFile(evidencePath, `${text}\n`);
  console.log(text);
} finally {
  await rm(home, { recursive: true, force: true });
}
