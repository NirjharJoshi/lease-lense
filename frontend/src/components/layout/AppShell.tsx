import { useLayoutEffect, useState } from 'react'
import { FileText, Heart, Moon, Sun } from 'lucide-react'
import { Link, NavLink, Outlet, useMatch } from 'react-router-dom'
import { useBackendWarmup } from '../../hooks/useBackendWarmup'
import { WarmupStatusBanner } from '../WarmupStatusBanner'

type Theme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'lease-lense-theme'

function getInitialTheme(): Theme {
  try {
    const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY)
    return storedTheme === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function AppShell() {
  const warmup = useBackendWarmup()
  const isScanPage = useMatch('/scan') !== null
  const [theme, setTheme] = useState<Theme>(getInitialTheme)

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Keep the theme usable when browser storage is unavailable.
    }
  }, [theme])

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="site-header-inner">
          <Link aria-label="Lease Lense overview" className="brand-link" to="/">
            <span aria-hidden="true" className="brand-mark">
              <FileText className="size-5" />
            </span>
            <span>Lease Lense</span>
          </Link>
          <nav aria-label="Primary navigation" className="primary-nav">
            <NavLink
              className={({ isActive }) => `nav-link${isActive ? ' is-active' : ''}`}
              end
              to="/"
            >
              Overview
            </NavLink>
            <NavLink
              className={({ isActive }) =>
                `nav-link nav-link-primary${isActive ? ' is-active' : ''}`
              }
              to="/scan"
            >
              Scan a lease
            </NavLink>
            <NavLink
              className={({ isActive }) => `nav-link${isActive ? ' is-active' : ''}`}
              to="/privacy"
            >
              Privacy
            </NavLink>
          </nav>
          <button
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            aria-pressed={theme === 'dark'}
            className="theme-toggle"
            onClick={() =>
              setTheme((currentTheme) => (currentTheme === 'light' ? 'dark' : 'light'))
            }
            type="button"
          >
            {theme === 'light' ? (
              <Moon aria-hidden="true" className="size-4" />
            ) : (
              <Sun aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      </header>

      <main className="shell-main">
        {isScanPage && <WarmupStatusBanner onRetry={warmup.retryWarmup} status={warmup.status} />}
        <Outlet context={warmup} />
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="site-footer-top">
            <Link className="site-footer-brand" to="/">
              <span aria-hidden="true" className="site-footer-brand-mark">
                <FileText className="size-4" />
              </span>
              <span>Lease Lense</span>
            </Link>
            <nav aria-label="Footer navigation" className="site-footer-links">
              <Link className="site-footer-privacy-link" to="/privacy">
                Privacy &amp; AI handling
              </Link>
              <div className="site-footer-socials">
                <a
                  href="https://github.com/NirjharJoshi/lease-lense"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <svg
                    aria-hidden="true"
                    className="size-4"
                    fill="currentColor"
                    viewBox="0 0 16 16"
                  >
                    <path
                      clipRule="evenodd"
                      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.56.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
                      fillRule="evenodd"
                    />
                  </svg>
                  <span>GitHub</span>
                  <span aria-hidden="true" className="site-footer-external-mark">
                    ↗
                  </span>
                </a>
                {/* <a
                  href="https://www.linkedin.com/in/nirjharjoshi"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <svg
                    aria-hidden="true"
                    className="size-4"
                    fill="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.35V9h3.414v1.561h.049c.476-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.369 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 1 1 0-4.124 2.062 2.062 0 0 1 0 4.124zM7.119 20.452H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                  </svg>
                  <span>LinkedIn</span>
                  <span aria-hidden="true" className="site-footer-external-mark">
                    ↗
                  </span>
                </a> */}
              </div>
            </nav>
          </div>
          <div className="site-footer-bottom">
            <p>Informational review only. Not legal advice.</p>
            <p className="site-footer-credit">
              <span>Made with</span>
              <Heart
                aria-label="love"
                className="size-4 text-rose-700"
                fill="currentColor"
                role="img"
              />
              <span>by Nirjhar Joshi</span>
            </p>
          </div>
        </div>
      </footer>
    </div>
  )
}
