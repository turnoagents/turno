# Divergências Figma × app

Medido em `f577e50de`, com o export de tokens do Figma (24/11) e a leitura de `app/src`. Nada foi alterado. "Telas" é o número de arquivos `.tsx` que usam a peça ou a utilidade.

## Componentes

| Peça | Figma | App | Telas afetadas | Recomendação |
|---|---|---|---|---|
| Campo (`Input`) | 32 de altura · raio 8 · 13/20 · pad 10 | 36 (`h-9`) · raio 12 · 14/22 no 390 (13 a partir de md) · ícone por fora | 91 | Manter o app e corrigir o Figma para 36/12; se o CEO quiser o campo de 32, criar `size="md"` e migrar tela a tela. Nota: 14 px no celular fica abaixo dos 16 que o guia pede — as duas versões violam |
| Item de menu | 32 · pad 8 · raio 6 · gap 8 | 28 · pad 6 · raio 8 · gap 6 | 25 | Figma → app (28/8/8/6): engordar 25 telas por 4 px não se paga; 32 vira variante "confortável" se o celular pedir |
| Botão | pad 10/12 (com ícone 10/12) | pad 10/10 (com ícone 8/10) | 244 | Figma → app (10/10 e 8/10 com ícone); 2 px não valem 244 telas |
| Selo | 20 · raio 4 · tint de 15% em `#D4952A` · texto `#8A5A12` | 19 · raio 8 · tint de 10% (`amber-500/10` + `amber-700`) | 22 | Figma → app no raio (8) e no percentual (10%); o raio 4 contradiz a própria tabela do DS (controles 8) |
| Botão de ícone (leva 2) | 28 (sm) e 32 (md) · raio 8 | `Button size="icon-sm/icon"` 28/32 · raio 8 | 47 | Iguais; nada a mudar. `lg` 36 e os estados Hover/Foco/Desabilitado não foram medidos — pendência de leitura |
| Cartão de tarefa (leva 2) | pad 12 · raio 12 · borda `#E7E7E7` · gap 8 | `BoardCard`: p-3 · rounded-lg · border; gap vem do chamador | 6 | Iguais no cartão; o gap é do chamador e o gerador já o repõe (flex-col gap-2). Nada a mudar |

## Cores (camada semântica)

Nenhuma tela usa as utilidades novas (`bg-bg-*`, `text-text-*`), mas algumas usam a variável direto (`bg-(--tint-success)`, `border-(--border-default)`): `tint/success` e `tint/danger` nos cartões de área do Business, `border/default` na barra lateral e nos diálogos do Business. Alinhado em 25/11: no claro o contraste do ícone sobe (2,64 para 2,70 no sucesso; 4,20 para 4,25 no erro) e, no escuro, a borda muda de #2B2B2B para #2C2C2C.

| Token | Figma | App | Efeito hoje | Recomendação |
|---|---|---|---|---|
| `tint/success` | `#1FA97A` a 10% | `#1FA97A` a 10% (claro) e `#0CB981` a 15% (escuro) | ícone de área do Business | Igual |
| `action/secondary` (escuro) | `#262626` | `#262626` | nenhum | Igual |
| `border/default` (escuro) | `#2C2C2C` | `#2C2C2C` | barra lateral e diálogos do Business | Igual |
| `tint/danger` | `#C4473D` a 10% (claro) / `#E4877D` a 15% (escuro) | `#C4473D` a 10% (claro) / `#E4877D` a 15% (escuro) | ícone de área do Business | Igual |
| `brand/on-violet` | `#FFFFFF` | `#FFFFFF` (`--brand-on-violet`) | nenhum | Igual |

## Medidas

| Token | Figma | App | Recomendação |
|---|---|---|---|
| `layout/toolbar` | 48 | 56 na barra da página (52 no 390) | A variável do Figma está errada; corrigir para 56 |
| `layout/header` | 64 | nenhuma das 12 cascas usa | Remover do Figma ou documentar o uso |
| `layout/tabstrip` | 36 | a faixa de abas saiu do app | Manter no Figma só se voltar; hoje é peso morto |
| `layout/mobile-tabbar` | 56 | sem componente exportado | Manter e criar a peça no app quando a barra for componente |
| raios, controles 28/32/36/44, ícones 14/16/20, grade de 4 | 31 iguais | — | Nada a fazer |

O `bun scripts/design/check.ts` falha quando aparecer divergência nova e avisa quando uma destas deixar de existir, para a lista não envelhecer.

## Pendentes (o que falta para fechar as próximas peças)

| Peça | O que falta | Por quê |
|---|---|---|
| Selo | o fundo (pintura/variável) | O export trouxe `#D4952A` sem alfa e o render do quadro mostra um tint; ler antes de fechar |
| Avatar | decisão do Atlas | Não existe componente solto no app; hoje é círculo desenhado com tokens |
| Cabeçalho de coluna | criar a peça no app | Não existe componente exportado; a coluna é montada na página |
| Campo com rótulo | leitura do Figma | Não está no quadro extraído (2:15033) |
| Seletor | leitura do Figma | Idem |
| Interruptor | leitura do Figma | Idem |
| Caixa de seleção | leitura do Figma | Idem |
| Linha de lista | leitura do Figma | Idem |

Nenhuma delas foi tocada: o Figma está fechado esta noite e sem leitura nova não há valor do Figma para comparar.
