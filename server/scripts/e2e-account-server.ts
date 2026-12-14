/**
 * Só o suficiente para a prova ponta a ponta do #392 numa VM: as rotas reais de servidores da conta
 * (`createAccountServerStore` + `createAccountServerRoutes`), sem a app inteira.
 *
 *   DATABASE_URL=... ACCOUNT_PORT=3201 bun scripts/e2e-account-server.ts
 *
 * `POST /api/servers/claims` exige sessão; aqui "sessão" é um cabeçalho de teste, porque o que se
 * prova é o script de instalação e o registro, não o login. O `origin` do comando sai da URL do
 * pedido, como em produção — então a VM precisa chamar o endereço pelo qual ela alcança este Mac.
 */
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { createAccountServerRoutes } from "../src/servers/routes";
import { createAccountServerStore } from "../src/servers/store";

const port = Number(process.env.ACCOUNT_PORT ?? 3201);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const database = createDatabase(databaseUrl);
const store = createAccountServerStore({ database });

/** A "session" of the proof: a header. The real sign-in is the app's and is out of scope. */
const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  const owner = context.req.header("x-test-owner") ?? "";
  if (!owner) return context.json({ error: "unauthorized" }, 401);
  context.set("actor", {
    id: owner,
    email: `${owner}@teste.local`,
    role: "user",
  } as never);
  await next();
};

const app = new Hono();
app.route("/api/servers", createAccountServerRoutes(store, requireUser));

// O mesmo arquivo que a app real serve em `GET /install-server.sh` (#392).
app.get("/install-server.sh", async (context) =>
  context.text(
    await Bun.file(
      new URL("../../scripts/install-server.sh", import.meta.url).pathname,
    ).text(),
    200,
    { "content-type": "text/x-shellscript; charset=utf-8" },
  ),
);
// O script usa `/api/v2/organizations/default/deployment` para saber que o Turno subiu; aqui basta.
app.get("/api/v2/organizations/default/deployment", (context) =>
  context.json({ ok: true }),
);

export default {
  port,
  // A VM alcança este Mac pelo endereço do host do Lima, não por 127.0.0.1.
  hostname: process.env.ACCOUNT_HOSTNAME ?? "0.0.0.0",
  fetch: app.fetch,
};
