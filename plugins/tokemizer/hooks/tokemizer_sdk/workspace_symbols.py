"""Bounded, version-checked symbol metadata for an approved workspace."""

from __future__ import annotations

import ast
from collections import OrderedDict
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tree_sitter import Node

Symbol = tuple[str, int, int]
INDEX_SUFFIXES = frozenset({".py", ".ts", ".tsx"})
_PYTHON_DECLARATIONS = (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
_TS_DECLARATIONS = frozenset(
    {
        "abstract_class_declaration",
        "class_declaration",
        "enum_declaration",
        "function_declaration",
        "function_signature",
        "generator_function_declaration",
        "interface_declaration",
        "type_alias_declaration",
    }
)


def python_symbols(text: str) -> list[Symbol]:
    try:
        tree = ast.parse(text.removeprefix("\ufeff"))
    except (SyntaxError, ValueError, RecursionError):
        return []
    declarations: list[
        tuple[str, ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef]
    ] = []
    for node in tree.body:
        if isinstance(node, _PYTHON_DECLARATIONS):
            declarations.append((node.name, node))
        if isinstance(node, ast.ClassDef):
            declarations.extend(
                (f"{node.name}.{member.name}", member)
                for member in node.body
                if isinstance(member, (ast.FunctionDef, ast.AsyncFunctionDef))
            )
    return [
        (
            name,
            min(
                [node.lineno, *(decorator.lineno for decorator in node.decorator_list)]
            ),
            node.end_lineno or node.lineno,
        )
        for name, node in declarations
    ]


def _typescript_name(node: Node) -> str | None:
    name = node.child_by_field_name("name")
    if name is not None and name.type in {
        "identifier",
        "type_identifier",
        "property_identifier",
        "private_property_identifier",
    }:
        value = name.text
        if value:
            return value.decode("utf-8")
    return None


def _symbol_range(name: str, node: Node) -> Symbol:
    first = node.start_point.row + 1
    end = node.end_point
    return name, first, max(first, end.row + int(end.column > 0))


def _typescript_symbols(root: Node) -> list[Symbol]:
    symbols: list[Symbol] = []
    for statement in root.named_children:
        node = statement
        if node.type == "export_statement":
            node = node.child_by_field_name("declaration")
        if node is None or node.has_error:
            continue
        if node.type in {"lexical_declaration", "variable_declaration"}:
            for binding in node.named_children:
                value = binding.child_by_field_name("value")
                name = _typescript_name(binding)
                if (
                    name
                    and value is not None
                    and value.type
                    in {
                        "arrow_function",
                        "function_expression",
                        "generator_function",
                    }
                ):
                    symbols.append(_symbol_range(name, statement))
            continue
        if node.type not in _TS_DECLARATIONS or not (name := _typescript_name(node)):
            continue
        symbols.append(_symbol_range(name, statement))
        body = node.child_by_field_name("body")
        if body is not None and body.type in {"class_body", "interface_body"}:
            for member in body.named_children:
                if member.type in {
                    "abstract_method_signature",
                    "method_definition",
                    "method_signature",
                } and (method := _typescript_name(member)):
                    symbols.append(_symbol_range(f"{name}.{method}", member))
    return symbols


class WorkspaceSymbolIndex:
    def __init__(self, max_files: int) -> None:
        from tree_sitter import Language, Parser
        from tree_sitter_typescript import language_tsx, language_typescript

        self._parser = Parser
        self._languages = {
            ".ts": Language(language_typescript()),
            ".tsx": Language(language_tsx()),
        }
        self._max_files = max_files
        self._lock = Lock()
        self._files: OrderedDict[str, tuple[bytes, tuple[Symbol, ...]]] = OrderedDict()

    def symbols(self, path: str, text: str) -> tuple[Symbol, ...]:
        suffix = Path(path).suffix.casefold()
        if suffix not in INDEX_SUFFIXES:
            return ()
        version = sha256(text.encode("utf-8")).digest()
        with self._lock:
            cached = self._files.get(path)
            if cached is not None and cached[0] == version:
                self._files.move_to_end(path)
                return cached[1]
        if suffix == ".py":
            symbols = tuple(python_symbols(text))
        else:
            source = (
                text.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
            )
            parser = self._parser(self._languages[suffix])
            symbols = tuple(
                _typescript_symbols(parser.parse(source.encode("utf-8")).root_node)
            )
        with self._lock:
            self._files.pop(path, None)
            # Oversized metadata is usable for this map but does not occupy the warm index.
            if (
                len(symbols) <= 256
                and sum(len(symbol[0]) for symbol in symbols) <= 8_000
            ):
                self._files[path] = version, symbols
                if len(self._files) > self._max_files:
                    self._files.popitem(last=False)
        return symbols

    def prune(self, visible_paths: set[str]) -> None:
        with self._lock:
            for path in set(self._files).difference(visible_paths):
                del self._files[path]
