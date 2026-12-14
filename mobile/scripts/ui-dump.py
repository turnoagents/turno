#!/usr/bin/env python3
"""Lê o dump do uiautomator e responde onde tocar ou o que há na tela (#281).

Uso:
  ui-dump.py tap <regex> <xml>          -> imprime "x y" do primeiro nó cujo texto casa
  ui-dump.py has <regex> <xml>          -> imprime 1 ou 0
  ui-dump.py tap-link <exclude-regex> <xml>
                                        -> toca no primeiro nó clicável cujo texto NÃO casa
  ui-dump.py first-link <exclude-regex> <xml>
                                        -> imprime o texto do primeiro nó clicável não excluído
  ui-dump.py clickables <xml>           -> lista os textos clicáveis

A tela do app é React Native; o texto vem em `text` ou `content-desc`, e o toque é o centro do
`bounds`, como o uiautomator reporta.
"""
import re
import sys
import xml.etree.ElementTree as ET


def fields_of(node: ET.Element) -> list[str]:
    return [value for value in (node.get("text"), node.get("content-desc")) if value]


def text_of(node: ET.Element) -> str:
    return " ".join(fields_of(node))


def matches(node: ET.Element, pattern: re.Pattern[str]) -> bool:
    return any(pattern.search(value) for value in fields_of(node))


def nodes(path: str):
    return list(ET.parse(path).getroot().iter("node"))


def center(bounds: str | None):
    match = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds or "")
    if not match:
        return None
    x = (int(match.group(1)) + int(match.group(3))) // 2
    y = (int(match.group(2)) + int(match.group(4))) // 2
    return x, y


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    mode = sys.argv[1]
    if mode == "clickables":
        path = sys.argv[2]
        for node in nodes(path):
            text = (node.get("text") or "").strip()
            if text and node.get("clickable") == "true":
                print(text)
        return 0
    if len(sys.argv) < 4:
        print(__doc__, file=sys.stderr)
        return 2
    pattern = re.compile(sys.argv[2], re.IGNORECASE)
    path = sys.argv[3]
    if mode == "has":
        print(1 if any(matches(node, pattern) for node in nodes(path)) else 0)
        return 0
    if mode == "tap":
        for node in nodes(path):
            if matches(node, pattern):
                point = center(node.get("bounds"))
                if point:
                    print(*point)
                    return 0
        return 3
    if mode in ("tap-link", "first-link"):
        for node in nodes(path):
            text = (node.get("text") or "").strip()
            if not text or node.get("clickable") != "true":
                continue
            if pattern.search(text):
                continue
            if mode == "first-link":
                print(text)
                return 0
            point = center(node.get("bounds"))
            if point:
                print(*point)
                return 0
        return 3
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
