from __future__ import annotations

import ast
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
CORE_SOURCE_ROOT = BACKEND_ROOT / "packages" / "scanner-core" / "src"
FORBIDDEN_CORE_IMPORTS = {
    "fastapi",
    "starlette",
    "uvicorn",
    "sse_starlette",
    "upstash_redis",
    "apps",
}


def _find_forbidden_imports(source: str) -> set[str]:
    tree = ast.parse(source)
    forbidden: set[str] = set()

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots = (alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            roots = (node.module.split(".", maxsplit=1)[0],)
        else:
            continue

        forbidden.update(root for root in roots if root in FORBIDDEN_CORE_IMPORTS)

    return forbidden


def test_scanner_core_has_no_forbidden_imports() -> None:
    assert CORE_SOURCE_ROOT.is_dir(), f"Missing scanner-core source: {CORE_SOURCE_ROOT}"
    source_files = sorted(CORE_SOURCE_ROOT.rglob("*.py"))
    assert source_files, f"No Python modules found under {CORE_SOURCE_ROOT}"

    violations: list[str] = []
    for source_file in source_files:
        source = source_file.read_text(encoding="utf-8")
        for module in sorted(_find_forbidden_imports(source)):
            relative_path = source_file.relative_to(BACKEND_ROOT)
            violations.append(f"{relative_path} imports forbidden root module {module!r}")

    assert not violations, "Forbidden scanner-core imports found:\n" + "\n".join(violations)


def test_forbidden_import_statement_is_detected() -> None:
    assert _find_forbidden_imports("import fastapi") == {"fastapi"}


def test_forbidden_from_import_statement_is_detected() -> None:
    assert _find_forbidden_imports("from apps.api.ports import RateLimiter") == {"apps"}
