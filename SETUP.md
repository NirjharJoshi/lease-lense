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
| Docker Compose (containerized API and frontend) | Docker Engine/Desktop with Docker Compose v2.24+ (`docker compose`)                                                                                       |

Git is needed for cloning. Check the relevant tools with `uv --version`, `node --version`, `npm --version`, and `python --version` for native development, or `docker compose version` for containers. The backend uses `backend/uv.lock`; the frontend uses `frontend/package-lock.json`.

## 3A. Native development

1. Install the backend workspace and frontend dependencies, and create `backend/.env` and `frontend/.env` from their respective examples if missing:

   ```sh
   make setup
   ```

2. Start both development servers:

   ```sh
   make dev
   ```

   This runs FastAPI with reload at `http://127.0.0.1:8000` and Vite at `http://127.0.0.1:5173`. Open the **frontend at `http://localhost:5173`** (not `127.0.0.1:5173`): the default API CORS allowlist uses the `localhost` frontend origin. You can check the API at `http://localhost:8000/api/health`. Use Ctrl+C to stop the servers. If you prefer separate terminals, run `make dev-be` and `make dev-fe` instead.

3. Try a scan with a synthetic fixture such as `backend/tests/fixtures/leases/lease_01_classic_traps.pdf`. The local defaults use `LLM_MODE=mock`, an in-memory rate limiter, and Cloudflare's public Turnstile **test** keys. An internet connection may still be needed for the Turnstile challenge/site verification.

**Local environment files:** `make setup` creates `backend/.env` and `frontend/.env` if missing. `make dev` / `make dev-be` loads the backend file; Vite reads the frontend file. If either file is absent, both services retain safe local mock defaults. For paid live calls, set `LLM_MODE=openrouter`, `OPENROUTER_API_KEY_LEASE_LENSE`, and the model IDs in the ignored `backend/.env`, then restart the backend. Never put backend credentials in `frontend/.env` or either example file.

Set the frontend's API endpoint with `VITE_API_BASE_URL` in `frontend/.env`; Vite requires it for production builds. `VITE_API_BASE_URL` and `VITE_TURNSTILE_SITE_KEY` are public browser settings, not secrets. Restart Vite after changing them.

## 3B. Docker Compose

1. Optional: copy the service examples to customize the API and frontend containers:

   ```sh
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   ```

   Compose loads these files when present and works without them using safe local defaults. Its optional service `env_file` entries require Docker Compose v2.24 or newer. You do **not** need to run `make setup` or install Python, uv, or Node on the host.

2. Build and start the API and Vite frontend:

   ```sh
   docker compose up --build
   ```

3. Open `http://localhost:5173` and check `http://localhost:8000/api/health`. The API container runs the backend's production-style image in development/mock mode. Frontend edits reload through Vite; backend source is **not** mounted, so rebuild the API image to pick up backend code changes. Stop the stack with Ctrl+C, then `docker compose down`.

### Optional local Redis-compatible rate limiting

The Redis profile starts Redis and its REST proxy, but merely enabling the profile does **not** switch the API from the default in-memory limiter. Set `RATE_LIMIT_BACKEND=upstash` in `backend/.env`, then run:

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

- `backend/.env.example` contains safe API defaults (`APP_ENV=development`, `LLM_MODE=mock`, `RATE_LIMIT_BACKEND=memory`, local origins, model IDs, and the Turnstile test secret). `frontend/.env.example` contains only public build settings (`VITE_API_BASE_URL` and the Turnstile site key). Local `.env` files are git-ignored; never commit real API keys or real leases.
- To opt into **paid live analysis**, set `LLM_MODE=openrouter` and `OPENROUTER_API_KEY_LEASE_LENSE` in `backend/.env`. Native development and Compose load that service file. Review provider privacy/ZDR and billing settings before uploading documents; local mock mode is the recommended starting point.
- `VITE_API_BASE_URL` is read from `frontend/.env` and is mandatory for production builds. It and `VITE_TURNSTILE_SITE_KEY` are intentionally public browser values. Never put backend API keys in `frontend/.env` or any `VITE_` variable.
- For hosted deployment, set `OPENROUTER_API_KEY_LEASE_LENSE` and other backend secrets in the hosting platform's secret/environment-variable settings, **not** in a committed `.env` file. `render.yaml` marks these values `sync: false` for entry on Render; the backend receives them as process environment variables. Set the public frontend values in Cloudflare Pages build settings.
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
