FROM ghcr.io/astral-sh/uv:0.13.10 AS uv

FROM python:3.12-slim AS builder

COPY --from=uv /uv /uvx /usr/local/bin/
ENV UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy
WORKDIR /app

COPY pyproject.toml uv.lock ./
COPY packages/scanner-core/ packages/scanner-core/
COPY apps/api/ apps/api/
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.12-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/app/.venv/bin:${PATH}"
WORKDIR /app
COPY --from=builder /app/.venv /app/.venv

RUN groupadd --system appuser && \
    useradd --system --gid appuser --home-dir /app --no-create-home appuser
USER appuser
EXPOSE 8000

CMD ["sh", "-c", "exec uvicorn api.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --no-access-log --limit-concurrency 20 --timeout-graceful-shutdown 30"]
