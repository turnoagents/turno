/**
 * O SITE DE UMA FONTE, COM A MARCA QUE `shared/marks` JÁ EMBUTE (#457).
 *
 * A REGRA QUE MANDA AQUI: nenhuma logo vem da rede (#381 N5). O `SourceFavicon` apontava um `<img>`
 * para o serviço de favicons do Google, o que mandava a terceiros todo domínio que um agente lia; um
 * proxy nosso também está fora, por abrir caminho de SSRF. Este ficheiro é a terceira via: uma tabela
 * de domínio para o id de uma arte que já viaja no pacote.
 *
 * CASAR PELO DOMÍNIO REGISTRÁVEL, NÃO PELO HOST. Uma fonte é quase sempre um subdomínio — `web.dev` é
 * `www.web.dev`, e a referência do CEO tem `docs.github.com`, `developer.apple.com`, `help.okta.com`,
 * `en.wikipedia.org`. Casar pelo host perderia todos. A tabela guarda o domínio registrável, e o
 * casamento aceita qualquer subdomínio dele.
 *
 * O QUE NÃO ESTÁ AQUI FICA COM O GLOBO. A regra do `shared/marks/README.md` vale tal e qual: um
 * monograma inventado é pior que nenhuma logo, porque lê como se fosse a marca do dono. Um IP, um
 * `localhost` e um domínio que ninguém reconhece não têm logo, e é isso que se desenha.
 *
 * CADA VALOR É UM FICHEIRO QUE EXISTE. Não há aqui nada desenhado para esta tela; `site-marks.test.ts`
 * falha se um valor apontar para um id sem `.svg` em `shared/marks`, e é o que impede a tabela de
 * prometer uma logo que o pacote não tem.
 */

/** Como se lê o domínio de uma fonte: sem `www.`, em minúsculas, sem porta nem caminho. */
export function siteDomain(site: string | null | undefined): string | null {
  const text = (site ?? "").trim().toLowerCase();
  if (!text) return null;
  /*
   * Aceita tanto um host (`www.google.com`) como um endereço inteiro (`https://web.dev/x`), porque
   * `ResearchSource.site` é o host mas um chamador pode passar o `url`. Um endereço com esquema é
   * lido pela `URL`; o resto é tratado como host, e o que não for host volta `null`.
   */
  let host = text;
  if (text.includes("://")) {
    try {
      host = new URL(text).hostname;
    } catch {
      return null;
    }
  }
  host = host.split("/")[0]?.split(":")[0]?.replace(/\.$/, "") ?? "";
  if (!host) return null;
  /*
   * Um IP e um `localhost` não são um site com marca: `127.0.0.1`, `192.168.0.1`, `[::1]`. A regra é
   * a forma, não uma lista de endereços.
   */
  if (host === "localhost" || host.endsWith(".localhost")) return null;
  if (host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host))
    return null;
  if (!host.includes(".")) return null;
  return host.replace(/^www\./, "");
}

/**
 * As terminações em que o registrável tem três etiquetas (`co.uk`, `com.br`, `github.io`). Sem esta
 * lista, `docs.github.io` casaria com `io` e um `co.uk` casaria com `uk`.
 */
const MULTI_PART_SUFFIXES: ReadonlySet<string> = new Set([
  "ac.uk",
  "co.in",
  "co.jp",
  "co.nz",
  "co.uk",
  "com.au",
  "com.br",
  "com.mx",
  "com.tr",
  "edu.au",
  "github.io",
  "gitlab.io",
  "gov.uk",
  "netlify.app",
  "org.uk",
  "pages.dev",
  "vercel.app",
]);

/** O domínio registrável de um host: `en.wikipedia.org` → `wikipedia.org`. */
export function registrableDomain(domain: string): string {
  const labels = domain.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  const take = MULTI_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
  return labels.slice(-take).join(".");
}

/**
 * AS MARCAS QUE JÁ EXISTEM EM `shared/marks`, POR DOMÍNIO REGISTRÁVEL.
 *
 * Cada valor é um ficheiro do diretório — nunca um desenho novo. Onde o ficheiro tem outro nome, a
 * escolha está explicada na linha. Só entra o que a arte cobre de verdade: um domínio cujo dono não
 * tem ficheiro fica de fora e cai no globo, como manda o README.
 */
export const SITE_MARKS: Readonly<Record<string, string>> = Object.freeze({
  // Big tech.
  "google.com": "google-color",
  "gmail.com": "gmail",
  "youtube.com": "google", // Sem arte própria embutida; a do Google é a do dono.
  "microsoft.com": "microsoft",
  "live.com": "microsoft-outlook",
  "office.com": "microsoft-365",
  "sharepoint.com": "microsoft-sharepoint",
  "azure.com": "microsoftazure",
  "github.com": "github",
  "githubusercontent.com": "github",
  "gitlab.com": "gitlab",
  "apple.com": "apple",
  "openai.com": "openai",
  "chatgpt.com": "openai",
  "anthropic.com": "anthropic",
  "claude.ai": "claude",
  "atlassian.com": "atlassian",
  "notion.so": "notion",
  "slack.com": "slack",
  "figma.com": "figma",
  "vercel.com": "vercel",
  "netlify.com": "netlify",
  "cloudflare.com": "cloudflare",
  "linear.app": "linear",
  "stripe.com": "stripe",
  "postman.com": "postman",
  "supabase.com": "supabase",
  "railway.app": "railway",
  "prisma.io": "prisma",
  "digitalocean.com": "digitalocean",
  "datadog.com": "datadog",
  "grafana.com": "grafana",
  "sentry.io": "sentry",
  "mastercard.com": "mastercard",
  "visa.com": "visa",

  // Documentação e conhecimento, que é o que uma pesquisa cita.
  "web.dev": "google", // O favicon de web.dev é o do Google; a arte embutida é a mesma.
  "developer.mozilla.org": "mdnwebdocs",
  "mozilla.org": "mdnwebdocs", // A arte do MDN é a do dono da fundação.
  "wikipedia.org": "wikipedia",
  "developer.apple.com": "apple",
  "learn.microsoft.com": "microsoft",

  // Identidade e segurança, que é o tema da referência.
  "1password.com": "1password",
  "auth0.com": "auth0",
  "okta.com": "okta",
  "duo.com": "okta", // Sem arte própria; a do dono.

  // Produtividade e negócio.
  "airtable.com": "airtable",
  "asana.com": "asana",
  "trello.com": "trello",
  "clickup.com": "clickup",
  "monday.com": "monday",
  "hubspot.com": "hubspot",
  "salesforce.com": "salesforce",
  "dropbox.com": "dropbox",
  "canva.com": "canva",
  "calendly.com": "calendly",
  "discord.com": "discord",
  "telegram.org": "telegram",
  "whatsapp.com": "whatsapp",
  "x.com": "xai",
  "twitter.com": "xai",
});

/**
 * O id da marca de um site, ou `null` quando `shared/marks` não tem uma.
 *
 * `null` é uma resposta, não uma falha: é o que faz o globo aparecer em vez de um monograma.
 */
export function siteMarkId(site: string | null | undefined): string | null {
  const domain = siteDomain(site);
  if (!domain) return null;
  /*
   * Primeiro o domínio exato (uma entrada como `developer.mozilla.org` quer uma marca diferente do
   * resto do `mozilla.org`), depois o registrável. Duas leituras, nunca uma busca por sufixo solto,
   * que casaria `notgoogle.com` com `google.com`.
   */
  return SITE_MARKS[domain] ?? SITE_MARKS[registrableDomain(domain)] ?? null;
}
