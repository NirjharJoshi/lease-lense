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
  'Lock-in and notice terms',
  'Deposit return and deductions',
  'Rent escalation',
  'Repairs and maintenance',
  'Missing fixture inventory',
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
            <strong>Illustrative report view</strong>
            <span>Example only</span>
          </div>
          <div className="preview-source">
            <FileText aria-hidden="true" className="size-4" />
            <span>Page reference and source wording</span>
          </div>
          <h2 className="preview-heading">Deposit return timing</h2>
          <p className="preview-copy">
            A finding keeps the clause reference, quote status, and plain-language explanation
            together so you can check the original agreement.
          </p>
          <div className="preview-status">
            <span>
              <ShieldCheck aria-hidden="true" className="size-4" /> Quote status is shown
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
            The review is designed to show its work. You keep the original agreement close and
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
              Upload one PDF or a set of JPG/PNG photos. Review the pages and cover sensitive
              details with solid black redaction before scanning.
            </p>
          </article>
          <article className="step-item">
            <span aria-hidden="true" className="step-index">
              02
            </span>
            <h3>Review potential issues</h3>
            <p>
              The scanner checks readable English lease pages for potential red flags and missing
              safeguards, then shows source references and confidence information.
            </p>
          </article>
          <article className="step-item">
            <span aria-hidden="true" className="step-index">
              03
            </span>
            <h3>Choose what to raise</h3>
            <p>
              Read suggested wording and optional soft or firm WhatsApp and email drafts. Edit them
              to fit your situation before sending anything.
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
            Lease Lense follows a residential 11-month rulebook. These are examples from that
            review, not a promise that every issue will be found.
          </p>
          <div className="category-panel">
            <h3>Examples of clauses and safeguards</h3>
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
              <h3>Findings tied to the document</h3>
              <p>
                Red flags include a page reference and source wording where available. Quote status
                tells you whether the wording was verified against extracted text or needs a visual
                check.
              </p>
            </div>
          </article>
          <article className="feature-item">
            <span aria-hidden="true" className="feature-icon">
              <ScanLine className="size-5" />
            </span>
            <div>
              <h3>Missing safeguards called out</h3>
              <p>
                The report can identify important protections that appear to be absent, such as
                clear deposit-return timing or a fixture inventory.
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
              <h3>Page-by-page preparation</h3>
              <p>
                Prepare photos in your browser, preview PDF pages as needed, and apply solid black
                redactions before submitting the scan.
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
            The current version is for English 11-month residential lease agreements in India. It is
            an informational review, not legal advice or a substitute for checking the signed
            document with a qualified professional.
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
            You choose when a scan starts.
          </h2>
        </div>
        <div className="privacy-copy">
          <p className="section-deck">
            Photo preparation and blackout redaction happen in your browser. When you start a scan,
            processed lease text and page images are sent to the service backend and OpenRouter for
            analysis. The active report stays in this browser session until you clear it.
          </p>
          <p className="privacy-note">
            OpenRouter and the selected model’s policies and account settings govern external data
            handling. Lease Lense does not send request-level Zero Data Retention settings and
            cannot promise provider-side zero retention.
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
              No. It provides an informational review and suggested discussion wording. Check the
              original agreement and consult a qualified professional for legal guidance.
            </p>
          </details>
          <details>
            <summary>Which documents can I review?</summary>
            <p>
              One English residential lease PDF, up to 15 pages, or 1–15 JPG/PNG photos of the
              lease. The total upload limit is 15 MB. PDF and photo uploads cannot be mixed in one
              scan.
            </p>
          </details>
          <details>
            <summary>Can I hide personal details first?</summary>
            <p>
              Yes. Use the page-by-page editor to cover details with a solid black rectangle before
              scanning. Redactions are burned into the prepared image; there is no blur tool.
            </p>
          </details>
          <details>
            <summary>Will it find every issue?</summary>
            <p>
              No. It can miss issues or flag wording that needs context. Review the original pages,
              check quote status and confidence, and get qualified advice when needed.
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
