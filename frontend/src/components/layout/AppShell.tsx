import { FileText } from 'lucide-react'
import { Link, NavLink, Outlet } from 'react-router-dom'
import { useBackendWarmup } from '../../hooks/useBackendWarmup'

export function AppShell() {
  const warmup = useBackendWarmup()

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
        </div>
      </header>

      <main className="shell-main">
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
