import { useLayoutEffect, useState } from 'react'
import { FileText, Moon, Sun } from 'lucide-react'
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
            <span>{theme === 'light' ? 'Dark mode' : 'Light mode'}</span>
          </button>
        </div>
      </header>

      <main className="shell-main">
        {isScanPage && <WarmupStatusBanner onRetry={warmup.retryWarmup} status={warmup.status} />}
        <Outlet context={warmup} />
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <p>Informational review only. Not legal advice.</p>
          <nav aria-label="Footer navigation">
            <Link to="/privacy">Privacy and AI handling</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
