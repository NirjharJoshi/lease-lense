from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def read_project(path: str) -> dict[str, Any]:
    with (BACKEND_ROOT / path).open("rb") as project_file:
        return tomllib.load(project_file)


def dependency_names(dependencies: list[str]) -> set[str]:
    return {
        re.split(r"[<>=!~ ;\[]", dependency, maxsplit=1)[0].lower().replace("_", "-")
        for dependency in dependencies
    }


def test_workspace_and_quality_tools_are_configured() -> None:
    project = read_project("pyproject.toml")

    assert project["project"]["requires-python"] == ">=3.12"
    assert project["tool"]["uv"]["workspace"]["members"] == [
        "packages/scanner-core",
        "apps/api",
    ]
    assert project["tool"]["ruff"]["lint"]["select"]
    assert project["tool"]["pytest"]["ini_options"]["testpaths"] == ["tests"]
    assert project["tool"]["mypy"]["strict"] is True


def test_scanner_core_has_only_transport_agnostic_runtime_dependencies() -> None:
    project = read_project("packages/scanner-core/pyproject.toml")

    assert dependency_names(project["project"]["dependencies"]) == {
        "pydantic",
        "pdfplumber",
        "pillow",
        "pypdfium2",
        "openai",
        "rapidfuzz",
    }
    package_dir = BACKEND_ROOT / "packages/scanner-core/src/scanner_core"
    assert (package_dir / "__init__.py").is_file()
    assert (package_dir / "py.typed").is_file()


def test_api_uses_workspace_core_and_owns_edge_dependencies() -> None:
    project = read_project("apps/api/pyproject.toml")

    assert dependency_names(project["project"]["dependencies"]) == {
        "scanner-core",
        "fastapi",
        "uvicorn",
        "sse-starlette",
        "upstash-redis",
        "httpx",
        "pydantic-settings",
        "python-multipart",
    }
    assert project["tool"]["uv"]["sources"]["scanner-core"]["workspace"] is True
    package_dir = BACKEND_ROOT / "apps/api/src/api"
    assert (package_dir / "__init__.py").is_file()
    assert (package_dir / "py.typed").is_file()
