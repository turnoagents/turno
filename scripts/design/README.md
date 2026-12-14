# scripts/design — do Figma ao código

Ferramenta do piloto #495. Lê o Figma, confere os tokens e gera a tela. **Não escreve no app**: nada
aqui entra no bundle, e o `pt-BR.json` não é tocado.

## Comando único

```sh
bun scripts/design/check.ts
```

Confere os tokens do Figma contra `app/src/styles/app-look.css` e `app/src/theme.css`, confere o mapa
contra o quadro exportado e verifica se os arquivos gerados estão atualizados. Sai diferente de zero
quando aparece divergência **nova**; as conhecidas vivem em `known-divergences.json`, com motivo e
dono. Divergência conhecida que deixou de existir vira aviso para sair da lista.

## O que cada peça faz

| Arquivo | O que faz |
|---|---|
| `import-tokens.ts` | Export DTCG do Figma → `tokens/figma.tokens.json` (normalizado) |
| `gen-tokens.ts` | Tokens → `out/figma-tokens.css`; `--check` compara e `--write` grava |
| `compare-tokens.ts` | Tabela Figma × app (cor e medida) em `brutos/` e no terminal |
| `gen-screen.ts` | Árvore do quadro + mapa → `preview/tarefas-390.tsx`; `--check` compara |
| `capture.ts` | Abre a prévia a 390 × 844 e salva claro e escuro em `brutos/capturas/` |
| `check.ts` | O comando acima |

`components.map.json` é o contrato: chave = conjunto (COMPONENT_SET) do Figma, valor = peça do app,
props, slots, ícones e cores. Componente do quadro sem entrada no mapa **falha** o check; peça sem
mapa nunca é copiada.

## Prévia

```sh
bun --bun app/node_modules/vite/bin/vite.js --config scripts/design/preview/vite.config.ts
```

`http://127.0.0.1:4981/` (e `?theme=dark`). A prévia importa os componentes e o CSS do app pelo
alias `@`, com o React e os plugins do pacote `app` — por isso ela mora fora de `app/` sem duplicar
dependência. `preview/.vite` e `preview/dist` são cache local.

## Rodar os testes

```sh
bun scripts/generate-app-config.ts   # a prévia e o tsc apontam para o app
cd scripts/design && bun test
```

O `bun test` da raiz carrega o preload do app e precisa do `generate-app-config`; este teste não. O `tsc` do tool, sim, porque segue os imports do app.

O tool é conferido por `bunx tsc --noEmit -p scripts/design/tsconfig.json`; a prévia é conferida
renderizando (o Vite resolve o React do pacote `app`, o tsc não). O app não é typechecked aqui: ele
não muda.
