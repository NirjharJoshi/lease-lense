# Local setup

This guide gets a fresh clone running locally in **mock mode**: you can try the upload, blackout, and scan flow without an OpenRouter account, an Upstash account, or paid LLM calls. Run commands from the repository root unless a command says otherwise. Choose **native development** or **Docker Compose** below; you do not need both.

## 1. Clone the repository

```sh
git clone https://github.com/NirjharJoshi/lease-lense.git
cd lease-lense
```

## 2. Choose your prerequisites

| Workflow                                        | Install locally                                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native (fast reload for frontend and backend)   | Python 3.12+ (`python` must be available for `make test`), [uv](https://docs.astral.sh/uv/getting-started/installation/), Node.js 22 with npm, and `make` |
| Docker Compose (containerized API and frontend) | Docker Engine/Desktop with the Compose v2 plugin (`docker compose`)                                                                                       |

Git is needed for cloning. Check the relevant tools with `uv --version`, `node --version`, `npm --version`, and `python --version` for native development, or `docker compose version` for containers. The backend uses `backend/uv.lock`; the frontend uses `frontend/package-lock.json`.

## 3A. Native development

1. Install the backend workspace and frontend dependencies, and create a root `.env` from `.env.example` if one does not exist:

   ```sh
   make setup
   ```

2. Start both development servers:

   ```sh
   make dev
   ```

   This runs FastAPI with reload at `http://127.0.0.1:8000` and Vite at `http://127.0.0.1:5173`. Open the **frontend at `http://localhost:5173`** (not `127.0.0.1:5173`): the default API CORS allowlist uses the `localhost` frontend origin. You can check the API at `http://localhost:8000/api/health`. Use Ctrl+C to stop the servers. If you prefer separate terminals, run `make dev-be` and `make dev-fe` instead.

3. Try a scan with a synthetic fixture such as `backend/tests/fixtures/leases/lease_01_classic_traps.pdf`. The local defaults use `LLM_MODE=mock`, an in-memory rate limiter, and Cloudflare's public Turnstile **test** keys. An internet connection may still be needed for the Turnstile challenge/site verification.

**Local `.env` behavior:** `make setup` creates root `.env` if missing. `make dev` / `make dev-be` automatically loads it for the backend via uv; if the file is absent, the backend uses its safe built-in mock defaults. For paid live calls, set `LLM_MODE=openrouter` and `OPENROUTER_API_KEY_LEASE_LENSE=your-key` in the ignored root `.env`, then restart `make dev`. Do not put real keys in `.env.example`.

The frontend's default development API URL and Turnstile site key also match the local example. To override frontend Vite settings, supply `VITE_API_BASE_URL` / `VITE_TURNSTILE_SITE_KEY` in the environment used to start Vite or in an ignored `frontend/.env.local`; the root `.env` is not automatically read by Vite.

## 3B. Docker Compose

1. Optionally copy the example configuration to edit Compose's interpolated settings later:

   ```sh
   cp .env.example .env
   ```

   For the default mock/in-memory setup, Compose also works without a `.env` file; the Compose file provides fallback values. You do **not** need to run `make setup` or install Python, uv, or Node on the host.

2. Build and start the API and Vite frontend:

   ```sh
   docker compose up --build
   ```

3. Open `http://localhost:5173` and check `http://localhost:8000/api/health`. The API container runs the backend's production-style image in development/mock mode. Frontend edits reload through Vite; backend source is **not** mounted, so rebuild the API image to pick up backend code changes. Stop the stack with Ctrl+C, then `docker compose down`.

### Optional local Redis-compatible rate limiting

The Redis profile starts Redis and its REST proxy, but merely enabling the profile does **not** switch the API from the default in-memory limiter. Set `RATE_LIMIT_BACKEND=upstash` in root `.env` (or export it in the shell), then run:

```sh
docker compose --profile redis up --build
```

Compose defaults the API's proxy URL to `http://redis-rest:80` and the local token to `local-dev-token`. Redis/proxy ports are not exposed on the host. Without the profile or a reachable external Redis REST endpoint, an unavailable Upstash-compatible limiter falls back to the stricter in-memory emergency limit; return to `RATE_LIMIT_BACKEND=memory` for normal local scans.

### Volume mounts in the current Compose file

| Mount                                                   | What it does                                                                                                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `./frontend:/app` on `frontend`                         | Host **bind mount** for frontend source and Vite hot reload. It replaces `/app` from the image while the container is running.                                                                                                  |
| `frontend_node_modules:/app/node_modules` on `frontend` | **Named Docker volume** that keeps container-installed Linux dependencies separate from host `frontend/node_modules`. It persists when you run `docker compose down` and can retain older dependencies after a lockfile update. |

The API has **no** volume mounts, and the optional Redis services have **no** data volume: Redis data does not survive container recreation. There are no lease/document persistence mounts. **Do not run `docker compose down -v` casually:** it also removes the named frontend dependency volume. Review any volume changes before applying them.

## Configuration and safety

- `.env.example` is configured for local use: `APP_ENV=development`, `LLM_MODE=mock`, `RATE_LIMIT_BACKEND=memory`, `ALLOWED_ORIGINS=http://localhost:5173`, and Turnstile test keys. The root `.env` is git-ignored; never commit real API keys or real leases.
- To opt into **paid live analysis**, set `LLM_MODE=openrouter` and `OPENROUTER_API_KEY_LEASE_LENSE` in root `.env`. Native `make dev` loads it into the backend; Compose interpolates these two settings from root `.env` or the shell. Review provider privacy/ZDR and billing settings before uploading documents; local mock mode is the recommended starting point.
- Compose only passes variables explicitly listed under `environment:` in `docker-compose.yml`. It hardcodes the development origin and Turnstile test keys; editing those entries in root `.env` alone will **not** change the Compose services. Other example settings (such as concurrency and mock latency) likewise are not forwarded unless added to Compose. Native backend runs load root `.env` automatically when it exists.
- For hosted deployment, set `OPENROUTER_API_KEY_LEASE_LENSE` and other backend secrets in the hosting platform's secret/environment-variable settings, **not** in a committed `.env` file. `render.yaml` marks these values `sync: false` for entry on Render; the backend receives them as process environment variables. Never put backend API keys in frontend `VITE_` variables, which become visible in the browser.
- Production startup deliberately rejects mock mode and Turnstile test credentials. Do not use this local configuration for deployment. See `AGENTS.md` and `docs/05-engineering-ops.md` for the privacy and production requirements.

## Verify a fresh native checkout

After `make setup`, run these from the repository root:

```sh
make test            # root unittest, backend pytest, frontend Vitest
make lint            # format, Python lint/type checks, ESLint, TypeScript
make check-licenses  # backend/frontend runtime license checks
```

For the Chromium end-to-end smoke test, use `make e2e`. It installs Playwright Chromium and starts its own mock API and built frontend preview; stop any local dev servers on ports 8000 or 4173 first. For changes to extraction or dependencies, the project also requires `make stress-512m` (Docker with a 512 MB memory limit). If you change report/SSE models, run `make sync-contracts` and update the frontend Zod mirror; this command **writes** generated files under `contracts/`.

If the UI opens but scanning fails, confirm the health endpoint works, use the `localhost:5173` frontend URL to match CORS, and verify the test Turnstile flow can reach Cloudflare. If Docker builds successfully but frontend dependencies appear out of date, check the persistent `frontend_node_modules` volume before changing or deleting it.
