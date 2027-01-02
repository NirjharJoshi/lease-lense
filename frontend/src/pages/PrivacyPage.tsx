export function PrivacyPage() {
  return (
    <article className="mx-auto w-full max-w-3xl py-4 sm:py-8">
      <p className="section-kicker mb-3">Privacy and AI handling</p>
      <h1 className="editorial-title text-3xl text-slate-950 sm:text-4xl">
        Your lease review isn't saved by Lease Lense.
      </h1>
      <p className="mt-4 text-lg leading-8 text-slate-600">
        You don’t need an account. When you start a review, the pages you submit are shared with an
        external AI service to help review your lease.
      </p>

      <div className="mt-10 space-y-8">
        <section aria-labelledby="browser-prep-title">
          <h2 className="editorial-title text-xl text-slate-900" id="browser-prep-title">
            Preparation happens in your browser
          </h2>
          <p className="mt-3 leading-7 text-slate-600">
            Photos are resized on your device. Before you start, you can cover personal information
            with a solid black box. PDF pages are shown in your browser; pages you cover are sent
            with the black box in place, and pages you leave unchanged are sent as they are. Nothing
            is sent until you start a review.
          </p>
        </section>

        <section aria-labelledby="review-storage-title">
          <h2 className="editorial-title text-xl text-slate-900" id="review-storage-title">
            Your results stay in this browser
          </h2>
          <p className="mt-3 leading-7 text-slate-600">
            Lease Lense doesn’t save your lease or results to an account. Your review results stay
            in this browser session so you can read them. Clear them when you’re done.
          </p>
        </section>

        <section aria-labelledby="external-ai-service-title">
          <h2 className="editorial-title text-xl text-slate-900" id="external-ai-service-title">
            How the external AI service handles your information
          </h2>
          <div className="mt-3 space-y-4 leading-7 text-slate-600">
            <p>
              When you start a review, the pages you submit are sent to an external AI service.
              Lease Lense automatically replaces some common personal details in readable text, but
              it may not catch everything. Images and handwriting can still contain personal
              details. Cover anything you do not want shared before starting.
            </p>
            <p>
              Lease Lense does not ask the service to delete your information after processing. The
              service’s own privacy terms and account settings determine how long it keeps submitted
              information, and Lease Lense cannot guarantee when it will be deleted.
            </p>
            <p>
              You cannot choose a different AI service or set custom privacy options yet. These
              choices are planned for a future version. Only start a review if you are comfortable
              sharing your lease with the AI service.
            </p>
          </div>
        </section>

        <p className="border-l-2 border-emerald-600 pl-4 text-sm leading-6 text-slate-600">
          This review is for information only, not legal advice. Check your lease and speak with a
          qualified professional if you need legal guidance.
        </p>
      </div>
    </article>
  )
}
