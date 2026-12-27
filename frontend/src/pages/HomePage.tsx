import { useOutletContext } from 'react-router-dom'
import { WarmupStatusPill } from '../components/WarmupStatusPill'
import type { BackendWarmupState } from '../hooks/useBackendWarmup'

export function HomePage() {
  const { status } = useOutletContext<BackendWarmupState>()

  return (
    <section aria-labelledby="welcome-title" className="my-auto py-8 sm:py-12">
      <div className="mb-8">
        <WarmupStatusPill status={status} />
      </div>
      <p className="mb-4 text-sm font-semibold uppercase tracking-[0.14em] text-emerald-800">
        Rent agreement review
      </p>
      <h1
        className="max-w-3xl text-4xl font-semibold tracking-tight text-slate-950 sm:text-6xl"
        id="welcome-title"
      >
        Know what to discuss before you sign.
      </h1>
      <p className="mt-6 max-w-2xl text-lg leading-8 text-slate-600">
        A clear, tenant-first review of your English residential lease is on its way.
      </p>
      <div className="mt-10 max-w-xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 className="font-semibold text-slate-900">Frontend scaffold is ready</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          The static React app, routing, styling, validation, upload, PDF, and testing tools are in
          place for the next implementation tasks.
        </p>
      </div>
    </section>
  )
}
