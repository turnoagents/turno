#!/usr/bin/env python3
"""Gera as entradas do catálogo de Conexões a partir da sondagem e dos dados do lote.

Só entra o que a sondagem viu vivo e com OAuth público utilizável (registro dinâmico, PKCE S256,
endpoints https, `none` aceito no endpoint de token). Qualquer outro caso é recusado com motivo.

Regras do lote:
- A chave é o slug mais `-mcp`. Linhas de corretor (Composio, Arcade) usam slug puro: um app com o
  mesmo nome seria recusado como ambíguo (ver composio-access.test.ts). Sem a lista de toolkits deles
  aqui, todas as chaves do lote levam o sufixo.
- O texto-fonte (`summary`, `category`) é inglês. A tradução pt-BR fica em pt-BR.json.
- Toda entrada sai com `untested: true`: escrita pede aprovação antes de qualquer regra salva.
- Os oito com domínio diferente do site levam o link da documentação do fabricante (`doc`), e o
  endereço citado nele (`doc_cita`) tem de ser o endereço do MCP usado.

Uso:
  python3 -I gera_entradas.py <sondagem.json> <lote1-dados.json> <catalogo-de-referencia> > bloco.ts
"""

import json
import os
import sys
import urllib.parse


def origem(url):
    p = urllib.parse.urlsplit(url)
    return f"{p.scheme}://{p.netloc}"


def caminho(url):
    return urllib.parse.urlsplit(url).path or "/"


def https(*urls):
    return all(u.startswith("https://") for u in urls if u)


def recusa(slug, motivo):
    print(f"RECUSADO {slug}: {motivo}", file=sys.stderr)
    return None


def bloco_admin(slug, sonda, dados, site, criador):
    """Cliente cadastrado pelo administrador, como o Google de hoje: sem registro dinâmico.

    O administrador registra o cliente no fornecedor e cola o id e o segredo. Por isso a entrada
    tem escopos (nunca vazios), o método do token segue o que o fornecedor publica (basic só se
    aceito) e `readOnly` só entra quando todos os escopos pedidos são de leitura.
    """
    chave = slug + "-mcp"
    am = sonda.get("token_endpoint_auth_methods_supported") or []
    if not am:
        return recusa(slug, "não publica método de token; não dá para afirmar o formato")
    if not any(m in am for m in ("client_secret_basic", "client_secret_post")):
        return recusa(slug, f"nenhum método com segredo publicado: {am}")
    urls = [sonda.get("authorization_endpoint"), sonda.get("token_endpoint")]
    if not all(urls) or not https(*urls, sonda.get("revocation_endpoint")):
        return recusa(slug, "endpoint ausente ou não https")
    escopos = dados.get("escopos") or []
    if not escopos:
        return recusa(slug, "sem escopos escolhidos")
    publicados = set(sonda.get("escopos_as") or sonda.get("escopos_recurso") or [])
    if not publicados or not set(escopos) <= publicados:
        return recusa(slug, f"escopo fora do publicado: {sorted(set(escopos) - publicados)}")
    doc = dados.get("doc")
    if doc and not https(doc):
        return recusa(slug, "link de documentação sem https")
    if doc and dados.get("doc_cita") != sonda["url"]:
        return recusa(slug, f"doc cita {dados.get('doc_cita')}, a entrada usa {sonda['url']}")
    if not https(site):
        return recusa(slug, "site sem https")
    metodo = '      tokenAuthMethod: "client_secret_basic",\n' if "client_secret_basic" in am else ""
    revoke = sonda.get("revocation_endpoint")
    linhas_revoke = f'      revokeUrl: {json.dumps(revoke)},\n' if revoke else ""
    escopos_txt = ", ".join(json.dumps(e) for e in escopos)
    auth = (
        "{\n"
        '      kind: "user-oauth",\n'
        f"      authorizationUrl: {json.dumps(sonda['authorization_endpoint'])},\n"
        f"      tokenUrl: {json.dumps(sonda['token_endpoint'])},\n"
        f"{linhas_revoke}"
        f"      scopes: Object.freeze([{escopos_txt}]),\n"
        f"{metodo}"
        "    }"
    )
    comentario_doc = f"    // Documentação do fabricante, que cita este endereço: {doc}\n" if doc else ""
    readonly = "    readOnly: true,\n" if dados.get("solo_leitura") else ""
    return (
        "  {\n"
        "    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.\n"
        f"{comentario_doc}"
        f"    key: {json.dumps(chave)},\n"
        f"    title: {json.dumps(dados['titulo'], ensure_ascii=False)},\n"
        f"    vendor: {json.dumps(criador, ensure_ascii=False)},\n"
        f"    summary: {json.dumps(dados['resumo'], ensure_ascii=False)},\n"
        f"    category: {json.dumps(dados['categoria'], ensure_ascii=False)},\n"
        f"    host: {json.dumps(origem(sonda['url']))},\n"
        f"    path: {json.dumps(caminho(sonda['url']))},\n"
        f"    auth: {auth},\n"
        "    writeTools: Object.freeze([]),\n"
        "    readTools: Object.freeze([]),\n"
        f"{readonly}"
        "    untested: true,\n"
        f"    docsUrl: {json.dumps(doc or site)},\n"
        "  },\n"
    )


def bloco(slug, sonda, dados, site, criador):
    if dados.get("cliente") == "admin":
        return bloco_admin(slug, sonda, dados, site, criador)
    chave = slug + "-mcp"
    if sonda["classe"] == "aberto":
        auth = 'Object.freeze({ kind: "none" })'
    else:
        if sonda.get("dcr") is not True or sonda.get("pkce_s256") is not True:
            return recusa(slug, "sem registro dinâmico ou sem PKCE S256")
        am = sonda.get("token_endpoint_auth_methods_supported") or []
        if "none" not in am:
            return recusa(slug, f"endpoint de token não aceita 'none': {am}")
        urls = [sonda.get("authorization_endpoint"), sonda.get("token_endpoint"), sonda.get("registration_endpoint")]
        if not all(urls) or not https(*urls, sonda.get("revocation_endpoint")):
            return recusa(slug, "endpoint ausente ou não https")
        revoke = sonda.get("revocation_endpoint")
        linhas_revoke = f'      revokeUrl: {json.dumps(revoke)},\n' if revoke else ""
        auth = (
            "{\n"
            '      kind: "user-oauth",\n'
            f"      authorizationUrl: {json.dumps(sonda['authorization_endpoint'])},\n"
            f"      tokenUrl: {json.dumps(sonda['token_endpoint'])},\n"
            f"{linhas_revoke}"
            "      scopes: Object.freeze([]),\n"
            '      clientRegistration: "dynamic",\n'
            f"      registrationUrl: {json.dumps(sonda['registration_endpoint'])},\n"
            "    }"
        )
    doc = dados.get("doc")
    if doc and not https(doc):
        return recusa(slug, "link de documentação sem https")
    if doc:
        cita = dados.get("doc_cita")
        if cita != sonda["url"]:
            return recusa(slug, f"doc cita {cita}, a entrada usa {sonda['url']}")
    if not https(site):
        return recusa(slug, "site sem https")
    comentario_doc = (
        f"    // Documentação do fabricante, que cita este endereço: {doc}\n" if doc else ""
    )
    return (
        "  {\n"
        "    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.\n"
        f"{comentario_doc}"
        f"    key: {json.dumps(chave)},\n"
        f"    title: {json.dumps(dados['titulo'], ensure_ascii=False)},\n"
        f"    vendor: {json.dumps(criador, ensure_ascii=False)},\n"
        f"    summary: {json.dumps(dados['resumo'], ensure_ascii=False)},\n"
        f"    category: {json.dumps(dados['categoria'], ensure_ascii=False)},\n"
        f"    host: {json.dumps(origem(sonda['url']))},\n"
        f"    path: {json.dumps(caminho(sonda['url']))},\n"
        f"    auth: {auth},\n"
        "    writeTools: Object.freeze([]),\n"
        "    readTools: Object.freeze([]),\n"
        "    untested: true,\n"
        f"    docsUrl: {json.dumps(doc or site)},\n"
        "  },\n"
    )


def main():
    if len(sys.argv) != 4:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sondagem_path, dados_path, referencia = sys.argv[1], sys.argv[2], sys.argv[3]
    sondagem = {x["slug"]: x for x in json.load(open(sondagem_path, encoding="utf-8")) if "classe" in x}
    dados = json.load(open(dados_path, encoding="utf-8"))
    idx = {p["slug"]: p["version"] for p in json.load(open(os.path.join(referencia, "catalog.json"), encoding="utf-8"))["plugins"]}
    saida, recusados = [], 0
    for slug, d in dados.items():
        if slug.startswith("_"):
            continue
        if slug not in sondagem:
            recusa(slug, "não sondado")
            recusados += 1
            continue
        if sondagem[slug]["classe"] not in ("aberto", "oauth_pronto", "oauth_incompleto"):
            recusa(slug, f"classe {sondagem[slug]['classe']}")
            recusados += 1
            continue
        ref = json.load(open(os.path.join(referencia, slug, idx[slug] + ".json"), encoding="utf-8"))
        texto = bloco(slug, sondagem[slug], d, ref.get("websiteUrl"), ref.get("creatorName"))
        if texto is None:
            recusados += 1
            continue
        saida.append(texto)
    sys.stdout.write("".join(saida))
    print(f"geradas {len(saida)}, recusadas {recusados}", file=sys.stderr)


if __name__ == "__main__":
    main()
