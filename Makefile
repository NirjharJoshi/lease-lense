.PHONY: setup dev dev-be dev-fe sync-contracts test lint format format-check check-licenses stress-512m e2e live-eval

setup:
	test -f backend/.env || cp backend/.env.example backend/.env
	test -f frontend/.env || cp frontend/.env.example frontend/.env
	uv sync --directory backend --all-packages
	npm --prefix frontend ci

dev:
	$(MAKE) --jobs=2 dev-be dev-fe

dev-be:
	uv run --directory backend $(if $(wildcard backend/.env),--env-file .env) uvicorn api.main:app --reload --host 127.0.0.1 --port 8000

dev-fe:
	npm --prefix frontend run dev -- --host

sync-contracts:
	uv run --directory backend python scripts/export_contracts.py

test:
	uv run --directory backend python -m unittest discover -s ../tests -v
	uv run --directory backend pytest
	npm --prefix frontend test -- --run

format:
	uv run --directory backend ruff format .
	frontend/node_modules/.bin/prettier --write .

format-check:
	uv run --directory backend ruff format --check .
	frontend/node_modules/.bin/prettier --check .

lint: format-check
	uv run --directory backend ruff check .
	uv run --directory backend mypy --strict packages/scanner-core/src apps/api/src
	npm --prefix frontend run lint
	npm --prefix frontend run typecheck

check-licenses:
	uv run --project backend python backend/scripts/check_licenses.py
	npm --prefix frontend run check:licenses

stress-512m:
	uv run --directory backend python scripts/stress_512m.py

e2e:
	npm --prefix frontend exec playwright -- install chromium
	npm --prefix frontend run test:e2e

live-eval:
	uv run --directory backend pytest -m live_eval
