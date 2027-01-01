import { defineConfig, devices } from '@playwright/test'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDirectory = dirname(fileURLToPath(import.meta.url))

function getPort(name: string, fallback: number): number {
  const configuredPort = process.env[name]
  if (configuredPort === undefined) return fallback

  const port = Number(configuredPort)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be an integer between 1 and 65535.`)
  }
  return port
}

const apiPort = getPort('E2E_API_PORT', 8000)
const previewPort = getPort('E2E_PREVIEW_PORT', 4173)
if (apiPort === previewPort) throw new Error('E2E_API_PORT and E2E_PREVIEW_PORT must differ.')

const apiBaseUrl = `http://127.0.0.1:${apiPort}`
const previewUrl = `http://127.0.0.1:${previewPort}`
const turnstileSiteKey = '1x00000000000000000000AA'
const turnstileSecretKey = '1x0000000000000000000000000000000AA'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'list',
  use: {
    baseURL: previewUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium' },
    },
  ],
  webServer: [
    {
      command: `uv run --directory ../backend uvicorn api.main:app --host 127.0.0.1 --port ${apiPort} --workers 1 --no-access-log`,
      cwd: frontendDirectory,
      url: `${apiBaseUrl}/api/health`,
      timeout: 120_000,
      env: {
        APP_ENV: 'development',
        LLM_MODE: 'mock',
        RATE_LIMIT_BACKEND: 'memory',
        TURNSTILE_SECRET_KEY: turnstileSecretKey,
        ALLOWED_ORIGINS: previewUrl,
        IP_HASH_SALT: 'local-dev-salt-change-in-prod',
      },
    },
    {
      command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${previewPort} --strictPort`,
      cwd: frontendDirectory,
      url: previewUrl,
      timeout: 120_000,
      env: {
        VITE_API_BASE_URL: apiBaseUrl,
        VITE_TURNSTILE_SITE_KEY: turnstileSiteKey,
      },
    },
  ],
})
