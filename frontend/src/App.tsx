import { FileText, ShieldCheck } from 'lucide-react'

function App() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-8 sm:px-6 sm:py-12">
      <header className="flex items-center justify-between gap-4">
        <a className="flex items-center gap-2 font-semibold text-slate-900" href="/">
          <FileText aria-hidden="true" className="size-5 text-emerald-700" />
          <span>Lease Lense</span>
        </a>
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm text-emerald-900">
          <ShieldCheck aria-hidden="true" className="size-4" />
          Private by design
        </span>
      </header>

      <section aria-labelledby="welcome-title" className="my-auto py-16">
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
            The static React app, routing, styling, validation, upload, PDF, and testing tools are
            in place for the next implementation tasks.
          </p>
        </div>
      </section>
    </main>
  )
}

export default App
