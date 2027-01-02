import {
  ArrowRight,
  Check,
  FileText,
  MessageSquareText,
  ScanLine,
  ShieldCheck,
  EyeOff,
} from 'lucide-react'
import { Link } from 'react-router-dom'

const REVIEW_EXAMPLES = [
  'Minimum stay and notice period',
  'Deposit return and deductions',
  'How and when rent can increase',
  'Repairs and maintenance',
  'List of items included in the home',
]

export function HomePage() {
  return (
    <div className="landing-page">
      <section aria-labelledby="welcome-title" className="landing-hero">
        <div className="landing-copy">
          <p className="landing-kicker">A lease review for Indian tenants</p>
          <h1 className="landing-title" id="welcome-title">
            Know what to discuss before you sign.
          </h1>
          <p className="landing-deck">
            Lease Lense helps you review an English residential lease, spot terms that deserve a
            closer look, and prepare polite questions or suggested edits for your landlord.
          </p>
          <div className="landing-actions">
            <Link className="button-primary" to="/scan">
              Start a lease review <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <a className="button-secondary" href="#how-it-works">
              See how it works
            </a>
          </div>
          <ul aria-label="Supported documents" className="landing-facts">
            <li>
              <Check aria-hidden="true" className="size-4" /> One PDF or 1–15 photos
            </li>
            <li>
              <Check aria-hidden="true" className="size-4" /> Up to 15 pages and 15 MB
            </li>
          </ul>
        </div>

        <aside aria-label="Illustrative report view" className="review-preview">
          <div className="preview-topline">
            <strong>Example review</strong>
            <span>Example only</span>
          </div>
          <div className="preview-source">
            <FileText aria-hidden="true" className="size-4" />
            <span>Page number and original wording</span>
          </div>
          <h2 className="preview-heading">Deposit return timing</h2>
          <p className="preview-copy">
            Each point shows the page number, the wording that raised a concern, and a simple
            explanation so you can compare it with your lease.
          </p>
          <div className="preview-status">
            <span>
              <ShieldCheck aria-hidden="true" className="size-4" /> Check the original wording
            </span>
          </div>
          <div className="preview-action">
            <span>Then review a possible edit</span>
            <MessageSquareText aria-hidden="true" className="size-4" />
          </div>
        </aside>
      </section>

      <section aria-labelledby="steps-title" className="landing-section" id="how-it-works">
        <div>
          <p className="section-kicker">How it works</p>
          <h2 className="section-heading" id="steps-title">
            From a dense document to a clearer conversation.
          </h2>
          <p className="section-deck">
            The review explains why a term may deserve a closer look. Keep your lease nearby and
            decide what, if anything, you want to discuss.
          </p>
        </div>
        <div className="steps-grid">
          <article className="step-item">
            <span aria-hidden="true" className="step-index">
              01
            </span>
            <h3>Prepare your lease</h3>
            <p>
              Upload one PDF or 1–15 photos. Review the pages and use a solid black box to cover
              personal details before starting your review.
            </p>
          </article>
          <article className="step-item">
            <span aria-hidden="true" className="step-index">
              02
            </span>
            <h3>Review potential issues</h3>
            <p>
              The review looks for terms that may need a closer look and important protections that
              may be missing. Where available, it points you to the page and original wording.
            </p>
          </article>
          <article className="step-item">
            <span aria-hidden="true" className="step-index">
              03
            </span>
            <h3>Choose what to raise</h3>
            <p>
              Review suggested wording and optional polite or more direct WhatsApp and email drafts.
              Edit them to fit your situation before sending anything.
            </p>
          </article>
        </div>
      </section>

      <section aria-labelledby="features-title" className="landing-section" id="features">
        <div className="feature-copy">
          <p className="section-kicker">What the review looks for</p>
          <h2 className="section-heading" id="features-title">
            Focus on the terms that shape everyday renting.
          </h2>
          <p className="section-deck">
            Lease Lense is made for 11-month residential leases. These are examples of what it may
            look for, not a promise that it will catch every issue.
          </p>
          <div className="category-panel">
            <h3>Examples of lease terms and protections</h3>
            <ul className="category-list">
              {REVIEW_EXAMPLES.map((example) => (
                <li key={example}>{example}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="feature-list">
          <article className="feature-item">
            <span aria-hidden="true" className="feature-icon">
              <FileText className="size-5" />
            </span>
            <div>
              <h3>Points linked to your lease</h3>
              <p>
                When available, each point shows the page and original wording so you can compare it
                with your lease.
              </p>
            </div>
          </article>
          <article className="feature-item">
            <span aria-hidden="true" className="feature-icon">
              <ScanLine className="size-5" />
            </span>
            <div>
              <h3>Important protections to look for</h3>
              <p>
                The review may point out protections that don't seem to be included, such as when
                the deposit should be returned or a list of items included in the home.
              </p>
            </div>
          </article>
          <article className="feature-item">
            <span aria-hidden="true" className="feature-icon">
              <MessageSquareText className="size-5" />
            </span>
            <div>
              <h3>Polite negotiation help</h3>
              <p>
                Review original and suggested wording, then use optional soft or firm message drafts
                as a starting point for your own conversation.
              </p>
            </div>
          </article>
          <article className="feature-item">
            <span aria-hidden="true" className="feature-icon">
              <EyeOff className="size-5" />
            </span>
            <div>
              <h3>Cover personal details first</h3>
              <p>
                Review your pages and use a solid black box to cover personal details before you
                start.
              </p>
            </div>
          </article>
        </div>
      </section>

      <section aria-labelledby="scope-title" className="scope-section">
        <div className="scope-copy">
          <p className="section-kicker">Built for a focused first use</p>
          <h2 className="section-heading" id="scope-title">
            Know what this tool can review.
          </h2>
          <p className="section-deck">
            This version reviews English 11-month residential leases in India. It is for information
            only, not legal advice. Check your lease and speak with a qualified professional if you
            need legal guidance.
          </p>
        </div>
        <ul className="scope-list">
          <li>
            <Check aria-hidden="true" className="size-4" /> One PDF, or 1–15 JPG/PNG photos
          </li>
          <li>
            <Check aria-hidden="true" className="size-4" /> Up to 15 pages total
          </li>
          <li>
            <Check aria-hidden="true" className="size-4" /> Maximum upload size of 15 MB
          </li>
          <li>
            <Check aria-hidden="true" className="size-4" /> No account required
          </li>
        </ul>
      </section>

      <section aria-labelledby="privacy-title" className="landing-section privacy-section">
        <div>
          <p className="section-kicker">Privacy, plainly</p>
          <h2 className="section-heading" id="privacy-title">
            You decide when to start a review.
          </h2>
        </div>
        <div className="privacy-copy">
          <p className="section-deck">
            You can review your pages and cover personal details before starting. When you choose to
            review your lease, the text and page images you submit are sent to Lease Lense and an
            external AI service for analysis. Your results stay in this browser tab until you clear
            them.
          </p>
          <p className="privacy-note">
            The AI service and selected model handle submitted information under their own policies
            and account settings. You can't choose a different AI service or set your own provider
            privacy options yet. Lease Lense can't guarantee how long those services keep your
            information.
          </p>
          <Link className="privacy-link" to="/privacy">
            Read the full privacy details <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </section>

      <section aria-labelledby="faq-title" className="landing-section">
        <div>
          <p className="section-kicker">Before you start</p>
          <h2 className="section-heading" id="faq-title">
            A few useful answers.
          </h2>
        </div>
        <div className="faq-list">
          <details>
            <summary>Is Lease Lense legal advice?</summary>
            <p>
              No. It provides an informational review and suggested wording for discussion. Check
              your lease and speak with a qualified professional for legal guidance.
            </p>
          </details>
          <details>
            <summary>Which documents can I review?</summary>
            <p>
              One PDF of an English residential lease, up to 15 pages, or 1–15 photos of it (JPG or
              PNG). You can upload up to 15 MB total. A review can use a PDF or photos, but not
              both.
            </p>
          </details>
          <details>
            <summary>Can I hide personal details first?</summary>
            <p>
              Yes. Before you start, cover personal details on each page with a solid black box.
            </p>
          </details>
          <details>
            <summary>Will it find every issue?</summary>
            <p>
              No. It may miss something or flag wording that needs context. Check each point against
              your lease and speak with a qualified professional if you need legal advice.
            </p>
          </details>
        </div>
      </section>

      <section aria-labelledby="final-cta-title" className="landing-final-cta">
        <h2 id="final-cta-title">Start with the lease you have. Review it at your own pace.</h2>
        <Link className="button-primary" to="/scan">
          Start a lease review <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </section>
    </div>
  )
}
