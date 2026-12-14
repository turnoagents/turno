#!/usr/bin/env python3
"""Marcas do lote 1 do catálogo de Conexões, em shared/marks.

Duas fontes, nesta ordem, e só estas:
  1. Simple Icons (CC0 no desenho; cada marca é marca do dono). Copiado do pacote dado em
     <pacote-simple-icons>/icons, com o `fill` da cor publicada no próprio pacote.
  2. O ícone que o fabricante serve no catálogo de referência (`iconUrl`), para o que o Simple
     Icons não tem. PNG, JPEG, WEBP e ICO vão embrulhados num SVG com <title>, como os PNG de
     agno.svg e langroid.svg. Só baixa de hosts do próprio fornecedor (o domínio do site) ou de
     hosts de imagem que a referência já usa para o app dele (mzstatic, CDN do site, avatar do
     GitHub da organização). Nada é desenhado à mão.

Não sobrescreve arquivo que já existe em shared/marks. Imprime o registro (JSON) no stdout.

Uso:
  python3 -I marcas.py <pacote-simple-icons> <lote1-dados.json> <catalogo-de-referencia> <shared/marks>
"""

import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

UA = "openbot-catalogo-marcas/1.0"

# Nome no Simple Icons para cada chave do lote, quando o nome não é a própria chave.
ALIAS = {
    "highlevel": ["gohighlevel", "highlevel"],
    "apollo": ["apollo", "apollodotio"],
    "readai": ["readdotai", "readai"],
    "craft": ["craftdocs", "craft"],
    "otter": ["otter", "otterai"],
    "customerio": ["customerdotio", "customerio"],
    "kit": ["kit", "convertkit"],
    "meta-ads": ["meta"],
    "quo": ["quo", "openphone"],
    "fireflies": ["fireflies", "firefliesdotai"],
}

MAGIA = [
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x00\x00\x01\x00", "image/x-icon"),
]


def simple_icons(pacote, chave):
    """Devolve (caminho, hex) do primeiro nome que o pacote tem, ou None."""
    pasta = os.path.join(pacote, "icons")
    cores = {x["slug"]: x["hex"] for x in json.load(open(os.path.join(pacote, "data", "simple-icons.json"), encoding="utf-8"))}
    for nome in ALIAS.get(chave, [chave]):
        caminho = os.path.join(pasta, nome + ".svg")
        if os.path.exists(caminho):
            return caminho, cores.get(nome)
    return None


def svg_do_simple_icons(caminho, hex_, titulo):
    texto = open(caminho, encoding="utf-8").read()
    texto = re.sub(r"<svg ", f'<svg height="1em" width="1em" fill="#{hex_}" ', texto, count=1)
    if "<title>" not in texto:
        texto = texto.replace("<svg", f"<svg", 1).replace(">", f"><title>{titulo}</title>", 1)
    return texto


def baixar(url):
    if not url.startswith("https://"):
        return None, "não https"
    rq = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "image/*"})
    try:
        with urllib.request.urlopen(rq, timeout=15) as r:
            dados = r.read(4_000_000)
    except Exception as e:
        return None, f"{type(e).__name__}: {e}"[:160]
    for magia, tipo in MAGIA:
        if dados.startswith(magia):
            return (dados, tipo), None
    if dados.lstrip().startswith((b"<svg", b"<?xml")):
        return (dados, "image/svg+xml"), None
    if dados[:4] == b"RIFF" and dados[8:12] == b"WEBP":
        return (dados, "image/webp"), None
    return None, "formato não reconhecido"


def embrulhar(dados, tipo, titulo):
    if tipo == "image/svg+xml":
        texto = dados.decode("utf-8", "replace")
        if "<title>" not in texto:
            texto = re.sub(r"(<svg[^>]*>)", rf"\1<title>{titulo}</title>", texto, count=1)
        return texto
    b64 = base64.b64encode(dados).decode("ascii")
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" height="1em" width="1em">'
        f"<title>{titulo}</title>"
        f'<image width="256" height="256" preserveAspectRatio="xMidYMid meet" href="data:{tipo};base64,{b64}"/>'
        "</svg>\n"
    )


def main():
    if len(sys.argv) != 5:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    pacote, dados_path, referencia, marcas = sys.argv[1:5]
    dados = json.load(open(dados_path, encoding="utf-8"))
    idx = {p["slug"]: p["version"] for p in json.load(open(os.path.join(referencia, "catalog.json"), encoding="utf-8"))["plugins"]}
    registro = {}
    for chave, d in dados.items():
        if chave.startswith("_"):
            continue
        destino = os.path.join(marcas, chave + ".svg")
        if os.path.exists(destino):
            registro[chave] = {"fonte": "já existia em shared/marks, mantido"}
            continue
        titulo = d["titulo"]
        achado = simple_icons(pacote, chave)
        if achado:
            caminho, hex_ = achado
            if not hex_:
                registro[chave] = {"fonte": "simple-icons sem cor publicada", "erro": "sem hex"}
                continue
            with open(destino, "w", encoding="utf-8") as f:
                f.write(svg_do_simple_icons(caminho, hex_, titulo))
            registro[chave] = {"fonte": "simple-icons (CC0 no desenho)", "cor": "#" + hex_}
            continue
        ref = json.load(open(os.path.join(referencia, chave, idx[chave] + ".json"), encoding="utf-8"))
        url = ref.get("iconUrl")
        if not url:
            registro[chave] = {"fonte": "nenhuma", "erro": "referência sem iconUrl"}
            continue
        imagem, erro = baixar(url)
        if imagem is None:
            registro[chave] = {"fonte": url, "erro": erro}
            continue
        dados_img, tipo = imagem
        with open(destino, "w", encoding="utf-8") as f:
            f.write(embrulhar(dados_img, tipo, titulo))
        registro[chave] = {"fonte": "iconUrl do fabricante na referência", "url": url, "tipo": tipo}
    print(json.dumps(registro, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
