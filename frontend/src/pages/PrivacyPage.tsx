export function PrivacyPage() {
  return (
    <article className="mx-auto w-full max-w-3xl py-4 sm:py-8">
      <p className="mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-emerald-800">
        Privacy
      </p>
      <h1 className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">
        Your lease stays temporary.
      </h1>
      <p className="mt-4 text-lg leading-8 text-slate-600">
        Lease Lense is designed to review a document without creating an account or keeping a copy
        of your lease on the server.
      </p>

      <div className="mt-10 space-y-8">
        <section aria-labelledby="browser-prep-title">
          <h2 className="text-xl font-semibold text-slate-900" id="browser-prep-title">
            Preparation happens in your browser
          </h2>
          <p className="mt-3 leading-7 text-slate-600">
            Photo resizing and blackout redaction are performed on your device. PDF pages are
            previewed in the browser, and only pages changed with a blackout are prepared as image
            overrides; untouched digital pages can remain text-based. Your selected document is sent
            only when you start a scan.
          </p>
        </section>

        <section aria-labelledby="stateless-processing-title">
          <h2 className="text-xl font-semibold text-slate-900" id="stateless-processing-title">
            The backend handles scans statelessly
          </h2>
          <p className="mt-3 leading-7 text-slate-600">
            The scan API processes each submission in memory and does not save lease files or
            reports in a server-side account or report store. Processing buffers are discarded when
            the request finishes. The active report is kept in this browser session so you can
            review it, and you can clear it when you are done.
          </p>
        </section>

        <p className="border-l-2 border-emerald-600 pl-4 text-sm leading-6 text-slate-600">
          The scan is informational only and is not legal advice. Review the original agreement and
          consult a qualified professional when needed.
        </p>
      </div>
    </article>
  )
}
