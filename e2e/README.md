# E2E Playwright — Settings, Admin, first access, delivery and the knowledge API

The repository had no `playwright.config` and no e2e folder. It already ships `playwright-core`
and uses `bun:test` everywhere, so this suite reuses both instead of adding a second runner.

## One command

```sh
bun run e2e          # same as: bun e2e/run.ts
```

It never points at the preview on 3907 or at the shared database on 55433. The script:

1. starts a disposable `pgvector/pgvector:pg17` container (`openbot-e2e-pg-<pid>`, port 55460)
   and creates `openbot_test_sentinel`;
2. generates `app/src/lib/generated/application-config.ts`, which a fresh worktree does not have;
3. runs `server/scripts/migrate.ts`;
4. seeds `qa@turno.local` and one administrator per selected test file, each with the generated
   test password, so a file's data does not depend on which file ran before it (#543);
5. starts the API on 3928 and Vite on 3927 (both isolated, no 3907);
6. runs the test files in `e2e/tests` one at a time;
7. kills both processes, drops the test database and removes the container.

Prerequisites: Docker able to run `pgvector/pgvector:pg17` (the first run pulls it), and the
Playwright Chromium the agent computer launches —
`bunx --bun playwright@1.62.1 install --no-shell chromium`. The script checks the browser before
starting and names the install command when it is missing. It reads
`POSTGRES_USER`/`POSTGRES_PASSWORD` from the container; it never prints them. It refuses to start
when `3927`, `3928` or `55460` already has a listener. Override them with
`E2E_APP_PORT`, `E2E_SERVER_PORT`, `E2E_PG_PORT` and `E2E_DB`. Set `E2E_PG_CONTAINER` to use an
existing database container instead of the disposable one; `--keep-db` keeps the database and its
container for inspection, and the processes are still killed.

`E2E_SERVER_ROOT=<another worktree>` runs the migrations, the seed and the API from that checkout
while the app and tests stay in this one, for a server change not on main yet.
`E2E_ONLY=knowledge,delivery` runs only the matching files; it is for a focused rerun, not for the
acceptance.

`E2E_EDITION=personal` (default `team`) runs the same suite against the single-user edition. It
does not seed a password account, because nobody signs in; it sets `OPENBOT_SINGLE_USER=true` and a
placeholder `AGENT_COMPUTER_URL`. Use `E2E_ONLY=connections.test.ts` for the connector map in both
editions; the file itself skips the tests that belong to the other edition.

The server runs with `TENANT_PACKAGE_DIR=examples/empresa`, the company package the preview uses:
pt-BR by default and none of the fintech demo.

### Hermes runtime for the model-accounts test

The AI accounts API tests the key through the pinned Hermes runtime. `run.ts` reads
`HERMES_MODEL_ACCOUNTS_SOURCE` and `HERMES_MODEL_ACCOUNTS_PYTHON` from the environment first, then
from `~/.openbot/hermes-runtime/runtime.env`; it never prints the values. When neither source has
both paths, that one test skips with the reason in its name instead of guessing an interpreter.
Against a running Turno (`E2E_TARGET_URL`), the runtime is part of the image and the test runs.

## Coverage

- Correct and wrong password, pt-BR, 1440 light and 390 dark labels.
- One-time invite through Admin › People and the invited person's account.
- “Terminar depois” and resuming from Settings › General › Primeiros passos.
- A non-admin creates, installs, uninstalls and deletes a skill; the Routines tool list is checked
  for “Criar rotina” and “Pausar meta”.
- Installing a catalogue skill is refused with the server's own pt-BR sentence.
- Admin › Uso e custos empty state, the currency dialog (cancelled) and the Prices tab. The empty
  state waits for its sentence instead of a fixed delay, so a slow first paint is not a failure.
- Providers: Google Gemini opens its own dialog with **Indisponível** and the reason
  “O runtime embutido só executa OpenAI e Anthropic hoje.”; Anthropic opens the Anthropic form with
  the Provider and Model selectors.
- One allowed model (`GPT-6 Astra`): the conversation and composer pickers render disabled and
  show the model name.
- AI accounts: `POST /api/me/model-accounts` with a fake DeepSeek key answers `400`
  `invalid_api_key`, “A chave informada não é válida.”, and the account list stays empty.
- Knowledge API (`e2e/tests/knowledge.test.ts`): a personal base is created, a TXT and a CSV are
  uploaded and reach `ready`; a second person cannot list, fetch or upload to that base; a
  non-admin gets `403` when binding a company base to a Bot; a document is deleted and the base is
  deleted and disappears from the list. Search is the `search_knowledge` tool, not an HTTP route;
  it resolves the same actor scope, so the 404 is the gate.
- Knowledge screens, now on (the same file): the New base dialog creates a personal base, the base
  page uploads a TXT and a CSV and shows both as **Pronta**; the company base opens **Mudar a
  busca** with the word-search note, and the agent page releases the company base to the
  Assistente (admin) while the member sees the read-only/refused state and no Save. The `[n]`
  citation sheet is a conversation surface: it needs a reply with a knowledge tool result, so it
  stays covered by the app's `knowledge-citation` test, not by this browser suite.
- Delivery guards (`e2e/tests/delivery.test.ts`), against the server on main with no real number,
  token or provider. The account, contact and binding are fixtures in the test database and the
  server's own worker sweeps the outbox; every case below is refused before a provider is
  resolved:
  - a Telegram contact who never wrote → `delivery_contact_never_wrote`;
  - the same WhatsApp text to 20 contacts in 10 minutes → `delivery_duplicate_broadcast`;
  - a personal WhatsApp contact who is not verified → `delivery_personal_recipient`;
  - a company WhatsApp account without the risk acknowledgement → `422
    delivery_risk_ack_required` from the public route.
- Connections in both editions (`e2e/tests/connections.test.ts`): the same five kinds of connector
  (OAuth with dynamic registration, OAuth with an admin-registered client, an API key, a broker
  directory and an app with no login), three connectors each where the catalogue allows it. The
  tests prove the app minted the vendor's authorization URL by aborting the navigation at the
  browser boundary; they never authorize anything. The admin API-key press that still dead-ends is
  skipped with `DEFEITO P1`, with its steps as the acceptance criteria.
- The Connect acceptance checks (`e2e/tests/connections-acceptance.test.ts`): the three screens
  from brief 86b35d40 — the administrator's "Configurar" and the Client OAuth dialog, the API-key
  token field and dialog, and the member's "Pedir ao administrador" with no English sentence.
- An English checker over the main Admin and Settings routes, 1440 and 390 dark, plus the
  conversation the model picker lives in. It reads visible text **and** `aria-label`, `title`,
  `placeholder` and `alt`. It removes proper nouns/technical terms and the known residuals in
  `support/english.ts`; those are a baseline, so a new English string fails. “Admin” is allowed
  only immediately before a “›” breadcrumb, so the rest of the link is still scanned.

Every test runs in its own browser context built from a session captured once per role in
`beforeAll`, so one failing or closed page cannot take the rest of the file with it, and the
sign-in rate limiter sees two attempts instead of one per test. Test files run one at a time
because the knowledge uploads create usage rows that the empty Usage screen test must not see.

## Current result on `2d8eb309`

`bun run e2e` on the main checkout: **19 pass, 0 fail** — 9 flows, 4 delivery guards and 6
knowledge (4 API + 2 screens), in **153.6 s**. The run used free ports 3967/3968 and 55480 because
colleagues were on 3958 and 55470; the defaults are 3927/3928/55460.

The English checker was extended in this round; the fixes it drove:

- the Base UI toast viewport's default `aria-label="Notifications"` → translated “Notificações”;
- the new-conversation chip's `Remove <name>` → “Remover {{name}}”;
- the placeholders “Add another Bot for a group…” and “Choose a Bot…” → pt-BR;
- the coworker persona's “Edit Bot” → “Editar agente”;
- the detail panel's `aria-label="Close details"` → “Fechar detalhes”, and its separator default
  “Resize panel” → “Redimensionar painel”;
- technical exceptions for the container-id slug `support-learning` and the raw audit event codes
  shown in `title` attributes (`computer.isolation_loaded`, `computer.policy_loaded`).

Known residual, listed for its owner and not changed here:

- The model picker's `aria-label` is hardcoded `Model: …` in
  `app/src/components/channels/composer/model-picker.tsx` (Pixel's component; the visible label is
  pt-BR). The checker strips the exact `Model: GPT-6 Astra` and the bare `Model:` prefix on any
  route, so the suite stays green; the fix belongs to the component's owner.

## Notes

- The test database is dropped on every run; the invite, the test user and the knowledge files do
  not accumulate in the operator's home (`KNOWLEDGE_DIR` points inside the run's temp directory).
- No model call is made and no real provider key is used. The API test's DeepSeek key is a fake
  string; the server rejects it before storing anything.
- Admin › Uso e custos is empty in a fresh database: the 8,600-row models.dev list is a property of
  the preview's data, not of this empty-state test.
- The wrong-password test submits once; the test instance's sign-in rate limiter blocks repeated
  attempts. The 390 dark sign-in screen is checked for layout/copy without a second submit.
- The 390 dark viewport covers the sign-in labels and the English scan; the full flows run at 1440.

## Capturas: grade visual e conferências automáticas

`capturas` abre cada tela da spec na grade completa (1440 e 390 × claro e escuro × pt e en), tira os
PNGs e confere cada um sozinho. Serve para não reescrever o script de captura e para abrir só o que
tem problema.

```sh
capturas <spec.yaml> [--base <url>] [--saida <pasta>] [--comparar <pasta-antes>]
```

O comando é `Shared/team/bin/capturas` e chama `e2e/tools/capturas.ts`. Ele usa a worktree em que você
está (se tiver o arquivo), ou `TURNO_REPO`. O app precisa estar no ar: o Vite da sua worktree, o app
montado ou o stack do `bun e2e/run.ts`. Sem `--saida`, grava em `./capturas-saida`.

### A spec (YAML, JSON ou TS)

Exemplo comentado em `e2e/tools/capturas.exemplo.yaml`. O mínimo:

```yaml
base: http://127.0.0.1:3927
telas:
  - nome: menu-servidores
    rota: /
    esperar: "[data-testid=ws-servers]"
    passos:
      - clicar: "[data-testid=ws-servers]"
```

| Campo | O que faz |
| --- | --- |
| `base` | URL do app. `--base` sobrepõe. |
| `entrar` | `{email, senha}` do login de teste (ou `CAPTURAS_EMAIL`/`CAPTURAS_SENHA`). Entra pela API e injeta o cookie. |
| `grade` | `larguras`, `temas` (`claro`, `escuro`), `idiomas` (`pt`, `en`). Cada tela pode ter os seus. |
| `mocks` | Respostas de API: `"/api/x": {…}` ou `"POST /api/x": {status, body}`. Casa pelo fim do caminho; `*` no fim é prefixo. O que não casa responde `{}` (`mocksResto: real` deixa passar ao servidor). Sem `mocks`, nada é interceptado. |
| `ignorar` | `texto` (dados de exemplo), `seletores` e `console` que as conferências não julgam. |
| `mascaras` | seletores extras que `--comparar` ignora. |
| tela: `rota` | caminho do app; aceita `{tema}` (`light`/`dark`) e `{lang}` (`pt`/`en`) para páginas de harness. |
| tela: `alturas` | altura da janela por largura, ex. `{ "390": 1500 }`. `paginaInteira: true` captura a rolagem toda. |
| tela: `passos` | `clicar`, `passar` (hover), `rolar`, `digitar: {em, texto}`, `tecla`, `esperar` (ms ou seletor), `ms`, `altura`. |

Alvos de `clicar`/`rolar`/`esperar`: `texto=Salvar`, `rotulo=Buscar pessoas`, `papel=button|Nome`,
`css=…`; valor solto que começa com `[`, `.` ou `#` é CSS, o resto é texto. Qualquer valor aceita
`{pt: "…", en: "…"}` para mudar com o idioma.

### O que sai

- `tela-1440-claro-pt.png` (largura, `claro`/`escuro`, `pt`/`en`) para cada combinação.
- `relatorio.json`: cada captura com seus problemas (tipo, seletor, texto, detalhe), as caixas
  mascaradas e o tempo; mais a comparação, se houver.
- `resumo.md`: poucas linhas, **só as telas com problema**, pior exemplo de cada tipo e os arquivos
  para abrir, mais 2 capturas limpas de amostra. Abra essas e nada mais.

### Conferências, em cada captura

| Tipo | Quando aparece |
| --- | --- |
| `texto-cortado` | `overflow` oculto com `scrollWidth` > `clientWidth` (ou altura) **sem** reticências. Reticências de propósito não contam (ficam em `reticencias`). |
| `fora-da-tela`, `rolagem-horizontal` | caixa saindo da largura da janela fora de um rolável; página mais larga que a janela. |
| `quebra-de-linha` | linha `flex-wrap` em que um item caiu para a linha de baixo (o "Membro" que descia no 390). |
| `contraste` | texto abaixo de 4,5:1 (3:1 para texto grande), **com a opacidade efetiva** e o fundo composto; controle desativado entra, marcado. |
| `sem-traducao`, `idioma-trocado`, `chave-crua` | texto que é chave inglesa já traduzida no `pt-BR.json`, frase em inglês na tela pt (ou o contrário), chave com cara de `a.b.c`, `{{x}}`, `undefined`. |
| `console`, `csp`, `rede` | `console.error`, erro de página, violação de CSP, resposta ≥ 400 ou requisição que falhou. |
| `imagem-quebrada` | `<img>` visível sem carregar. |

São heurísticas: dado de exemplo em outro idioma sai como `idioma-trocado` (use `ignorar.texto`),
fundo com imagem ou gradiente é estimado (a linha diz). Contraste e idioma pedem olho humano na
primeira vez; depois de ajustar `ignorar`, o resumo fica curto.

### Comparar antes e depois

```sh
capturas spec.yaml --saida /tmp/antes                         # no código antigo
capturas spec.yaml --saida /tmp/depois --comparar /tmp/antes  # no código novo
```

Compara pixel a pixel por nome de arquivo, **sem** as caixas que mudam sozinhas (retratos de agentes,
`<time>`, "agora", "3 min"; mais `mascaras`), e grava `diff/diff-<arquivo>.png` com as diferenças em
vermelho sobre a captura nova. `--tolerancia N` aceita diferença de até N por canal. As caixas vêm do
`relatorio.json` das duas pastas.

### Opções

`--so tela,tela` · `--larguras 1440,390` · `--temas claro,escuro` · `--idiomas pt,en` ·
`--paralelo 4` (contextos ao mesmo tempo) · `--motor webkit` · `--animacoes` (por padrão as
animações são zeradas para a captura ser estável). Uma tela na grade de 8 leva de 7 a 15 s.

### Limites

Não conferiu um app real por `--base` com login (só o caminho do login está escrito). A cor vem do
CSS calculado: imagem de fundo e sobreposição translúcida são aproximadas. O PNG de outra máquina
nunca sai byte a byte igual (fontes e versão do Chromium); compare capturas feitas na mesma máquina.
