import { FileText, ShieldCheck } from 'lucide-react'
import { Link, Outlet } from 'react-router-dom'
import { useBackendWarmup } from '../../hooks/useBackendWarmup'

export function AppShell() {
  const warmup = useBackendWarmup()

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
          <Link className="flex items-center gap-2 font-semibold text-slate-900" to="/">
            <FileText aria-hidden="true" className="size-5 text-emerald-700" />
            <span>Lease Lense</span>
          </Link>
          <nav aria-label="Primary navigation" className="flex items-center gap-4 sm:gap-6">
            <Link className="text-sm text-slate-600 hover:text-emerald-800" to="/">
              Home
            </Link>
            <Link className="text-sm text-slate-600 hover:text-emerald-800" to="/privacy">
              Privacy
            </Link>
          </nav>
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-900 sm:text-sm">
            <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
            Private by design
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">
        <Outlet context={warmup} />
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 text-sm text-slate-600 sm:px-6">
          <p>Informational review, not legal advice.</p>
          <nav aria-label="Footer navigation">
            <Link
              className="underline decoration-slate-300 underline-offset-4 hover:text-emerald-800"
              to="/privacy"
            >
              Privacy
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
