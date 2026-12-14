# Third-party notices

## jvkassi/synelia-bot

- Source: <https://github.com/jvkassi/synelia-bot>
- License: MIT, Copyright (c) 2026 CopilotKit (the same MIT text as `LICENSE-MIT-COPILOTKIT`)
- Used as a reference for the local PostgreSQL persistence mode: the thread, run and lock
  stand-in for CopilotKit Intelligence, and the durable runner around the open runtime's
  in-memory runner.
- Adapted files carry the header `Adapted from jvkassi/synelia-bot (MIT)`:
  - `server/src/persistence/schema.ts`
  - `server/src/persistence/local-intelligence.ts`
  - `server/src/persistence/postgres-runner.ts`

## CopilotKit/OpenBot — desktop connected to a remote Turno

- Source: <https://github.com/CopilotKit/OpenBot>, tag `v1.1.0`, `desktop/src-tauri/src/connected/`,
  `desktop/src-tauri/src/desktop_connected.rs` and `desktop/src-tauri/src/connected_ipc_tests.rs`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported to this tree's desktop shell: the address check and OAuth metadata (`address.rs`), the
  choice in `connection.json` (`choice.rs`), the refresh token in the system credential store
  (`credentials.rs`), the browser sign-in (`sign_in.rs`) and the loopback relay (`relay.rs`), with
  the shell wiring in `desktop_connected.rs` and the tests in `connected_ipc_tests.rs`.
- Adapted files carry the header `Adapted from CopilotKit/OpenBot v1.1.0 (MIT)`.

## CopilotKit/OpenBot — files in an object store

- Source: <https://github.com/CopilotKit/OpenBot>, release `v1.1.1` (release notes and public
  configuration/documentation), and the MIT repository as a whole.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- The shape of the configuration (`FILES_STORE`, `FILES_PREFIX`, `S3_*`, 100 MB per file) and the
  idea of a nullable byte column plus an object key, a deletion queue, and a command that moves
  files in both directions come from that release. The implementation here is our own:
  `server/src/files/blob-store.ts`, `attachment-storage.ts`, `storage-migration.ts`,
  `file-deletions.ts`, `server/scripts/migrate-attachment-storage.ts`,
  `server/scripts/sweep-file-deletions.ts` and migration `0138_attachments_object_storage`.

## CopilotKit/OpenBot — desktop and prompt polish (#1845, #1824, #1829, #1813, #1864)

- Source: <https://github.com/CopilotKit/OpenBot>, commits `3771a4b7b` (PR #1845),
  `570b5c51c` (PR #1824), `5eb126421` (PR #1829), `e254fa35a` (PR #1813) and
  `bd79c5842` (PR #1864).
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno's older desktop shell:
  - #1845: Retry waits for a back end reporting `degraded` while its services are Running or
    Pending but not ready (`desktop/src/LocalIntelligence.tsx` and its tests).
  - #1824: the speech log names the language taken and the tags this computer turned down
    (`desktop/src-tauri/src/speech.rs`, `desktop/src-tauri/src/desktop_page.rs`,
    `app/src/lib/desktop/speech.ts`). This tree's dictation records and transcribes on the
    server, so there is no live-dictation language fallback (`app/src/lib/dictation/live.ts`)
    to port.
  - #1829: a launch during Quit is kept and opens Turno again once everything stopped, with the
    Windows foreground hand-off (`desktop/src-tauri/src/main.rs` and its tests).
  - #1813: the release manifest's `compatibility.launcherApi` gates first installs and starts,
    with the "Update Turno" screen (`desktop/src-tauri/src/deployment_release.rs`,
    `desktop/src-tauri/src/main.rs`, `desktop/src/App.tsx`, `desktop/src/Problem.tsx` and tests),
    adapted to this tree, which has no `client_version.rs`.
  - #1864: the private-content and not-found guidance in `shared/bot-prompt.ts` and its test.
    This tree has no `shared/orchestration.ts`, so the delegation half has no counterpart.

## CopilotKit/OpenBot — app version gate

- Source: <https://github.com/CopilotKit/OpenBot>, commit `1e15cfe82`, `shared/client-version.ts`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- The header parsing, release order and minimum comparison in `shared/client-version.ts` follow that
  module; Turno's first gate keeps the app-too-old half and leaves the signed security floor for a
  later step. The file carries the header `Adapted from CopilotKit/OpenBot (MIT)`.

## CopilotKit/OpenBot — condensed replay for long jobs

- Source: <https://github.com/CopilotKit/OpenBot>, PR #2958, commit `cf78b2753`,
  `agent-claude-sdk/src/replay.py` and `agent-claude-sdk/tests/test_thread_history.py`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported: the condensation of the history left out of a replay over `REPLAY_BUDGET_TOKENS` —
  every message the person and the Bot wrote, in order, cut to its start, with the tools called
  between them named and their results left out. Adapted to this tree's older `replay_start`, which
  has no recall tool: `agent-claude-sdk/src/replay.py`.
- The test `agent-claude-sdk/tests/test_plan_survives_replay.py` is ours.

## CopilotKit/OpenBot — clearing old results close to the model's window

- Source: <https://github.com/CopilotKit/OpenBot>, PR #2963, commit `0ba58d212`,
  `shared/context-window.ts`, `agent-claude-sdk/src/replay.py` and their tests.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported: the single rule for when a long run clears its old tool results (late, close to the
  window of the model the run is on), the server telling the engine that window in
  `forwardedProps.openbotContextWindow`, and the Claude Agent SDK replay's budget following it.
  This tree has no `agent-langgraph-ts`, so that engine's half of the PR has no counterpart here.

## CopilotKit/OpenBot — generative UI guide read on demand (`read_ui_guide`)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #2965, commit `4b3cb9f88dd425076108975fcb47140b2d53f4fd`,
  `app/src/lib/copilot/a2ui-guidance.ts`, `app/src/lib/copilot/bot-offer.ts`, `shared/tool-name.ts`
  and `app/tests/built-in-tool-steps.test.tsx`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno's runtime and MCP surfaces: replacing the ~96 KB (~24k token) full
  A2UI 1.0 catalog guide in every turn's prompt/context with a short on-demand notice and offering
  `read_ui_guide` across built-in Bots, remote AG-UI/Mastra Bots and Platform MCP (`shared/a2ui-catalog.ts`,
  `server/src/mcp/render-ui.ts`, `server/src/mcp/platform.ts`, `server/src/copilot.ts`).

## CopilotKit/OpenBot — run tools, context, catalog and state by SHA-256 reference

- Source: <https://github.com/CopilotKit/OpenBot>, PR #2819 (`d0802006bd512ea25d5d1cae331942e770ed4bc2`),
  PR #2823 (`ecbaaf229f9babc6585e4916d1bfdfd174674c1d`) and PR #3080 (`9fde09ca0`, "A long
  conversation opens at its newest messages and reads older ones as you scroll back"), `shared/run-parts.ts`,
  `shared/stored-turns.ts`, `app/src/lib/copilot/run-parts.ts`, `app/src/lib/copilot/bot-offer.ts`,
  `app/tests/run-parts.test.tsx`, `app/tests/run-parts-history.test.tsx` and
  `server/tests/run-history-by-reference.test.ts`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported: the by-reference wire shape (`openbotRunParts`, `RUN_PARTS_NEEDED`), the client fetch
  wrapper in `shared/run-parts.ts` and `app/src/lib/copilot/run-parts.ts`, and the history reference
  (`openbotRunParts.history`, `{ before }`) with the stored-turn reader in `shared/stored-turns.ts`.
  The server-side per-person, per-session LRU/TTL store in `server/src/run-parts-store.ts` and the
  history fill in `server/src/copilot.ts` are Turno's implementation.

## NousResearch/hermes-agent — release scrolled-back chat pages (#165637)

- Source: <https://github.com/NousResearch/hermes-agent/pull/165637>, "perf(desktop): release
  scrolled-back chat pages at the live bottom".
- License: MIT.
- Ported and adapted to Turno's transcript paging: the 1.5 s rest-at-bottom release and its blockers
  (a transcript text selection, a restore in progress, a page on its way, "Mostrar anteriores"
  pending) in `app/src/components/channels/transcript-pages.ts` and its wiring in
  `app/src/components/channels/chat-transcript.tsx`; tests in `app/tests/transcript-pages.test.tsx`.

## CopilotKit/OpenBot — immediate write answers and background refetches (#3063)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3063, commit `e17e9b4713337b5f9d37072fa19f1f958ab1d771`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno's mutation factories and screens in `app/src/lib/in-background.ts`,
  `app/src/lib/agents/mutations.ts`, `app/src/lib/channels/mutations.ts`,
  `app/src/lib/credentials/mutations.ts`, `app/src/lib/routines/mutations.ts`,
  `app/src/lib/plugins/mutations.ts`, `app/src/lib/team-bots.ts`, `app/src/lib/people/mutations.ts`,
  `app/src/lib/projects/mutations.ts`, `app/src/components/agents/new-bot-sheet.tsx`,
  `app/src/components/routines/routines-list.tsx`, `app/src/components/routines/routines-screen.tsx`
  and `app/src/components/admin/people-settings.tsx`.

## CopilotKit/OpenBot — send an unfinished turn back with what is left (#2959)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #2959, commit
  `2cbef09a139ae1034b46f9a80c58b8e334a05a35`, `shared/run-notices.ts`,
  `shared/routine-checklist.ts` and `toolkit/src/chat-runtime/last-step.ts`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported: `sendBackNotice` in `shared/run-notices.ts` and `sendBackNudgeFor` in
  `toolkit/src/chat-runtime/last-step.ts`. Extended in `toolkit/src/headless-tools.ts`,
  `server/src/copilot.ts` and `app/src/lib/copilot/stopped-turn.ts` so every remote Bot engine
  (Claude Code, Codex, OpenCode, LangGraph, Hermes) receives up to two nudges and emits an explicit
  unfinished-turn summary when a turn ends without concluding (#718).

## arcadegeek23/OpenBot — Hermes bridge

- Source: <https://github.com/arcadegeek23/OpenBot>, branch
  `fix/issue-219-openbot-hermes`, file `hermes-bridge/src/bridge.ts`
- License: MIT.
- Used as a reference for the input/output limits, request refusals, timeout and concurrency
  caps, and log redaction in `agent-hermes/`. The bridge here talks to Hermes' Runs API rather than
  its CLI, so the mapping and approval path are new.
- Adapted files carry a header naming that source:
  - `agent-hermes/src/bridge.ts`
  - `agent-hermes/src/redact.ts`

## NousResearch/hermes-agent

- Source: <https://github.com/NousResearch/hermes-agent>
- License: MIT, Copyright (c) 2025 Nous Research.
- The remote agent this adapter calls over its HTTP API. `agent-hermes/` only implements the client
  side of the documented Runs API.
- `server/vendor/whatsapp-bridge/` is a vendored copy of `scripts/whatsapp-bridge/` at commit
  `3b42157858`: the Baileys transport only, with an optional bearer token and a `/check-number`
  route added. Its own `LICENSE`, `PASSKEY-LICENSE` and `README-VENDOR.md` travel with it.
- The catalogue skills in `examples/empresa/skills.yaml` are adapted from that repository's
  `skills/` tree, each with its own `source_url` and `license` field. The summaries and titles are
  written in Portuguese. Fourteen self-contained skills ship in the catalogue; the ten that cite
  helper files (`docx`, `pdf`, `xlsx`, `powerpoint`, `google-workspace`, `grounded-citations`,
  `arxiv`, `github`, `systematic-debugging`, `blocked-page-recovery`) stay in the file with
  `available: false` until the M2b asset package brings their `scripts/` and `references/`. The
  parser drops an unavailable entry before it reaches the catalogue or a Bot.

## OpenMausBot — catalogue skills

- Source: <https://github.com/milind-soni/OpenMausBot>
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- Two skills in `examples/empresa/skills.yaml` are adapted from that repository:
  `data-dashboards` and `create-verification-skill`. Each carries its own `source_url` and
  `license` field; the summaries and titles are written in Portuguese. No OpenMausBot source file
  is vendored.

## CopilotKit/OpenBot — sidebar long roster (#3086)

- Source: <https://github.com/CopilotKit/OpenBot>, pull request #3086, commit
  `4256c35b3f8cbe5c5f5f07cf45c7dd6f017ea4a1`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno's roster and live sidebar: the cursor trail that lets a bounded
  number of pages be walked back, `maxPages` (twenty pages, a thousand conversations), the
  first-page refresh laid over what is held, the virtualized long list and the `newestRosterRows`
  read. Files: `app/src/lib/channels/queries.ts`, `roster-head.ts`, `mutations.ts`,
  `use-channel-events.ts`, `app/src/components/app-sidebar/app-sidebar.tsx` and
  `virtual-channel-roster.tsx`. The adapted files name this source.

## OpenMausBot — review a conversation now (#8782)

- Source: <https://github.com/milind-soni/OpenMausBot>, pull request #8782.
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- The local skill reviewer in `server/src/learning/manual-review.ts` and
  `manual-review-routes.ts` adapts the review prompt, the check that an update is made against the
  text that was shown, and the focus a person may add. It was rewritten for Turno's own Skill
  records, pending-proposal store and revision/undo path; no OpenMausBot source file is copied.
  The upstream NOTICE records that OpenMausBot was relicensed from MIT with its contributors'
  consent, and this adaptation keeps the Apache-2.0 attribution above.

## OpenMausBot — Grok Bot import reader

- Source: <https://github.com/milind-soni/OpenMausBot>, `shared/grok-import.ts`.
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- `server/src/import/bundle.ts` adapts the Grok Bot reply reader: the fenced/bare/chat-damaged JSON
  search, the per-bot shape (`grok-bot-export`, `openmaus.grok/1`), merging repeated bots by name,
  and the credential-key refusal. The file carries the header naming this source.

## OpenMausBot — a parked question ends with its conversation (#8392)

- Source: <https://github.com/milind-soni/OpenMausBot>, issue #8392 and pull request #8515.
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- `server/src/approvals/questions.ts` and the delete/archive cleanup in `server/src/index.ts` adapt
  the behaviour: a `person.question` parked in a conversation that is deleted or archived is
  finished, and the archive path of a routine's dedicated conversation does the same. The upstream
  NOTICE records that OpenMausBot was relicensed from MIT with its contributors' consent; no
  OpenMausBot source file and no third-party code named in that NOTICE was copied here.

## Tucano — ZIP reader & reserve account chain

- Source: <https://github.com/eduwxyz/tucano>, `src/core/zip.ts` and pull request #781.
- License: Apache License 2.0.
- `server/src/import/bundle.ts` adapts the ZIP central-directory reader (stored/deflated entries,
  per-entry cap, no ZIP64 or encryption) and adds the symlink refusal. The file carries the header
  naming this source.
- `server/src/agents/reserve-lifecycle.ts` adapts the ordered up-to-4-reserve chain (`MAX_RESERVES`),
  stay-on-reserve-until-reset semantics, per-account `off` skip, and structured rotation log from
  pull request #781 (`src/core/llm/reserve.ts`, `src/config/schema.ts`, `src/daemon/index.ts`),
  combined with rate-limit/reset classification from `NousResearch/hermes-agent` (#163439, #164077,
  #163953, MIT) and same-provider subscription failover from OpenMausBot #8226 (Apache-2.0).

## agentes.chat — import bundle format

- Source: <https://github.com/agentes-chat/agentes-chat>, `docs/adr/0055-imports-and-export.md`.
- License: AGPL-3.0-only (the project also offers a commercial license).
- `server/src/import/bundle.ts` implements a reader for the documented `agenteschat.bundle` shape
  (agents, skills, routines, notes, channels); no agentes.chat source file is copied. The reader is
  named in the plan's "Leitores" section.

## Codync — OpenBot transfer format

- Source: <https://github.com/leepokai/Codync>, `host/src/import/manifest.rs` and
  `host/src/import/export-skill.md`.
- License: Apache License 2.0.
- The OpenBot transfer/import reader in `server/src/import/bundle.ts` follows the manifest shape and
  the `agents/<key>/skills/<slug>/SKILL.md` layout documented there; the implementation is ours. The
  file carries the header naming this source.

## OpenMausBot — navigation icon set

- Source: OpenMausBot (`Shared/reference/OpenMausBot`), Apache License 2.0, Copyright 2026 Milind
  Soni and OpenMausBot contributors.
- The choice of icons for the sidebar and rail (users, zap, puzzle, plug, library, folder, and the
  rest of the set listed in `app/src/lib/icons.ts`) follows the one OpenMausBot draws its sidebar
  with. No OpenMausBot source file is copied; the menu and rail are written here.

## Lucide

- Source: <https://lucide.dev>, package `lucide-react` 0.539.0.
- License: ISC (Lucide), with the portions derived from Feather under the MIT License,
  Copyright (c) 2013-2023 Cole Bemis.
- Draws every icon in `app/src/lib/icons.ts`, through that one adapter.

## Lobe Icons

- Source: <https://github.com/lobehub/lobe-icons>, `@lobehub/icons-static-svg` 1.102.0.
- License: MIT, Copyright (c) 2023 LobeHub.
- The OpenAI, Anthropic and Google provider marks in `app/src/components/brand/provider-icons.tsx`.
- The AI provider marks in `shared/marks/` listed under "AI provider marks" in `shared/marks/README.md`
  (OpenRouter, DeepSeek, OpenCode, Gemini, Z.AI, Kimi, MiniMax, Qwen and others), copied unchanged from
  the same 1.102.0 release and used only to identify each provider.
  The marks belong to their companies; only the drawing is licensed here.

## Simple Icons

- Source: <https://github.com/simple-icons/simple-icons>, package `simple-icons` 12.4.0.
- License: CC0 1.0 Universal for the icon files. The marks themselves are trademarks of their
  owners; they are used only to identify those products.
- The connector marks in `shared/marks/` (`gmail.svg`, `slack.svg`, `notion.svg`,
  `google-calendar.svg`, `linear.svg`, `github.svg`, `microsoft-teams.svg`,
  `telegram.svg`, `whatsapp.svg` and the rest listed in `shared/marks/README.md`) are the drawings from that release, with the brand
  hex from the same release's metadata. 12.4.0 is pinned because Slack, Microsoft Teams, Microsoft
  Outlook and Salesforce were removed from later releases.
- `lmstudio.svg` is the Simple Icons LM Studio drawing, fetched from <https://cdn.simpleicons.org/lmstudio> on 17/11/2026 (CC0 1.0 for the drawing; the mark belongs to LM Studio), and `microsoftazure.svg` is the Simple Icons 12.4.0 Microsoft Azure drawing (CC0 1.0; the mark belongs to Microsoft). Both identify their provider beside its name.
- Four of those files are not the Simple Icons drawing since 12/11/2026: `whatsapp.svg` (WhatsApp
  Brand Resource Center pack, used under Meta's WhatsApp brand Guidelines), `google-drive.svg`
  (the four-colour Google Drive icon), `slack.svg` (the four-colour Slack icon) and
  `microsoft-teams.svg` (the colour Teams icon). The last three are
  public-domain text-logo files from Wikimedia Commons; the marks stay trademarks of their owners.
  Per-file sources, guide links and requirements are in `shared/marks/README.md`.
- Google Drive is a trademark of Google Inc. Use of this trademark is subject to Google Permissions.
  WhatsApp is a trademark of WhatsApp LLC / Meta. Slack is a trademark of Slack Technologies, LLC.
  Telegram and Microsoft Teams are trademarks of their owners. The Microsoft Teams icon is Microsoft's own artwork, used under the CEO's decision of 12/11/2026 to show every app's official logo, nominatively and without suggesting a partnership; it has no licence from Microsoft, and legal review comes before the first real customer (see `shared/marks/README.md`). They are used only to identify the
  integration beside its name.

## Marcas do lote 1 de Conexões (12/11/2026)

- 33 marcas do Simple Icons 16.37.0 (CC0 no desenho; as marcas são de seus donos), listadas em `shared/marks/README.md`.
- 37 ícones que o próprio fabricante serve (`iconUrl` do catálogo de referência), usados de forma nominativa para identificar o app ao lado do nome. Não há licença concedida pelos fabricantes; cada um é marca do seu dono. Endereços em `shared/marks/README.md`.
- Antes do primeiro cliente real, conferir o uso de cada marca com o manual de marca do fabricante.


## Marcas do lote 2 de Conexões (12/11/2026)

- 13 marcas do Simple Icons 16.37.0 (CC0 no desenho; as marcas são de seus donos), listadas em `shared/marks/README.md`.
- 44 ícones que o próprio fabricante serve (`iconUrl` do catálogo de referência), usados de forma nominativa para identificar o app ao lado do nome. Não há licença concedida pelos fabricantes; cada um é marca do seu dono. Endereços em `shared/marks/README.md`.


## Marcas do lote 3 de Conexões (12/11/2026)

- 4 marcas do Simple Icons 16.37.0 (CC0 no desenho; as marcas são de seus donos), listadas em `shared/marks/README.md`.
- 18 ícones que o próprio fabricante serve (`iconUrl` do catálogo de referência), usados de forma nominativa para identificar o app ao lado do nome. Não há licença concedida pelos fabricantes; cada um é marca do seu dono. Endereços em `shared/marks/README.md`.

## Marcas do lote 4 de Conexões (12/11/2026)

- 4 marcas do Simple Icons 16.37.0 (CC0 no desenho; as marcas são de seus donos), listadas em `shared/marks/README.md`.
- 4 ícones que o próprio fabricante serve (`iconUrl` do catálogo de referência), usados de forma nominativa para identificar o app ao lado do nome. Não há licença concedida pelos fabricantes; cada um é marca do seu dono. Endereços em `shared/marks/README.md`.


## agentclientprotocol/claude-agent-acp

- Source: <https://github.com/agentclientprotocol/claude-agent-acp>
- Package: `@agentclientprotocol/claude-agent-acp`, version **0.106.0**, **Apache-2.0**.
- Used by the internal-only Claude Code engine: Hermes starts it as an ACP agent, and it runs the
  official Claude Code CLI through the official `@anthropic-ai/claude-agent-sdk`. The package is
  installed by the operator and pinned in the internal instance's lockfile; it is not vendored in
  this repository. The provider plugin that launches it is ours and lives in
  `server/scripts/hermes-claude-code-plugin/`.
- The old `@zed-industries/claude-code-acp` and `@zed-industries/claude-agent-acp` packages are
  deprecated predecessors and are not used.

## Google Drive product logo

- Source: Google Drive four-colour logo, via <https://commons.wikimedia.org/wiki/File:Google_Drive_icon_(2020).svg>.
- Artwork: public-domain text logo as described by Wikimedia Commons; Google Drive is a trademark of Google LLC.
- Nominative use identifying the integration, subject to Google's [Drive brand guidelines](https://developers.google.com/workspace/drive/api/guides/branding).

## Connector marks from vendor sites

Three connector marks are the artwork each vendor publishes for its own product, taken from the
vendor's site on 12/11/2026 and embedded unchanged, colour included, inside an SVG wrapper so every
mark is one file type. They are used only to identify the integration beside the app's name, never
to suggest a partnership.

| File | Source | Licence and conditions |
| --- | --- | --- |
| `shared/marks/bling.svg` | Bling, `https://www.bling.com.br/wp-content/uploads/2026/07/cropped-bling_favicon-192x192.png`, the site's own `apple-touch-icon` | Bling's trademark; the artwork is proprietary. Used nominatively for the integration. |
| `shared/marks/monday.svg` | monday.com, `https://cdn.prod.website-files.com/656da6fea306219773d04208/65af6bd6e742d497b5f23f69_645898132bbaac20f1963919_256x256.png`, the site's own `apple-touch-icon` | monday.com's trademark; the artwork is proprietary. Used nominatively for the integration. |
| `shared/marks/pipedrive.svg` | Pipedrive, `https://cdn.pdx-2.pipedriveassets.com/www-main-renderer/_next/static/media/apple-touch-icon-152x152.8af4bcfd.png`, from the vendor's press kit page | Pipedrive's trademark; the artwork is proprietary. Used nominatively for the integration. |

`shared/marks/canva.svg` is the Canva drawing from Simple Icons 12.4.0 (CC0, see the section above),
filled with Canva's brand hex `#00C4CC` from the same release. Canva's trademark policy permits the
logo only for an integration's entry point, unaltered and without implying endorsement; that is how
this repository uses it.
## qrcode.react

- Source: <https://github.com/zpao/qrcode.react>, version 4.2.0.
- License: ISC, Copyright (c) 2015 Paul O’Shannessy. It includes QR Code Generator
  by Project Nayuki under the MIT License. See the installed package's LICENSE and
  bundled third-party notices for the full texts.
- Renders the server-provided WhatsApp pairing QR locally in the browser.

ISC License — Copyright (c) 2015, Paul O’Shannessy

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee
is hereby granted, provided that the above copyright notice and this permission notice appear in all
copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
OF THIS SOFTWARE.

QR Code generator library — Copyright (c) Project Nayuki (MIT License),
<https://www.nayuki.io/page/qr-code-generator-library>.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:
- The above copyright notice and this permission notice shall be included in all copies or
  substantial portions of the Software.
- The Software is provided "as is", without warranty of any kind, express or implied, including but
  not limited to the warranties of merchantability, fitness for a particular purpose and
  noninfringement. In no event shall the authors or copyright holders be liable for any claim,
  damages or other liability, whether in an action of contract, tort or otherwise, arising from,
  out of or in connection with the Software or the use or other dealings in the Software.


## Search connector marks

`shared/marks/exa.svg` and `shared/marks/firecrawl.svg` are from Lobe Icons revision
`a177c1e817204f8ddc0c8993610ca674fc6d9767`, MIT, Copyright (c) 2023 LobeHub.
`shared/marks/parallel.svg` is Parallel's published logo, with a title added; no open artwork
licence was identified. These marks remain their owners' trademarks and identify integrations
without implying endorsement. Sources and brand guidance are recorded in `shared/marks/README.md`.

## Marcas de provedores de IA servidas pelo fabricante

`actual.svg` e `router.svg` in `shared/marks/` are the vendors' own favicon artwork
(`https://actual.inc/favicon.svg` and `https://router.com/icon.svg`, fetched 17/11/2026). They are
trademarks of their owners, used only nominatively to identify the provider beside its name; no
trademark licence was granted. See `shared/marks/README.md` for the per-file entry.

---

# Componentes distribuídos dentro da imagem do servidor (#417)

Esta seção existe porque a imagem `ghcr.io/turnoagents/turno-server` é **pública**: qualquer pessoa a
baixa e executa. Os componentes abaixo vão dentro dela, e os que têm licença copyleft exigem que o
destinatário receba o aviso e tenha como obter o código correspondente.

## libsignal 6.0.0 — GPL-3.0

- Pacote: `libsignal`, versão **6.0.0**, **GPL-3.0** (o texto completo da GNU GPL v3 vem no próprio
  pacote, em `LICENSE`).
- Fonte exata desta versão: <https://github.com/WhiskeySockets/libsignal-node>, commit
  `bcea72df9ec34d9d9140ab30619cf479c7c144c7` (`gitHead` do pacote publicado em
  <https://registry.npmjs.org/libsignal/6.0.0>).
- Onde: `server/vendor/whatsapp-bridge/node_modules/libsignal/`.
- Quem usa: `@whiskeysockets/baileys` 7.0.0-rc13, no bridge do WhatsApp
  (`server/vendor/whatsapp-bridge/`). **O bridge não é carregado no processo do servidor**: ele sobe
  como um processo Node separado, por `Bun.spawn` em `server/src/delivery/whatsapp-bridge.ts`, e a
  conversa é por HTTP. É agregação por fronteira de processo, não linkagem.
- O código deste pacote é JavaScript legível e vai junto na imagem; o texto da GPL-3.0 do pacote
  também.

## sharp-libvips 1.3.4 — LGPL-3.0-or-later, com 8 bibliotecas LGPLv3 embutidas

- Pacote: `@img/sharp-libvips-linux-x64` (e `-linux-arm64` na imagem arm64), versão **1.3.4**,
  **LGPL-3.0-or-later**. O binário é `lib/libvips-cpp.so.8.18.7`.
- Fonte exata desta versão: <https://github.com/lovell/sharp-libvips>, commit
  `ebb95f8add54eee8bed840e3fb587e4cbec857d7` (`gitHead` do pacote publicado em
  <https://registry.npmjs.org/@img/sharp-libvips-linux-x64/1.3.4>), diretório `npm/linux-x64`.
- Onde: `server/vendor/whatsapp-bridge/node_modules/@img/sharp-libvips-*/`.
- O pacote lista 8 bibliotecas embutidas sob LGPLv3, cada uma na versão que o `versions.json` do
  pacote fixa:

| Biblioteca | Versão | Licença | Fonte upstream |
| --- | --- | --- | --- |
| fribidi | 1.0.17 | LGPL-3.0 | <https://github.com/fribidi/fribidi> |
| glib | 2.90.0 | LGPL-3.0 | <https://gitlab.gnome.org/GNOME/glib> |
| libexif | 0.6.26 | LGPL-3.0 | <https://github.com/libexif/libexif> |
| libheif | 1.23.5 | LGPL-3.0 | <https://github.com/strukturag/libheif> |
| librsvg | 2.63.2 | LGPL-3.0 | <https://gitlab.gnome.org/GNOME/librsvg> |
| pango | 1.58.2 | LGPL-3.0 | <https://gitlab.gnome.org/GNOME/pango> |
| proxy-libintl | 0.5 | LGPL-3.0 | <https://github.com/frida/proxy-libintl> |
| libvips | 8.18.7 | LGPL-3.0 | <https://github.com/libvips/libvips> |

  O `README.md` do pacote declara que o uso dessas bibliotecas é pela cláusula "any later version" da
  LGPLv2/2.1.
- **Como obter o fonte.** As versões acima são as do arquivo `versions.json` do próprio pacote. O
  código-fonte de cada uma está nos repositórios upstream da tabela, nas tags das versões indicadas;
  o `sharp-libvips` que as compila está no commit acima. O binário embutido é estático por dentro, e
  substituí-lo exige relinkar: para isso, o fonte do `sharp-libvips` no commit acima e os das
  bibliotecas nas versões da tabela são o material necessário.

## Binários proprietários: Claude Code e Grok

- `claude` (Anthropic): instalado de `https://downloads.claude.ai/claude-code-releases/`, versão
  **2.1.325**, conferido contra o SHA-256 do manifesto da Anthropic em
  `server/scripts/claude-code-install.sh`. **Proprietário.** Não vem com `LICENSE` nem `NOTICE` no
  diretório; o binário traz "© Anthropic PBC. All rights reserved. Use is subject to the Legal
  Agreements…". O uso é do cliente, sob os termos da Anthropic.
- `grok` (xAI): instalado por `server/scripts/grok-install.sh`, binário compilado e `stripped`.
  **Proprietário**, sem `LICENSE` nem `NOTICE` no diretório. O uso é do cliente, sob os termos da xAI.
- Os dois são ferramentas de terceiros que a imagem **instala** para o produto poder oferecê-las; não
  são código do Turno, e o Turno não os redistribui sob licença própria.

## O produto

O Turno declara **AGPL-3.0-only** (`package.json`, SBOM SPDX) e o texto está em `LICENSE`, com o
`NOTICE` do projeto ao lado. O código do servidor vai na imagem como fonte, em `/app/server/src`.

### OpenAI Codex sandboxing (Apache-2.0)

- Source: https://github.com/openai/codex (`codex-rs/sandboxing` and `codex-rs/windows-sandbox-rs`, Apache-2.0).
- License: Apache License 2.0, Copyright OpenAI.
- Used as the reference for the macOS Seatbelt profile and the process-group sandbox. The adapted
  profile is `desktop/src-tauri/resources/host_engine/seatbelt_base.sbpl`; the full license text is
  `desktop/src-tauri/resources/host_engine/CODEX_LICENSE`.
- Also adapted for Windows: the sandbox account setup, ACLs, private desktop, firewall rules and
  WFP filters in `desktop/src-tauri/src/host_engine/windows.rs`, `windows_firewall.rs` and
  `windows_wfp.rs`, under the same license.

## CopilotKit/OpenBot — app update schedule

- Source: <https://github.com/CopilotKit/OpenBot>, pull request #2914,
  `desktop/src-tauri/src/app_update.rs`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported into this tree's `app_update.rs`: the 15-minute check interval with a fifth of jitter drawn
  afresh for each wait, and the schedule sleeping until the next read is due while looking at the
  wall clock at least every five minutes.

## Saved-secret masking design (Apache-2.0)

- Source: https://github.com/milind-soni/OpenMausBot/pull/8718 (Apache-2.0).
- License: Apache License 2.0, Copyright the OpenMausBot contributors.
- Used as the design reference for masking a saved value only in the text of the Bots allowed to use
  it. `server/src/secrets/redact.ts` is this project's own implementation, including the streaming
  matcher and the event/message redaction; no source file was copied.

## Máquina do Turno (VM macOS — #491)

Os ativos da VM local do macOS (`kernel`, `initrd`, `rootfs.zst`, `vfkit`) são construídos por
`scripts/vm/build-assets.sh` e `scripts/vm/Dockerfile.vm` e distribuídos via GitHub Releases
(`turnoagents/releases`).

### Linux kernel (`linux-virt-6.12.121-r0`) — GPL-2.0-only

- Pacote binário pinado: `https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/linux-virt-6.12.121-r0.apk`
  (SHA-256: `132433447d0470f36d56d4141abaddcae99abe8d21f198d06d416dcb6c795a4d`).
- Fonte upstream correspondente:
  - Kernel Linux 6.12.121: <https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.121.tar.xz>
  - Receita e patches do Alpine Linux 3.22 (`main/linux-lts`):
    <https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.22-stable/main/linux-lts>
  - Configuração usada no build: extraída como `kernel-config` (`boot/config-6.12.121-0-virt`) junto
    aos artefatos da VM.
- Licença: GNU General Public License v2.0 only (`GPL-2.0-only`).
- **Oferta escrita de código-fonte (GPLv2 §3(b)).** O código-fonte correspondente completo e legível
  por máquina do kernel Linux distribuído com a Máquina do Turno (incluindo a configuração `.config`
  e os patches do Alpine 3.22 aplicados ao `linux-virt-6.12.121-r0`) está disponível por pelo menos
  três anos a partir da data de distribuição do binário, sem custo além do eventual custo de mídia
  física, mediante solicitação em <https://github.com/turnoagents/turno/issues> ou diretamente aos
  mantenedores do Turno.

### Alpine Linux (`v3.22`) — initrd e `mkinitfs`

- Origem: <https://alpinelinux.org/>, imagem base pinada
  `alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f` (`v3.22`).
- Licenças dos componentes incluídos no `initrd`: `musl` (MIT), `busybox` (GPL-2.0-only, fonte em
  <https://busybox.net/downloads/> e <https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.22-stable/main/busybox>),
  `mkinitfs` / `apk-tools` (GPL-2.0-only, <https://gitlab.alpinelinux.org/alpine/mkinitfs>).

### vfkit (`v0.6.4`) — Apache-2.0

- Source: <https://github.com/crc-org/vfkit>, tag `v0.6.4`.
- License: Apache License 2.0, Copyright Red Hat, Inc. and vfkit contributors.
- O texto integral da licença acompanha os artefatos da VM como `vfkit-LICENSE`.

### PostgreSQL (`17.11-1.pgdg24.04+2`) — PostgreSQL License

- Source: <https://www.postgresql.org/> (pacote oficial PGDG `postgresql-17`, versão
  `17.11-1.pgdg24.04+2`).
- License: PostgreSQL License, Copyright (c) 1996-2026 The PostgreSQL Global Development Group.

### pgvector (`0.8.7`) — PostgreSQL License

- Source: <https://github.com/pgvector/pgvector>, versão `0.8.7` (pacote `postgresql-17-pgvector`).
- License: PostgreSQL License, Copyright (c) 2021-2026 Andrew Kane.

### s6-overlay (`3.2.1.0`) — ISC License

- Source: <https://github.com/just-containers/s6-overlay>, versão `3.2.1.0` (e utilitários `s6` /
  `skarnet` em <https://skarnet.org/software/s6/>).
- License: ISC License, Copyright (c) 2015-2025 Just Containers / Laurent Bercot.

## NousResearch/hermes-agent (MIT)
- **Source:** https://github.com/NousResearch/hermes-agent (commit `fe6c8b8cb36a15c65b2f79b742a002d734d8b545`)
- **License:** MIT
- **Usage:** Structured compaction prompt rules and incremental handoff summary approach in `server/src/conversation/hermes-compaction.ts` (#760).

## CopilotKit/OpenBot — upstream polish (#427, #350)

- Source: <https://github.com/CopilotKit/OpenBot>, commits:
  - `cc331ebb2d209712af36058a33319a2c1006366f` (#1541): `withoutOutcomeLine` and `toolResultFailed` behind `Error: ` and host operations in `app/src/lib/plugins/tool-result.ts`.
  - `54d818f966d5a2f4e3a81407d43c983deda25148` (#1741): `readAgainWhenLanded` and `applyToRoster` in `app/src/lib/channels/use-channel-events.ts`.
  - `95657e57f0a369d968d6615646a20aa953a22057` (#1827): owner-only "Open {name}" link and declined share status notice in `app/src/components/channels/group-chat.tsx` and `app/src/lib/groups.ts`.
  - `dd53aba643ec357d5650ac96c2037639317357db` (#1709): immediate attention badge invalidation on approval decision in `app/src/lib/approvals.ts`.
  - `806a8317f383a63f5f2c3796555f8a419e9b352a` (#1543): `fitWindowToViewport` / `fitWindow` in `agent-computer/src/recorder-in-browser.ts`, `agent-computer/src/profiles.ts`, `agent-computer/src/bot-browser-host.ts` and `agent-computer/src/index.ts`.
  - `1a8db266d3e5e06954bac844236a481c37a457d6` (#2558): stopped command state (`commandCall`, `runStopped`, `TurnInFlightContext`) in `app/src/components/computer/terminal-block.tsx`, `app/src/lib/computers/activity.ts`, `app/src/lib/copilot/computer-tools.tsx` and `app/src/components/channels/work-block.tsx`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).

## OpenMausBot — durable background commands (#8754)

- Source: <https://github.com/milind-soni/OpenMausBot/pull/8754>.
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- Used as the reference for persisting host-access background process ownership (`processId` to
  Bot, person and folder) across turns and server restarts, and for following up a process that
  moved to the background without repeating its start (`server/src/host-access/background-processes.ts`,
  `server/src/host-access/broker.ts`, and `server/src/host-access/tools.ts`), as well as detached
  background command execution with per-conversation ownership (`threadId` + `agentId`) inside the
  agent computer sandbox (`agent-computer/src/background-jobs.ts`, `agent-computer/src/index.ts`,
  `server/src/computer/headless-tools.ts`, and `server/src/computer/routes.ts`, #770).

## CopilotKit/OpenBot — conversation canvas (#3117)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3117, commit `a1e6dc660dacabd20fe886c6b320e39049b8e6cc`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno's conversation panel and Live Pages: `app/src/lib/copilot/surface-lifecycle.ts`
  (applying inline `createSurface` parts one by one), `app/src/lib/turno-chat/generative-ui-native.ts`
  (native-only entry keeping CopilotKit's DOM catalog and `maplibre-gl` out of transcript imports),
  `app/src/components/channels/drawn-answers.ts`, `app/src/components/channels/canvas.tsx`,
  `app/src/components/channels/canvas-panel.tsx`, `app/src/lib/copilot/a2ui-guidance.ts`,
  `app/src/lib/copilot/provider.tsx`, `app/src/components/channels/chat-messages.ts`,
  `app/src/components/channels/chat-transcript.tsx`, `app/src/components/channels/channel-chat.tsx`,
  and `app/src/routes/_authed/_app/channel/$channelId.tsx`.

## OpenMausBot — selection citation toolbar and pointed blocks

- Source: <https://github.com/milind-soni/OpenMausBot> (`src/components/CitationUI.tsx` and `server/pointed.ts`).
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- Used as the reference for the floating text-selection citation/edit toolbar with `Cmd+Enter` submit
  in `app/src/components/pages/selection-toolbar.tsx` (#786) and for framing pointed page blocks as
  untrusted quoted data in `agent-hermes/src/a2ui.ts`. No OpenMausBot source file is copied verbatim.

## NousResearch/hermes-agent — durable subagent resume (`continue` and `auto_resume`)

- Source: <https://github.com/NousResearch/hermes-agent> (PRs #154163, #154353, #164016 in Hermes v1.0.0).
- License: MIT License.
- Used as design reference for persisting subagent run state across restarts/crashes/rate limits,
  resuming in the same thread and workspace with `action="continue"` and `autoResume` (capped at 2
  resumes) in `shared/subagent.ts`, `server/src/agents/subagent.ts`, and
  `server/src/agents/subagent-store.ts` (#796).

## NousResearch/hermes-agent — v1.0.0 compaction fixes (#166401, #166390, #166356, #156455, #165634)

- Source: <https://github.com/NousResearch/hermes-agent> (Hermes v1.0.0 Olympus, issues/PRs #166401, #166390, #166356, #156455, #157395, #165634).
- License: MIT License.
- Used as reference for resilient compaction backoff on 500s, provider token recalibration and
  ineffective-attempt loop breaking, multi-line assistant anchor preservation, and non-destructive
  old tool-output pruning in `shared/compaction-guards.ts` and
  `server/src/conversation/hermes-compaction.ts` (#252).

## Hermes credential_pool & Tucano PR #781 — AI account reserves and pace rotation (#715)

- Sources:
  - <https://github.com/NousResearch/hermes-agent> (`agent/credential_pool.py`, MIT License).
  - <https://github.com/eduwxyz/tucano> (PR #781, Apache License 2.0).
- Used as design references for pace-aware account rotation and up to 4 ordered reserves in
  `shared/model-accounts-rotation.ts` and `server/src/agents/reserve-lifecycle.ts`. No source file
  is copied verbatim.
## OpenMausBot — skill privacy redaction before sharing

- Source: <https://github.com/milind-soni/OpenMausBot> (PR #9069).
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- Used as design reference for scanning and cleaning links, emails, phone numbers, handles, names,
  and conversation quotes before sharing a skill in `shared/skill-privacy.ts` and
  `server/src/learning/privacy.ts` (#795). No OpenMausBot source file is copied verbatim.

## Hermes `/goal` — Goal criteria, sub-goals and pause/resume (#704)

- Source: <https://github.com/NousResearch/hermes-agent> (`hermes_cli/commands.py`, MIT License).
- Used as the design reference for criteria, sub-goals and pause/resume state in
  `shared/goal-gaps.ts` and `server/src/channels/goal-gaps.ts`. No source file is copied verbatim.


## React Flow (`@xyflow/react`) and Yjs (`yjs`, `y-protocols`) — Collaborative Boards (#789)

- `@xyflow/react` (`^12.6.0`), MIT License, Copyright (c) webkid GmbH (<https://github.com/xyflow/xyflow>).
  Powers the Collaborative Boards canvas (`app/src/components/boards/board-canvas.tsx`) and the
  Routines Flow View (`app/src/components/routines/routine-flow-view.tsx`).
- `yjs` (`^13.6.24`) and `y-protocols` (`^1.0.6`), MIT License, Copyright (c) Kevin Jahns
  (<https://github.com/yjs/yjs>). Powers real-time CRDT board synchronization and presence
  (`server/src/boards/collab.ts` and `app/src/lib/boards/collab.ts`).

## CopilotKit/OpenBot — native interactive chat components & tokens (#798 Phase 1)

- Source: <https://github.com/CopilotKit/OpenBot>, commits `527c40249787a1da9797db4b2ed4f24c4fbd6dcf`
  (#3116 BI components & Recharts Chart), `ca5ccda00d6731d51c4446fd1937bc6c317cdcb3` (#2966
  single-frame Card), `6d14a380` (#2955 draw when clearer), `2e2636c0` (#2977 artifact/page for
  larger work), `6ee661ec012e45ec08064d56a614932daa1cd9a1` (#2564 chart series OKLCH theme tokens),
  and `27b0d2e5` (#2940 diagram text fallback on render failure).
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported and adapted to Turno in `app/src/components/gallery/palette.ts`,
  `app/src/lib/copilot/a2ui-bi.tsx`, `app/src/lib/copilot/a2ui-chart.tsx`,
  `app/src/lib/copilot/a2ui-diagram.tsx`, `app/src/lib/copilot/a2ui-guidance.ts`,
  `app/src/lib/copilot/a2ui.ts`, `app/src/components/channels/chat-transcript.tsx`, and
  `app/src/components/pages/page-blocks.tsx`.

## OpenMausBot — interactive action idempotency & settled state (#798 Phase 1)

- Source: <https://github.com/milind-soni/OpenMausBot>, commit
  `8d0fccd92171fd50f734a5d6fd78faf05265dd1f` (`server/chat-widgets.ts`).
- License: Apache License 2.0, Copyright 2026 Milind Soni and OpenMausBot contributors.
- Adapted for `sendId` server-side deduplication, settled-state persistence across reload, and
  plain-text + Markdown table fallback and surface-to-Page conversion in `shared/a2ui-action.ts`,
  `shared/interactive-chat.ts`, `server/src/copilot.ts`, and
  `app/src/lib/copilot/a2ui-actions.tsx`.

## Recharts, Mermaid, and KaTeX (#798 Phase 1)

- `recharts` (`3.11.0`, MIT): native interactive charts in `app/src/lib/copilot/a2ui-chart.tsx` and
  `app/src/lib/copilot/a2ui-explorer.tsx`.
- `mermaid` (`12.3.0`, MIT): sanitized diagram renderer (`securityLevel: "strict"`,
  `htmlLabels: false`) in `app/src/lib/copilot/a2ui-diagram.tsx`.
- `dompurify` (`3.2.4`, Apache-2.0 / MPL-2.0): SVG sanitizer
  (`USE_PROFILES: { svg: true, svgFilters: true }`) applied after Mermaid rendering in
  `app/src/lib/copilot/a2ui-diagram.tsx`.
- `katex` (`0.16.47`, MIT): LaTeX math renderer in `app/src/lib/copilot/a2ui-math.tsx`.

## Office Documents & Collaboration (#359)

- **exceljs** (MIT License) — `.xlsx` reading and writing in `server/src/office/convert.ts`.
- **mammoth** (BSD-2-Clause License) — `.docx` to HTML conversion in `server/src/office/convert.ts`.
- **fflate** (MIT License) — OOXML ZIP packaging/reading for `.docx` and `.pptx` in `server/src/office/convert.ts`.
- **csv-parse** (MIT License) — RFC-4180 CSV parsing in `server/src/office/convert.ts`.
- **yjs** (MIT License) — CRDT real-time state synchronization in `server/src/office/collab.ts` and `app/src/lib/office/yjs-provider.ts`.
- **@tiptap/react**, **@tiptap/starter-kit**, **@tiptap/extension-collaboration**, **@tiptap/extension-collaboration-caret**, **@tiptap/extension-table**, **@tiptap/extension-highlight**, **@tiptap/extension-text-align**, **@tiptap/extension-text-style**, **@tiptap/extension-image**, **@tiptap/y-tiptap**, **@tiptap/pm** (MIT License) — collaborative Word document editor in `app/src/components/office/tiptap-doc-editor.tsx`.
- **@univerjs/core**, **@univerjs/design**, **@univerjs/docs**, **@univerjs/docs-ui**, **@univerjs/engine-formula**, **@univerjs/engine-render**, **@univerjs/sheets**, **@univerjs/sheets-filter**, **@univerjs/sheets-filter-ui**, **@univerjs/sheets-formula**, **@univerjs/sheets-formula-ui**, **@univerjs/sheets-numfmt**, **@univerjs/sheets-numfmt-ui**, **@univerjs/sheets-sort**, **@univerjs/sheets-sort-ui**, **@univerjs/sheets-ui**, **@univerjs/themes**, **@univerjs/ui** (`1.6.3`, Apache-2.0 License) — minimal open-source spreadsheet engine in `app/src/components/office/univer-sheet-editor.tsx`.
- **@tabler/icons-react** (MIT License) — generic file-type glyphs in `app/src/components/office/office-file-icon.tsx` (zero third-party trademark logos).
- **wordcraft-cli** (`v0.21.0`, `storytold/wordcraft`, Apache-2.0 License) — optional on-demand `.docx`/`.html` to `.pdf` CLI verified by SHA-256 in `server/src/office/craft-tools.ts`.
- **gridcraft-cli** (`v0.20.0`, `storytold/gridcraft`, Apache-2.0 License) — optional on-demand `.xlsx` to `.html` CLI verified by SHA-256 in `server/src/office/craft-tools.ts`.
- Note: Zero paid or proprietary packages (`@univerjs-pro/*`, `@tiptap-pro/*`, `@tiptap-cloud/*`) are used or permitted.

## CopilotKit/OpenBot — asking before removing a shared MCP server (#803)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3258, commit `9c61ad251`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Ported: a server that belongs to the deployment is no longer removed by its switch alone;
  turning it off asks first and says who loses it. Adapted to Turno's switch, which still turns
  catalogue apps back on (the upstream replaces that switch with a Delete row):
  `app/src/components/manage/plugin-page.tsx`, with the behaviour test in
  `app/tests/personal-app-page.test.tsx`.

## CopilotKit/OpenBot — a long turn keeps less, and a long conversation opens once (#3343, #3872)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3343, commit `70e3c217`; PR #3872, commit
  `86cdda4f`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- #3343, older steps settle off the agent and each step is read once: `app/src/lib/copilot/live-window.ts`,
  `app/src/components/channels/tool-activity.tsx`, `app/src/lib/copilot/run-parts.ts`,
  `app/src/lib/plugins/tool-result.ts` and their tests. Adapted to this tree, whose
  `live-window.ts` came from #3310 and whose `tool-activity.tsx` predates the upstream's
  `live`/`appName` parameters; the cache here is keyed by the folder names only.
- #3872, what's new retries by itself and is said in its own words, and a conversation list that
  lands during the opening is the opening's to bring in: `app/src/components/channels/channel-chat.tsx`,
  `chat-transcript.tsx`, `conversation-view.tsx`, `app/src/components/ui/message-scroller.tsx`
  (the upstream's `keepTheBottomEdge` has no counterpart here: this tree's scroller keeps the
  reader's place through `keepTheReadersPlace` instead) and their tests.

## Email (app password) — IMAP/SMTP libraries (#126)

- **nodemailer** (MIT-0 License) — SMTP email transport with mandatory TLS in `server/src/plugins/email-app-password/client.ts`.
- **imapflow** (MIT License) — IMAP client with mandatory TLS for searching, reading, and saving sent emails in `server/src/plugins/email-app-password/client.ts`.
- **mailparser** (MIT License) — RFC-822 / MIME email parser in `server/src/plugins/email-app-password/client.ts`.

## CopilotKit/OpenBot — broker tool aliases, quoted evidence messages, and skill edit conflicts (#821, #822, #824)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3830, PR #3843 (broker tool aliases), PR #3757 (`QuotedMessage` for learning evidence), and PR #3779 (optimistic concurrency on edits).
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- Adapted to Turno in `shared/app-tool-aliases.ts`, `server/src/plugins/selection.ts`, `app/src/lib/skills/form.ts`, `app/src/components/skills/skill-tools.tsx`, `app/src/components/channels/quoted-message.tsx`, `app/src/components/learning/proposal-dialog.tsx`, `app/src/components/channels/voice-chat-card.tsx`, `server/src/plugins/plugin-store/skills.ts`, `server/src/plugins/route-groups/skills.ts`, and `app/src/components/skills/edit-skill.tsx`.

## CopilotKit/OpenBot — a request asked again, and a newer page said (#3894, #3728)

- Source: <https://github.com/CopilotKit/OpenBot>, PR #3894, commit `8c6375b74`; PR #3728, commit
  `5b4d639a2`.
- License: MIT, Copyright (c) 2026 CopilotKit (see `LICENSE-MIT-COPILOTKIT`).
- #3894, an answer given on an approval card stands only until the request leaves waiting, so a
  request the server asks about again offers its choices again:
  `app/src/components/approvals/inline-approval.tsx`, with the behaviour test in
  `app/tests/approval-asked-again.test.tsx`. This tree has no
  `app/src/components/settings-tools/admin-card-parts.tsx`, so that half has no counterpart here.
- #3728, a page left open across a release says a newer page is served, with Reload and a close
  that lasts until another build: `app/src/components/layout/new-version-banner.tsx`,
  `app/src/components/layout/update-banner.tsx`, `app/src/lib/deployment/queries.ts` and
  `app/src/lib/deployment/served-build.ts` (this tree predates the upstream's
  `lib/chunk-recovery.ts`, so the entry-script helpers live in the deployment module instead), with
  the browser and timer tests in `app/tests/new-version-banner.test.tsx` and its fixture.
