# Claude Code ACP adapter (internal instance)

`@agentclientprotocol/claude-agent-acp` is the ACP agent that runs the official Claude Code CLI.
This directory is its pinned lockfile. It is not a dependency of the OpenBot server; it is installed
on the internal instance's Hermes host, and Hermes starts it as the `claude-code-acp` model provider.

```sh
cd server/claude-agent-acp
npm ci --omit=dev
```

`npm ci` verifies every tarball against `package-lock.json` (the adapter is **0.106.0**,
**Apache-2.0**). The Claude Code binary comes from the official `@anthropic-ai/claude-agent-sdk`
platform package, or from the `CLAUDE_CODE_EXECUTABLE` the operator sets; set its SHA-256 in
`HERMES_CLAUDE_CODE_SHA256`. The provisioner checks the hash at boot and refuses a patched or
replaced binary. The credit is in `THIRD_PARTY_NOTICES.md`.

The adapter's executable is `node_modules/.bin/claude-agent-acp`; point
`HERMES_CLAUDE_CODE_ACP_COMMAND` at it. The login is the account owner's:
`CLAUDE_CONFIG_DIR=<dedicated 0700 dir> claude auth login`, on the internal host. The Platform never
reads, copies or stores that credential.

The old `@zed-industries/claude-code-acp` (0.16.2) and `@zed-industries/claude-agent-acp` (0.23.1)
packages are deprecated; do not install them.
