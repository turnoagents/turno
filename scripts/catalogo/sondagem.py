#!/usr/bin/env python3
"""Sondagem sem login dos servidores MCP do catálogo de referência.

Só lê. Para cada servidor http: um `initialize` anônimo (sem credencial, sem chamar ferramentas)
e, se ele pedir login, os metadados públicos de OAuth (RFC 9728 e RFC 8414). Não registra cliente
(DCR não é chamado), não envia token e não grava nada fora do diretório de saída.

Uso:
  python3 -I sondagem.py <catalogo-de-referencia> <diretorio-de-saida> [slug,slug,...]

Saída: <diretorio-de-saida>/sondagem.json e sondagem.md.
"""

import concurrent.futures as cf
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

UA = "openbot-catalogo-sondagem/1.0"
TIMEOUT = 10
INIT = json.dumps(
    {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "openbot-catalogo-sondagem", "version": "1.0"},
        },
    }
).encode()

# Fora do catálogo por decisão do pedido (cripto e corretoras, por ora).
EXCLUIR = {
    "aave": "cripto",
    "coinbase": "cripto e corretora",
    "robinhood": "corretora",
    "coingecko": "cripto",
    "etoro": "corretora",
    "ibkr": "corretora",
    "longbridge": "corretora",
    "futu": "corretora",
    "moomoo": "corretora",
    "public": "corretora",
    "snaptrade": "corretora",
    "truthifi": "corretora",
    "1inch": "cripto (DEX)",
}

# Já no catálogo de Conexões (chave do catálogo) para o relatório não duplicar.
JA_NO_CATALOGO = {
    "notion": "notion",
    "linear": "linear",
    "monday": "monday",
    "pipedrive": "pipedrive",
    "canva": "canva",
    "hubspot": "hubspot",
}

SEGUNDOS_NIVEL = {"co", "com", "net", "org", "gov", "ac", "edu"}


def dominio(host):
    """Domínio registrável aproximado: sld+tld, ou três rótulos em co.jp, com.br etc."""
    if not host:
        return ""
    partes = host.lower().split(".")
    if len(partes) >= 3 and partes[-2] in SEGUNDOS_NIVEL:
        return ".".join(partes[-3:])
    return ".".join(partes[-2:])


def origem(url):
    p = urllib.parse.urlsplit(url)
    return f"{p.scheme}://{p.netloc}"


def pedir(url, cabecalhos=None, metodo="GET", corpo=None):
    """Uma requisição. Devolve (status, cabeçalhos em minúsculas, corpo) ou (None, {}, erro)."""
    h = {"User-Agent": UA, "Accept": "application/json, text/event-stream"}
    if cabecalhos:
        h.update(cabecalhos)
    rq = urllib.request.Request(url, data=corpo, method=metodo, headers=h)
    try:
        with urllib.request.urlopen(rq, timeout=TIMEOUT) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read(300_000)
    except urllib.error.HTTPError as e:
        try:
            corpo_erro = e.read(300_000) or b""
        except Exception:
            corpo_erro = b""
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, corpo_erro
    except Exception as e:  # DNS, TLS, recusa, tempo esgotado
        return None, {}, f"{type(e).__name__}: {e}".encode()[:200]


def json_de(corpo):
    try:
        return json.loads(corpo)
    except Exception:
        return None


def metadados_recurso(url_mcp, www):
    candidatos = []
    m = re.search(r'resource_metadata="([^"]+)"', www or "")
    if m:
        candidatos.append(m.group(1))
    sufixo = urllib.parse.urlsplit(url_mcp).path.rstrip("/")
    candidatos.append(f"{origem(url_mcp)}/.well-known/oauth-protected-resource{sufixo}")
    candidatos.append(f"{origem(url_mcp)}/.well-known/oauth-protected-resource")
    for c in dict.fromkeys(candidatos):
        st, _, corpo = pedir(c)
        js = json_de(corpo) if st == 200 else None
        if isinstance(js, dict) and ("authorization_servers" in js or "resource" in js):
            return c, js
    return None, None


def metadados_as(emissor):
    p = urllib.parse.urlsplit(emissor)
    base = f"{p.scheme}://{p.netloc}"
    caminho = p.path.rstrip("/")
    candidatos = [
        f"{base}/.well-known/oauth-authorization-server{caminho}",
        f"{emissor.rstrip('/')}/.well-known/openid-configuration",
        f"{base}/.well-known/oauth-authorization-server",
        f"{base}/.well-known/openid-configuration",
    ]
    for c in dict.fromkeys(candidatos):
        st, _, corpo = pedir(c)
        js = json_de(corpo) if st == 200 else None
        if isinstance(js, dict) and "authorization_endpoint" in js:
            return c, js
    return None, None


def sondar(item):
    slug = item["slug"]
    url = item["url"]
    host = urllib.parse.urlsplit(url).hostname or ""
    r = {
        "slug": slug,
        "nome": item["nome"],
        "categoria": item["categoria"],
        "criador": item["criador"],
        "site": item["site"],
        "url": url,
        "host": host,
        "ja_no_catalogo": JA_NO_CATALOGO.get(slug),
        "dominio_bate_site": dominio(host) == dominio(urllib.parse.urlsplit(item["site"] or "").hostname or ""),
        "tipos_de_login_publicados": item["tipos_de_login"],
    }
    st, hd, corpo = pedir(url, {"Content-Type": "application/json"}, "POST", INIT)
    www = hd.get("www-authenticate", "")
    r["mcp_status"] = st
    if st is None:
        r["classe"] = "morto"
        r["erro"] = corpo.decode("utf-8", "replace")[:160]
        return r
    if st in (404, 410):
        r["classe"] = "morto"
        return r
    if st >= 500:
        r["classe"] = "instavel"
        return r
    if st == 200:
        r["classe"] = "aberto"
        info = json_de(corpo)
        if isinstance(info, dict) and "result" in info:
            r["server_info"] = (info["result"] or {}).get("serverInfo")
        return r
    if st in (401, 403):
        r["classe"] = "pede_login"
        r["www_authenticate_tem_metadados"] = "resource_metadata" in www
    else:
        r["classe"] = "outro"
        return r

    recurso_url, recurso = metadados_recurso(url, www)
    r["metadados_recurso"] = recurso_url
    if recurso is None:
        r["classe"] = "pede_login_sem_metadados"
        return r
    r["escopos_recurso"] = recurso.get("scopes_supported") or []
    emissores = recurso.get("authorization_servers") or [origem(url)]
    emissor = emissores[0]
    r["emissor"] = emissor
    as_url, meta = metadados_as(emissor)
    r["metadados_as"] = as_url
    if meta is None:
        r["classe"] = "pede_login_sem_metadados_as"
        return r
    campos = [
        "authorization_endpoint",
        "token_endpoint",
        "registration_endpoint",
        "revocation_endpoint",
        "code_challenge_methods_supported",
        "token_endpoint_auth_methods_supported",
    ]
    for c in campos:
        r[c] = meta.get(c)
    r["escopos_as"] = meta.get("scopes_supported") or []
    r["dcr"] = bool(meta.get("registration_endpoint"))
    r["pkce_s256"] = "S256" in (meta.get("code_challenge_methods_supported") or [])
    r["https_ok"] = all(
        str(meta.get(c, "https://")).startswith("https://")
        for c in ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"]
        if meta.get(c)
    )
    r["classe"] = "oauth_pronto" if (r["dcr"] and r["pkce_s256"] and r["https_ok"]) else "oauth_incompleto"
    return r


def candidatos(referencia, filtro):
    idx = json.load(open(os.path.join(referencia, "catalog.json"), encoding="utf-8"))
    saida = []
    for entrada in idx["plugins"]:
        slug = entrada["slug"]
        if filtro and slug not in filtro:
            continue
        caminho = os.path.join(referencia, slug, entrada["version"] + ".json")
        p = json.load(open(caminho, encoding="utf-8"))
        if slug in EXCLUIR:
            saida.append({"slug": slug, "excluido": EXCLUIR[slug]})
            continue
        for app in p.get("apps", []):
            s = app.get("server") or {}
            if s.get("transport") != "http" or not s.get("url"):
                continue
            tipos = sorted({x.get("kind", "?") for x in (s.get("auth") or [])})
            saida.append(
                {
                    "slug": slug,
                    "nome": p.get("name"),
                    "categoria": p.get("category"),
                    "criador": p.get("creatorName"),
                    "site": p.get("websiteUrl"),
                    "url": s["url"],
                    "tipos_de_login": tipos,
                }
            )
            break
    return saida


def tabela(linhas):
    cab = "| App | Categoria | Criador | Host | Classe | DCR | PKCE S256 | Domínio = site | Escopos publicados | Já no catálogo |"
    sep = "|---|---|---|---|---|---|---|---|---|---|"
    out = [cab, sep]
    for r in linhas:
        if "excluido" in r:
            out.append(f"| {r['slug']} | — | — | — | excluído: {r['excluido']} | | | | | |")
            continue
        escopos = ", ".join((r.get("escopos_as") or r.get("escopos_recurso") or [])[:6])
        out.append(
            "| {nome} | {cat} | {crit} | {host} | {classe} | {dcr} | {pk} | {dom} | {esc} | {ja} |".format(
                nome=r["nome"],
                cat=r["categoria"],
                crit=r["criador"],
                host=r["host"],
                classe=r["classe"],
                dcr="sim" if r.get("dcr") else "não" if r.get("dcr") is False else "—",
                pk="sim" if r.get("pkce_s256") else "—",
                dom="sim" if r.get("dominio_bate_site") else "não",
                esc=escopos or "—",
                ja=r.get("ja_no_catalogo") or "",
            )
        )
    return "\n".join(out) + "\n"


def main():
    if len(sys.argv) < 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    referencia, saida = sys.argv[1], sys.argv[2]
    filtro = set(sys.argv[3].split(",")) if len(sys.argv) > 3 else None
    os.makedirs(saida, exist_ok=True)
    itens = candidatos(referencia, filtro)
    para_sondar = [i for i in itens if "excluido" not in i]
    with cf.ThreadPoolExecutor(max_workers=12) as ex:
        resultados = list(ex.map(sondar, para_sondar))
    por_slug = {r["slug"]: r for r in resultados}
    linhas = []
    for i in itens:
        linhas.append(i if "excluido" in i else por_slug[i["slug"]])
    with open(os.path.join(saida, "sondagem.json"), "w", encoding="utf-8") as f:
        json.dump(linhas, f, ensure_ascii=False, indent=2)
    with open(os.path.join(saida, "sondagem.md"), "w", encoding="utf-8") as f:
        f.write(tabela(linhas))
    contagem = {}
    for r in resultados:
        contagem[r["classe"]] = contagem.get(r["classe"], 0) + 1
    print(json.dumps({"sondados": len(resultados), "excluidos": len(itens) - len(resultados), "classes": contagem}, ensure_ascii=False))


if __name__ == "__main__":
    main()
