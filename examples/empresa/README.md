# Empresa — pacote genérico

Um pacote de empresa sem ramo definido: um único Bot geral embutido, um canal e marca neutra. Não
tem `vertical.yaml`, não tem leads e não recebe nenhuma ferramenta de vertical. É o pacote que sobe
a Plataforma aberta para um testador; um pacote de vertical é opcional por cima.

## O que tem

| Arquivo | O que declara |
| --- | --- |
| `brand.yaml` | O id e o nome do produto. É o único lugar que nomeia a empresa. |
| `agents.yaml` | O Bot `assistente`, embutido e sem ferramentas de vertical. |
| `channels.yaml` | O canal `geral`, com o `assistente`. |
| `model.yaml` | Provider, referência da credencial e `${EMPRESA_MODEL}`. |
| `knowledge.yaml` | `sources: []`; nenhuma fonte de conhecimento pré-configurada. |

Não há `leads.json`, `vertical.yaml`, skills ou dados fictícios de um ramo. O registro genérico do
servidor lê `vertical.yaml`; sem esse arquivo, `toolsFor` devolve `[]` e a rota de leads de qualquer
vertical responde `404`.

## Subir

1. Crie o banco e rode as migrações normalmente.
2. Suba o servidor com o pacote e login por e-mail e senha:

```sh
cd server
OPENBOT_PERSISTENCE=postgres \
DATABASE_URL=postgres://... \
KEY_ENCRYPTION_KEY=... \
PORT=3907 \
TENANT_PACKAGE_DIR=../examples/empresa \
BETTER_AUTH_SECRET=... \
BETTER_AUTH_URL=http://localhost:3907 \
INITIAL_ADMIN_EMAILS=admin@empresa.local \
OPENBOT_PASSWORD_AUTH=true \
TRUSTED_ORIGINS=http://localhost:3907 \
OPENAI_API_KEY=... \
EMPRESA_MODEL=gpt-5.6-terra \
bun src/index.ts
```

3. Crie a primeira conta. O cadastro público fica fechado; o seed é o caminho de hoje:

```sh
cd server
OPENBOT_PASSWORD_AUTH=true ... OPENBOT_SEED_PASSWORD=... \
OPENBOT_SEED_EMAIL=admin@empresa.local \
OPENBOT_SEED_NAME="Admin Empresa" \
OPENBOT_SEED_CHANNEL_ID=geral \
bun scripts/seed-user.ts
```

O seed não imprime a senha. Rodar de novo é seguro: ele atualiza a conta e a associação ao canal.
Para outra pessoa, rode o seed com outro `OPENBOT_SEED_EMAIL`; não há tela de criação de conta
ainda.

## Marca

Troque apenas `tenant.id` e `tenant.product_name` em `brand.yaml`. O id é a identidade do pacote no
banco (`deployment_packages.tenant_id`); mudá-lo depois de um deploy é uma migração de pacote, não
uma edição de texto. O nome é o que aparece no produto.

## Modelo

`model.yaml` aponta para `openai-api-key` e usa `${EMPRESA_MODEL:-gpt-5.6-terra}`. A chave vem do
cofre de credenciais do deployment ou de `OPENAI_API_KEY`; nunca coloque a chave neste arquivo.
Para um gateway OpenAI-compatible, ajuste `OPENAI_BASE_URL` e `OPENAI_API_KEY` no ambiente.
