import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { ScanReport } from '../../schemas/scanReport'
import { CLAUSE_CATEGORY_LABELS } from './findingLabels'

type NegotiationPanelReport = Pick<ScanReport, 'negotiation_edits' | 'outreach_drafts'>
type ChannelId = 'whatsapp' | 'email' | 'redlines'
type Tone = 'soft' | 'firm'

interface NegotiationPanelProps {
  readonly report: NegotiationPanelReport
  readonly focusFindingId?: string | null
}

interface CopyButtonProps {
  readonly label: string
  readonly copyId: string
  readonly copiedId: string | null
  readonly copySucceeded: boolean
  readonly onCopy: (copyId: string, text: string) => void
  readonly text: string
}

const CHANNELS: ReadonlyArray<{ id: ChannelId; label: string }> = [
  { id: 'whatsapp', label: 'WhatsApp message' },
  { id: 'email', label: 'Email' },
  { id: 'redlines', label: 'Suggested changes' },
]

const TONES: ReadonlyArray<{ id: Tone; label: string }> = [
  { id: 'soft', label: 'Polite' },
  { id: 'firm', label: 'More direct' },
]

function copyWithFallback(text: string): boolean {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()

  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}

function CopyButton({ label, copyId, copiedId, copySucceeded, onCopy, text }: CopyButtonProps) {
  const isCurrentCopy = copiedId === copyId

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        aria-label={label}
        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
        onClick={() => onCopy(copyId, text)}
        type="button"
      >
        {isCurrentCopy ? (copySucceeded ? 'Copied' : 'Try again') : 'Copy'}
      </button>
      {isCurrentCopy && (
        <span aria-live="polite" className="text-sm text-slate-600" role="status">
          {copySucceeded
            ? 'Copied to clipboard.'
            : 'Copy failed. Select the text and copy it manually.'}
        </span>
      )}
    </div>
  )
}

export function NegotiationPanel({ report, focusFindingId }: NegotiationPanelProps) {
  const [activeChannel, setActiveChannel] = useState<ChannelId>('whatsapp')
  const [tone, setTone] = useState<Tone>('soft')
  const [copyFeedback, setCopyFeedback] = useState<{ id: string; succeeded: boolean } | null>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prioritizedEdits = [...report.negotiation_edits].sort(
    (left, right) => left.priority_rank - right.priority_rank,
  )

  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (focusFindingId) setActiveChannel('redlines')
  }, [focusFindingId])

  useEffect(() => {
    if (!focusFindingId || activeChannel !== 'redlines') return

    const edit = report.negotiation_edits.find(
      (candidate) => candidate.finding_id === focusFindingId,
    )
    if (!edit) return

    const editId = `negotiation-edit-${edit.priority_rank}-${edit.finding_id}`
    const editElement = document.getElementById(editId)
    if (typeof editElement?.scrollIntoView === 'function') {
      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      editElement.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      })
    }
    document.getElementById(`${editId}-title`)?.focus({ preventScroll: true })
  }, [activeChannel, focusFindingId, report.negotiation_edits])

  async function copyText(copyId: string, text: string) {
    let succeeded = false

    try {
      if (typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text)
        succeeded = true
      } else {
        succeeded = copyWithFallback(text)
      }
    } catch {
      succeeded = copyWithFallback(text)
    }

    if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current)
    setCopyFeedback({ id: copyId, succeeded })
    feedbackTimer.current = setTimeout(() => {
      setCopyFeedback((current) => (current?.id === copyId ? null : current))
    }, 2000)
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex: number | null = null

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % CHANNELS.length
    if (event.key === 'ArrowLeft')
      nextIndex = (currentIndex - 1 + CHANNELS.length) % CHANNELS.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = CHANNELS.length - 1

    if (nextIndex !== null) {
      event.preventDefault()
      const nextChannel = CHANNELS[nextIndex]
      setActiveChannel(nextChannel.id)
      tabRefs.current[nextIndex]?.focus()
    }
  }

  if (prioritizedEdits.length === 0) {
    return (
      <section aria-labelledby="negotiation-panel-title" className="space-y-4">
        <h2
          className="text-xl font-semibold tracking-tight text-slate-950"
          id="negotiation-panel-title"
        >
          Suggested wording and messages
        </h2>
        <div
          className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-700"
          role="status"
        >
          No suggested changes are available for this review. Check the points above and your lease
          before deciding what to discuss.
        </div>
      </section>
    )
  }

  return (
    <section aria-labelledby="negotiation-panel-title" className="space-y-4">
      <div className="space-y-1">
        <h2
          className="text-xl font-semibold tracking-tight text-slate-950"
          id="negotiation-panel-title"
        >
          Suggested wording and messages
        </h2>
        <p className="text-sm leading-6 text-slate-600">
          Review the suggested wording and choose the message format that works for you.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div
          aria-label="Message formats"
          className="flex gap-2 overflow-x-auto border-b border-slate-200 pb-3"
          role="tablist"
        >
          {CHANNELS.map((channel, index) => {
            const isActive = activeChannel === channel.id
            const tabId = `negotiation-tab-${channel.id}`

            return (
              <button
                aria-controls={`negotiation-panel-${channel.id}`}
                aria-selected={isActive}
                className={`shrink-0 rounded-lg px-3 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                  isActive
                    ? 'bg-emerald-100 text-emerald-950'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
                }`}
                id={tabId}
                key={channel.id}
                onClick={() => setActiveChannel(channel.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                ref={(element) => {
                  tabRefs.current[index] = element
                }}
                role="tab"
                tabIndex={isActive ? 0 : -1}
                type="button"
              >
                {channel.label}
              </button>
            )
          })}
        </div>

        {report.outreach_drafts && activeChannel !== 'redlines' && (
          <fieldset className="mt-4 space-y-2">
            <legend className="text-sm font-semibold text-slate-900">Choose the tone</legend>
            <div className="flex flex-wrap gap-2">
              {TONES.map((option) => (
                <button
                  aria-pressed={tone === option.id}
                  className={`rounded-full border px-3 py-1.5 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                    tone === option.id
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-950'
                      : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                  key={option.id}
                  onClick={() => setTone(option.id)}
                  type="button"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {CHANNELS.map((channel) => {
          const isActive = activeChannel === channel.id

          return (
            <div
              aria-labelledby={`negotiation-tab-${channel.id}`}
              className="pt-4"
              hidden={!isActive}
              id={`negotiation-panel-${channel.id}`}
              key={channel.id}
              role="tabpanel"
              tabIndex={0}
            >
              {channel.id === 'whatsapp' &&
                (report.outreach_drafts ? (
                  <div className="space-y-3">
                    <h3 className="text-base font-semibold text-slate-950">WhatsApp message</h3>
                    <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-800">
                      {report.outreach_drafts.whatsapp[tone]}
                    </p>
                    <CopyButton
                      copyId="whatsapp-message"
                      copiedId={copyFeedback?.id ?? null}
                      copySucceeded={copyFeedback?.succeeded ?? false}
                      label="Copy WhatsApp message"
                      onCopy={copyText}
                      text={report.outreach_drafts.whatsapp[tone]}
                    />
                  </div>
                ) : (
                  <p className="text-sm leading-6 text-slate-700">
                    No WhatsApp message is available for this review.
                  </p>
                ))}

              {channel.id === 'email' &&
                (report.outreach_drafts ? (
                  <div className="space-y-4">
                    <h3 className="text-base font-semibold text-slate-950">Email</h3>
                    <div className="space-y-3 rounded-lg bg-slate-50 p-3">
                      <div className="space-y-1">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Subject
                        </p>
                        <p className="text-sm leading-6 text-slate-900">
                          {report.outreach_drafts.email[tone].subject}
                        </p>
                        <CopyButton
                          copyId="email-subject"
                          copiedId={copyFeedback?.id ?? null}
                          copySucceeded={copyFeedback?.succeeded ?? false}
                          label="Copy email subject"
                          onCopy={copyText}
                          text={report.outreach_drafts.email[tone].subject}
                        />
                      </div>
                      <div className="space-y-1 border-t border-slate-200 pt-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Body
                        </p>
                        <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">
                          {report.outreach_drafts.email[tone].body}
                        </p>
                        <CopyButton
                          copyId="email-body"
                          copiedId={copyFeedback?.id ?? null}
                          copySucceeded={copyFeedback?.succeeded ?? false}
                          label="Copy email body"
                          onCopy={copyText}
                          text={report.outreach_drafts.email[tone].body}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm leading-6 text-slate-700">
                    No email message is available for this review.
                  </p>
                ))}

              {channel.id === 'redlines' && (
                <div className="space-y-3">
                  <h3 className="text-base font-semibold text-slate-950">
                    Suggested changes to consider
                  </h3>
                  <ol aria-label="Suggested changes" className="space-y-3">
                    {prioritizedEdits.map((edit) => {
                      const editId = `negotiation-edit-${edit.priority_rank}-${edit.finding_id}`
                      const isRequestedEdit = edit.finding_id === focusFindingId
                      const redlineText = `Original wording: ${edit.original_clause}\nSuggested wording: ${edit.suggested_clause}`

                      return (
                        <li key={editId}>
                          <article
                            aria-labelledby={`${editId}-title`}
                            className={`negotiation-edit-target space-y-3 rounded-lg border p-3 sm:p-4 ${
                              isRequestedEdit
                                ? 'negotiation-edit-target-highlight'
                                : 'border-slate-200 bg-slate-50'
                            }`}
                            id={editId}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h4
                                className="font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                                id={`${editId}-title`}
                                tabIndex={-1}
                              >
                                Suggested change {edit.priority_rank}
                              </h4>
                              <span className="text-xs font-medium text-slate-600">
                                {CLAUSE_CATEGORY_LABELS[edit.clause_category]}
                              </span>
                            </div>
                            <p className="text-sm leading-6 text-slate-700">
                              {edit.short_rationale}
                            </p>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="space-y-1 rounded-lg border border-slate-200 bg-white p-3">
                                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                                  Original wording
                                </p>
                                <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">
                                  {edit.original_clause}
                                </p>
                              </div>
                              <div className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
                                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                                  Suggested wording
                                </p>
                                <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">
                                  {edit.suggested_clause}
                                </p>
                              </div>
                            </div>
                            <CopyButton
                              copyId={`redline-${edit.priority_rank}-${edit.finding_id}`}
                              copiedId={copyFeedback?.id ?? null}
                              copySucceeded={copyFeedback?.succeeded ?? false}
                              label={`Copy suggested change ${edit.priority_rank}`}
                              onCopy={copyText}
                              text={redlineText}
                            />
                          </article>
                        </li>
                      )
                    })}
                  </ol>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
