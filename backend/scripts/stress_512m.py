"""Exercise three concurrent synthetic scans under the production 512 MB Docker limit."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from time import monotonic
from uuid import uuid4

import httpx

BACKEND = Path(__file__).resolve().parents[1]
FIXTURES = BACKEND / "tests" / "fixtures" / "leases"
PDF = FIXTURES / "stress_15page_mixed.pdf"
OVERRIDE = FIXTURES / "lease_04_scanned_skewed" / "page_01.jpg"
MEMORY_LIMIT_BYTES = 380_000_000
SAMPLE_INTERVAL_SECONDS = 0.25
TEST_TURNSTILE_SECRET = "1x0000000000000000000000000000000AA"
TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX"
_MEMORY_UNITS = {
    "B": 1,
    "KB": 1_000,
    "MB": 1_000_000,
    "GB": 1_000_000_000,
    "KIB": 1024,
    "MIB": 1024**2,
    "GIB": 1024**3,
}


@dataclass(frozen=True)
class ScanResult:
    events: tuple[str, ...]
    total_pages: int
    vision_pages: int
    redacted_pages: int


def _docker(*args: str, timeout: float = 30) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        ["docker", *args], capture_output=True, text=True, check=False, timeout=timeout
    )
    if result.returncode:
        raise RuntimeError(f"docker {args[0]} failed ({result.returncode}): {result.stderr[-600:]}")
    return result


def _memory_usage_bytes(value: str) -> int:
    """Read the used half of Docker's 'MEM USAGE / LIMIT' field."""
    used = value.split("/", maxsplit=1)[0].strip()
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([KMGT]?i?B)", used, re.IGNORECASE)
    if match is None or match.group(2).upper() not in _MEMORY_UNITS:
        raise ValueError("Cannot parse Docker memory usage")
    return int(float(match.group(1)) * _MEMORY_UNITS[match.group(2).upper()])


def _parse_sse_frames(lines: Iterable[str]) -> list[tuple[str, str]]:
    """Decode event/data fields across SSE frame boundaries, ignoring keepalives."""
    frames: list[tuple[str, str]] = []
    event = ""
    data: list[str] = []
    for line in [*lines, ""]:
        if not line:
            if event:
                frames.append((event, "\n".join(data)))
            event = ""
            data = []
        elif line.startswith("event:"):
            event = line.partition(":")[2].lstrip()
        elif line.startswith("data:"):
            data.append(line.partition(":")[2].lstrip())
    return frames


def _scan_result(frames: list[tuple[str, str]]) -> ScanResult:
    names = tuple(name for name, _ in frames)
    if "error" in names:
        errors = [
            json.loads(data).get("error_code", "unknown")
            for name, data in frames
            if name == "error"
        ]
        raise RuntimeError(f"Scan returned SSE error: {errors[0]}")
    if names.count("done") != 1 or names[-1] != "done":
        raise RuntimeError("Scan did not terminate with exactly one SSE done event")
    report = json.loads(frames[-1][1])
    summary = report["page_summary"]
    return ScanResult(
        events=names,
        total_pages=summary["total_uploaded"],
        vision_pages=summary["vision_image_pages"],
        redacted_pages=summary["client_redacted_pages"],
    )


def _validate_outcomes(results: list[ScanResult], peak_bytes: int, inspect: str) -> None:
    if len(results) != 3 or any(
        result.total_pages != 15 or result.vision_pages < 8 or result.redacted_pages < 1
        for result in results
    ):
        raise RuntimeError("All three scans must finish all 15 mixed/overridden pages")
    if not any("queued" in result.events for result in results):
        raise RuntimeError("No scan observed an SSE queued event")
    parts = inspect.strip().lower().split()
    if parts != ["false", "0", "true"]:
        raise RuntimeError("Container was OOM-killed, restarted, or stopped")
    if peak_bytes >= MEMORY_LIMIT_BYTES:
        raise RuntimeError(f"Peak container memory {peak_bytes} bytes exceeded the 380 MB gate")


async def _await_health(
    client: httpx.AsyncClient,
    *,
    active: int | None = None,
    tasks: tuple[asyncio.Task[ScanResult], ...] = (),
) -> None:
    deadline = monotonic() + 60
    while monotonic() < deadline:
        for task in tasks:
            if task.done():
                await task  # Surface admission/stream errors instead of waiting for a timeout.
                raise RuntimeError("A scan finished before both active slots were occupied")
        try:
            response = await client.get("/api/health", timeout=3)
            if response.status_code == 200:
                health = response.json()
                if health.get("status") == "ok" and (
                    active is None or health["concurrency"]["active_scans"] == active
                ):
                    return
        except (httpx.HTTPError, ValueError):
            pass
        await asyncio.sleep(0.2)
    raise RuntimeError("API did not reach the expected health/concurrency state")


async def _sample_memory(container: str, samples: list[int]) -> None:
    while True:
        started = monotonic()
        stats = await asyncio.to_thread(
            _docker,
            "stats",
            "--no-stream",
            "--format",
            "{{.MemUsage}}",
            container,
            timeout=10,
        )
        samples.append(_memory_usage_bytes(stats.stdout.strip()))
        await asyncio.sleep(max(0, SAMPLE_INTERVAL_SECONDS - (monotonic() - started)))


async def _scan(client: httpx.AsyncClient, pdf: bytes, override: bytes) -> ScanResult:
    async with client.stream(
        "POST",
        "/api/scan",
        data={"upload_mode": "pdf", "turnstile_token": TEST_TOKEN},
        files={
            "file": ("synthetic-stress.pdf", pdf, "application/pdf"),
            "override_page_1": ("synthetic-override.jpg", override, "image/jpeg"),
        },
    ) as response:
        if response.status_code != 200:
            raise RuntimeError(f"Scan admission returned HTTP {response.status_code}")
        lines = [line async for line in response.aiter_lines()]
    return _scan_result(_parse_sse_frames(lines))


async def _exercise(url: str, container: str) -> tuple[list[ScanResult], int]:
    pdf, override = PDF.read_bytes(), OVERRIDE.read_bytes()
    samples: list[int] = []
    scans: list[asyncio.Task[ScanResult]] = []
    sampler: asyncio.Task[None] | None = None
    async with httpx.AsyncClient(
        base_url=url, timeout=httpx.Timeout(60, connect=5), trust_env=False
    ) as client:
        await _await_health(client)
        sampler = asyncio.create_task(_sample_memory(container, samples))
        try:
            scans = [asyncio.create_task(_scan(client, pdf, override)) for _ in range(2)]
            await _await_health(client, active=2, tasks=tuple(scans))
            scans.append(asyncio.create_task(_scan(client, pdf, override)))
            results = list(await asyncio.gather(*scans))
        finally:
            for scan in scans:
                if not scan.done():
                    scan.cancel()
            await asyncio.gather(*scans, return_exceptions=True)
            sampler.cancel()
            await asyncio.gather(sampler, return_exceptions=True)
    if sampler is not None and not sampler.cancelled():
        await sampler  # A failed stats command must fail the gate rather than hide the gap.
    if not samples:
        raise RuntimeError("Docker stats did not produce a memory sample")
    return results, max(samples)


def main() -> None:
    if shutil.which("docker") is None:
        raise RuntimeError("Docker is required for make stress-512m")
    nonce = uuid4().hex[:12]
    image = f"lease-lense-stress:{nonce}"
    container = f"lease-lense-stress-{nonce}"
    built = False
    try:
        _docker(
            "build",
            "-t",
            image,
            "-f",
            str(BACKEND / "apps/api/Dockerfile"),
            str(BACKEND),
            timeout=600,
        )
        built = True
        _docker(
            "run",
            "-d",
            "--name",
            container,
            "--memory=512m",
            "--memory-swap=512m",
            "-p",
            "127.0.0.1::8000",
            "-e",
            "APP_ENV=development",
            "-e",
            "LLM_MODE=mock",
            "-e",
            "MOCK_LLM_DELAY_SECONDS=5",
            "-e",
            "RATE_LIMIT_BACKEND=memory",
            "-e",
            "MAX_CONCURRENT_SCANS=2",
            "-e",
            "RATE_LIMIT_DAILY_MAX=10",
            "-e",
            f"TURNSTILE_SECRET_KEY={TEST_TURNSTILE_SECRET}",
            image,
        )
        port = _docker("port", container, "8000/tcp").stdout.strip().rsplit(":", 1)[-1]
        if not port.isdecimal():
            raise RuntimeError("Docker did not publish the API port")
        results, peak_bytes = asyncio.run(_exercise(f"http://127.0.0.1:{port}", container))
        inspect = _docker(
            "inspect",
            "--format",
            "{{.State.OOMKilled}} {{.RestartCount}} {{.State.Running}}",
            container,
        ).stdout
        _validate_outcomes(results, peak_bytes, inspect)
        print(
            "PASS: 3 completed scans, queued event, 0 OOM/restarts, "
            f"peak {peak_bytes:,} bytes (<380 MB)"
        )
    finally:
        try:
            _docker("rm", "-f", container)
        except RuntimeError as exc:
            if built:
                raise RuntimeError("Could not clean up the stress container") from exc
        if built:
            _docker("image", "rm", image)


if __name__ == "__main__":
    main()
