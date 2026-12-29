'use client'

import React, { Fragment, use, useEffect, useState, useMemo, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { villages } from '@/data/villages'
import type { Meeting, MeetingExtraction, BoardRoster, MotionVote } from '@/types'
import { saveStructuredSummary, loadStructuredSummary } from '@/lib/summaryStorage'

// ── Types ───────────────────────────────────────────────────────────────────

interface KeyFigure {
  label: string
  value: string
}

interface Decision {
  status: 'approved' | 'failed' | 'tabled' | 'scheduled'
  motion: string
  notes?: string
}

interface SummarySection {
  heading: string
  body: string
}

interface StructuredSummary {
  key_figures: KeyFigure[]
  decisions: Decision[]
  sections: SummarySection[]
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function formatLongDate(parsedDate: string): string {
  const d = new Date(parsedDate + 'T00:00:00')
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

function formatShortDate(parsedDate: string): string {
  const d = new Date(parsedDate + 'T00:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function statusColor(status: Decision['status']): string {
  if (status === 'approved') return '#1E4D36'
  if (status === 'failed') return '#8A4A12'
  return '#46504A'
}

// ── SummaryLoader ────────────────────────────────────────────────────────────

const STEP_MS = 2600
const LATE_AFTER = 7
const HALF = 48

const FACES = [
  {
    message: 'Calling the meeting to order…',
    place: 'rotateY(0deg)', turn: [0, 0] as [number, number], color: '#1e4d36',
    icon: 'M24 5v6M24 5h7v4h-7M6 20 24 11l18 9ZM10 20v18M19 20v18M29 20v18M38 20v18M5 42h38M8 38h32',
  },
  {
    message: 'Taking roll…',
    place: 'rotateY(90deg)', turn: [0, -90] as [number, number], color: '#2b6247',
    icon: 'M17 9h-6v34h26V9h-6M17 6h14v7H17ZM16 22l2.5 2.5L23 20M28 22h4M16 33l2.5 2.5L23 31M28 33h4',
  },
  {
    message: 'Reading the fine print…',
    place: 'rotateY(180deg)', turn: [0, -180] as [number, number], color: '#1e4d36',
    icon: 'M11 5h18l8 8v30H11ZM29 5v8h8M17 20h14M17 27h14M17 34h8',
  },
  {
    message: 'Waiting for someone to second that…',
    place: 'rotateY(-90deg)', turn: [0, -270] as [number, number], color: '#2b6247',
    icon: 'M14 17 25 6M26 29 37 18M16 15l12 12 7-7L23 8ZM22 21 7 36l4 4 15-15M24 42h18M27 42v-4h12v4',
  },
  {
    message: 'Counting the ayes and nays…',
    place: 'rotateX(90deg)', turn: [-90, -360] as [number, number], color: '#15382a',
    icon: 'M15 26V6h18v20M19 15l4 4 7-8M11 26H7v16h34V26h-4M11 26h26M7 33h34',
  },
  {
    message: 'Translating it into plain English…',
    place: 'rotateX(-90deg)', turn: [-270, -360] as [number, number], color: '#15382a',
    icon: 'M24 13c-4-4-10-5-18-5v29c8 0 14 1 18 5 4-4 10-5 18-5V8c-8 0-14 1-18 5ZM24 13v29M12 17c3 0 5 .5 7 1.5M12 24c3 0 5 .5 7 1.5M36 17c-3 0-5 .5-7 1.5M36 24c-3 0-5 .5-7 1.5',
  },
]

function SummaryLoader() {
  const [step, setStep] = useState(0)
  const [reduceMotion, setReduceMotion] = useState(false)

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduceMotion(query.matches)
    update()
    query.addEventListener('change', update)
    const timer = setInterval(() => setStep((s) => s + 1), STEP_MS)
    return () => {
      clearInterval(timer)
      query.removeEventListener('change', update)
    }
  }, [])

  const current = step % FACES.length
  const lap = Math.floor(step / FACES.length) * -360
  const [x, y] = FACES[current].turn

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '28px 24px 32px', textAlign: 'center', color: '#15201b' }}>
      <div aria-hidden="true" style={{ height: 172, width: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', perspective: 720 }}>
        <div style={{ width: 96, height: 96, transformStyle: 'preserve-3d', transform: 'rotateX(-18deg) rotateY(-26deg)' }}>
          <div
            style={{
              position: 'relative', width: 96, height: 96, transformStyle: 'preserve-3d',
              transform: reduceMotion ? 'none' : `rotateX(${x + lap}deg) rotateY(${y + lap}deg)`,
              transition: reduceMotion ? 'none' : 'transform 900ms cubic-bezier(.6,.05,.25,1)',
            }}
          >
            {FACES.map((face) => (
              <div
                key={face.message}
                style={{
                  position: 'absolute', inset: 0, boxSizing: 'border-box',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: face.color, border: '1px solid #f5f6f3',
                  backfaceVisibility: 'hidden',
                  transform: `${face.place} translateZ(${HALF}px)`,
                }}
              >
                <svg width="60" height="60" viewBox="0 0 48 48" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d={face.icon} />
                </svg>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div aria-hidden="true" style={{ display: 'grid', width: '100%', fontFamily: 'Newsreader, Georgia, serif', fontSize: 25, fontWeight: 500, lineHeight: 1.2 }}>
        {FACES.map((face, i) => (
          <div key={face.message} style={{ gridArea: '1 / 1', opacity: i === current ? 1 : 0, transition: 'opacity 350ms ease' }}>
            {face.message}
          </div>
        ))}
      </div>

      <div role="status" style={{ fontSize: 15, lineHeight: 1.5, color: '#4a554f' }}>
        {step < LATE_AFTER
          ? 'A summary is being generated. It usually takes under a minute.'
          : 'Still in session. Long documents take a little longer.'}
      </div>
    </div>
  )
}

// ── VotesSection ─────────────────────────────────────────────────────────────

function VotesSection({
  extraction,
  roster,
  loading,
  slug,
  board,
  boardType,
  meeting,
}: {
  extraction: MeetingExtraction | null
  roster: BoardRoster | null
  loading: boolean
  slug: string
  board: string
  boardType: string
  meeting: Meeting
}) {
  function dn(id: string): string {
    return roster?.trustees.find((t) => t.id === id)?.displayName ?? id
  }

  function trusteeLink(id: string) {
    return `/village/${slug}/${board}/trustees/${id}`
  }

  const trusteesTabHref =
    boardType === 'village'
      ? `/village/${slug}?board=village&section=trustees`
      : boardType === 'school'
      ? `/village/${slug}?board=school&section=trustees`
      : `/village/${slug}?section=trustees`

  if (loading) {
    return (
      <section aria-labelledby="votes-h" className="flex flex-col gap-4">
        <div
          className="flex flex-wrap items-baseline justify-between gap-3 py-5"
          style={{ borderTop: '1px solid #15201B' }}
        >
          <h2 id="votes-h" className="m-0 font-display font-semibold text-[28px] tracking-[-0.01em]">
            Votes
          </h2>
        </div>
        <div className="animate-pulse flex flex-col gap-3">
          <div className="h-12 bg-rule-soft rounded-[6px]" />
          <div className="h-3 w-72 bg-rule-soft rounded" />
        </div>
      </section>
    )
  }

  if (!extraction || extraction.status !== 'ok') {
    return (
      <section aria-labelledby="votes-h" className="flex flex-col gap-4">
        <div
          className="flex flex-wrap items-baseline justify-between gap-3 py-5"
          style={{ borderTop: '1px solid #15201B' }}
        >
          <h2 id="votes-h" className="m-0 font-display font-semibold text-[28px] tracking-[-0.01em]">
            Votes
          </h2>
          <Link href={trusteesTabHref} className="text-[15px] font-semibold">
            Trustee attendance and voting records
          </Link>
        </div>
        <p className="m-0 text-[15px] text-muted">Roll call not available for this meeting.</p>
      </section>
    )
  }

  const { rollCall, motions } = extraction
  const allPresent = [...rollCall.present, ...rollCall.remote]
  const hasRollCallData = allPresent.length > 0 || rollCall.absent.length > 0

  function countVotes(votes: Record<string, MotionVote>) {
    let yes = 0, no = 0, abstain = 0, absent = 0
    for (const v of Object.values(votes)) {
      if (v === 'yes') yes++
      else if (v === 'no') no++
      else if (v === 'abstain') abstain++
      else if (v === 'absent') absent++
    }
    return { yes, no, abstain, absent }
  }

  function voteGroups(votes: Record<string, MotionVote>) {
    const g: Record<string, string[]> = { yes: [], no: [], abstain: [], absent: [] }
    for (const [id, v] of Object.entries(votes)) g[v].push(id)
    return [
      { label: 'Yes', ids: g.yes },
      { label: 'No', ids: g.no },
      { label: 'Abstained', ids: g.abstain },
      { label: 'Absent', ids: g.absent },
    ].filter((x) => x.ids.length > 0)
  }

  function outcomeColor(outcome: string) {
    if (outcome === 'passed') return '#1E4D36'
    if (outcome === 'failed') return '#8A4A12'
    return '#46504A'
  }

  function outcomeLabel(outcome: string) {
    if (outcome === 'passed') return 'Approved'
    if (outcome === 'failed') return 'Failed'
    if (outcome === 'tabled') return 'Tabled'
    return outcome
  }

  return (
    <section aria-labelledby="votes-h" className="flex flex-col gap-4">
      {/* Header */}
      <div
        className="flex flex-wrap items-baseline justify-between gap-3 py-5"
        style={{ borderTop: '1px solid #15201B' }}
      >
        <h2 id="votes-h" className="m-0 font-display font-semibold text-[28px] tracking-[-0.01em]">
          Votes
        </h2>
        <Link href={trusteesTabHref} className="text-[15px] font-semibold">
          Trustee attendance and voting records
        </Link>
      </div>

      {/* Roll call box */}
      {hasRollCallData && (
        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[14px] text-ink-2 px-4 py-3.5 bg-surface border border-rule rounded-[6px]">
          <span className="font-semibold text-ink">Roll call</span>
          {allPresent.length > 0 && <span>Present: {allPresent.map(dn).join(', ')}</span>}
          {rollCall.absent.length > 0 && <span>Absent: {rollCall.absent.map(dn).join(', ')}</span>}
        </div>
      )}

      {/* Disclaimer */}
      <p className="m-0 text-[13px] text-muted flex flex-wrap gap-x-3 gap-y-1">
        <span>Roll call and votes extracted automatically from the minutes.</span>
        {meeting.minutesUrl && (
          <a href={meeting.minutesUrl} target="_blank" rel="noopener noreferrer">
            Check the minutes
          </a>
        )}
      </p>

      {/* Motions */}
      {motions.length > 0 ? (
        <ol className="list-none m-0 p-0 flex flex-col" style={{ borderTop: '1px solid #15201B' }}>
          {motions.map((motion, i) => {
            const isVoice = motion.voteType === 'voice'
            const tally = isVoice ? null : countVotes(motion.votes)
            const groups = isVoice ? [] : voteGroups(motion.votes)

            return (
              <li
                key={i}
                className="flex flex-wrap gap-y-2 py-[18px] border-b border-rule"
                style={{ columnGap: '20px' }}
              >
                <span
                  className="font-mono text-[12px] tracking-[0.06em] uppercase pt-1"
                  style={{ width: '92px', flexShrink: 0, color: outcomeColor(motion.outcome) }}
                >
                  {outcomeLabel(motion.outcome)}
                </span>
                <div className="flex-[1_1_360px] min-w-0 flex flex-col gap-2">
                  <p className="m-0 text-[17px] leading-[1.5] font-semibold">{motion.description}</p>
                  {isVoice ? (
                    <p className="m-0 text-[14px] text-muted">
                      Voice vote · the minutes don&apos;t record how each trustee voted
                    </p>
                  ) : (
                    <>
                      {tally && (
                        <div className="flex flex-wrap gap-1.5">
                          {tally.yes > 0 && (
                            <span className="px-2.5 py-1 rounded text-[13px] font-semibold" style={{ background: '#E3EEE7', color: '#1E4D36' }}>
                              {tally.yes} yes
                            </span>
                          )}
                          {tally.no > 0 && (
                            <span className="px-2.5 py-1 rounded text-[13px] font-semibold" style={{ background: '#F6E7DA', color: '#8A4A12' }}>
                              {tally.no} no
                            </span>
                          )}
                          {tally.abstain > 0 && (
                            <span className="px-2.5 py-1 rounded text-[13px] font-semibold" style={{ background: '#ECEDEA', color: '#46504A' }}>
                              {tally.abstain} abstained
                            </span>
                          )}
                          {tally.absent > 0 && (
                            <span className="px-2.5 py-1 rounded text-[13px] font-semibold" style={{ border: '1.5px dashed #A9B1AB', color: '#59625C' }}>
                              {tally.absent} absent
                            </span>
                          )}
                        </div>
                      )}
                      {groups.length > 0 && (
                        <dl
                          className="m-0 grid text-[14px] leading-[1.5]"
                          style={{ gridTemplateColumns: 'max-content 1fr', gap: '6px 16px' }}
                        >
                          {groups.map(({ label, ids }) => (
                            <Fragment key={label}>
                              <dt className="text-muted">{label}</dt>
                              <dd className="m-0">
                                {ids.map((id, j) => (
                                  <span key={id}>
                                    {j > 0 && ', '}
                                    <Link href={trusteeLink(id)}>{dn(id)}</Link>
                                  </span>
                                ))}
                              </dd>
                            </Fragment>
                          ))}
                        </dl>
                      )}
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="m-0 text-[15px] text-muted">No motions recorded for this meeting.</p>
      )}
    </section>
  )
}

// ── Page inner ──────────────────────────────────────────────────────────────

function SummaryPageInner({
  params,
}: {
  params: Promise<{ slug: string; board: string; date: string }>
}) {
  const { slug, board, date } = use(params)
  const searchParams = useSearchParams()
  const source = searchParams.get('source') ?? 'agenda'

  const village = villages.find((v) => v.slug === slug)
  const boardType = board === 'village-board' ? 'village' : board === 'school-board' ? 'school' : 'library'
  const boardLabel = boardType === 'library' ? 'Library Board' : boardType === 'village' ? 'Village Board' : 'School Board'
  const sourceLabel =
    source === 'minutes' ? 'Minutes' : source === 'director' ? "Director's letter" : 'Agenda'

  const [allMeetings, setAllMeetings] = useState<Meeting[]>([])
  const [summary, setSummary] = useState<StructuredSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [docUrl, setDocUrl] = useState<string | null>(null)

  const [retryCount, setRetryCount] = useState(0)
  const [showLoader, setShowLoader] = useState(false)
  const [errorPermanent, setErrorPermanent] = useState(false)

  const [extraction, setExtraction] = useState<MeetingExtraction | null>(null)
  const [roster, setRoster] = useState<BoardRoster | null>(null)
  const [extractionLoading, setExtractionLoading] = useState(false)

  // All hooks before any early return
  const meeting = useMemo(
    () => allMeetings.find((m) => m.parsedDate === date) ?? null,
    [allMeetings, date]
  )

  const meetingIndex = useMemo(
    () => allMeetings.findIndex((m) => m.parsedDate === date),
    [allMeetings, date]
  )

  const prevMeeting = meetingIndex > 0 ? allMeetings[meetingIndex - 1] : null
  const nextMeeting =
    meetingIndex >= 0 && meetingIndex < allMeetings.length - 1
      ? allMeetings[meetingIndex + 1]
      : null

  const availableSources = useMemo(() => {
    if (!meeting) return []
    const s: { key: string; label: string; url: string }[] = []
    if (meeting.agendaUrl) s.push({ key: 'agenda', label: 'From the agenda', url: meeting.agendaUrl })
    if (meeting.minutesUrl) s.push({ key: 'minutes', label: 'From the minutes', url: meeting.minutesUrl })
    if (meeting.directorLetterUrl) s.push({ key: 'director', label: "From the director's letter", url: meeting.directorLetterUrl })
    return s
  }, [meeting])

  // Fetch meetings list
  useEffect(() => {
    if (!village) return
    const url = boardType === 'library' ? `/api/meetings?village=${slug}` : boardType === 'village' ? `/api/village-meetings?village=${slug}` : `/api/school-meetings?village=${slug}`
    fetch(url)
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setAllMeetings(data)
      })
      .catch(() => {})
  }, [village, boardType, slug])

  // Show loader only after 300ms delay so fast cached loads don't flash the cube
  useEffect(() => {
    if (!loading) { setShowLoader(false); return }
    const t = setTimeout(() => setShowLoader(true), 300)
    return () => clearTimeout(t)
  }, [loading])

  // Load or fetch structured summary
  useEffect(() => {
    if (!meeting) return

    // Check localStorage cache (skip on explicit retry)
    if (retryCount === 0) {
      const cacheKey = `${date}:${source}`
      const cached = loadStructuredSummary(cacheKey)
      if (cached) {
        setSummary(cached as StructuredSummary)
        setLoading(false)
        return
      }
    }

    const pdfUrl =
      source === 'minutes'
        ? meeting.minutesUrl
        : source === 'director'
        ? meeting.directorLetterUrl
        : meeting.agendaUrl

    if (!pdfUrl) {
      setError(`No ${source} document available for this meeting.`)
      setLoading(false)
      return
    }

    setDocUrl(pdfUrl)
    setLoading(true)
    setError('')
    setErrorPermanent(false)

    const cacheKey = `${date}:${source}`
    fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdfUrl, docType: source, boardType, structured: true, village: slug, board, date }),
    })
      .then(async (r) => {
        const data = await r.json()
        if (data.summary) {
          try {
            const parsed = JSON.parse(data.summary) as StructuredSummary
            saveStructuredSummary(cacheKey, parsed)
            setSummary(parsed)
            setDocUrl(pdfUrl)
          } catch {
            setError('Summary was generated but could not be parsed.')
          }
        } else if (data.error) {
          setError(data.error)
          if (r.status === 403 || r.status === 404) setErrorPermanent(true)
        }
      })
      .catch(() => setError('Could not reach the server.'))
      .finally(() => setLoading(false))
  }, [meeting, source, date, boardType, retryCount])

  // Fetch extraction + roster (minutes source only)
  useEffect(() => {
    if (source !== 'minutes' || !meeting?.minutesUrl) return
    setExtractionLoading(true)
    Promise.all([
      fetch(`/api/trustees/extract?village=${slug}&board=${board}&date=${date}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/trustees?village=${slug}&board=${board}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(([extractionData, rosterData]) => {
        if (extractionData) setExtraction(extractionData as MeetingExtraction)
        if (rosterData?.trustees) setRoster(rosterData as BoardRoster)
      })
      .finally(() => setExtractionLoading(false))
  }, [meeting, source, slug, board, date])

  if (!village) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center px-4">
          <h1 className="text-2xl font-bold text-ink mb-2">Municipality not found</h1>
          <Link href="/" className="font-medium">← Back to home</Link>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <div className="max-w-[1120px] mx-auto px-4 pt-10">
        {/* Breadcrumb */}
        <nav aria-label="Breadcrumb" className="text-[14px] text-muted flex gap-2 flex-wrap">
          <Link href="/">Home</Link>
          <span aria-hidden="true">/</span>
          <span>{village.name}, {village.state}</span>
          <span aria-hidden="true">/</span>
          <Link href={`/village/${slug}${boardType === 'village' ? '?board=village' : boardType === 'school' ? '?board=school' : ''}`}>
            {boardLabel}
          </Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{formatShortDate(date)}</span>
        </nav>
      </div>

      <div className="max-w-[1120px] mx-auto px-4 pt-8 pb-24 flex flex-wrap gap-10 items-start">

        {/* ── Article ── */}
        <article className="flex-[999_1_600px] min-w-0 flex flex-col gap-10">

          {/* Article header */}
          <header className="flex flex-col gap-4 pb-7" style={{ borderBottom: '3px double #15201B' }}>
            <p className="m-0 font-mono text-[13px] tracking-[0.08em] uppercase text-accent">
              {sourceLabel} summary · {boardLabel}
            </p>
            <h1
              className="m-0 font-display font-medium leading-[1.06] tracking-[-0.02em]"
              style={{ fontSize: 'clamp(36px, 5vw, 52px)' }}
            >
              {formatLongDate(date)}
            </h1>
            <p className="m-0 text-[15px] leading-[1.55] text-ink-2 flex flex-wrap gap-1.5 items-center">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8A4A12" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v5M12 16.5v.01" />
              </svg>
              <span>Summaries based on the official {source}. See originals for official source.</span>
              {docUrl && (
                <a href={docUrl} target="_blank" rel="noopener noreferrer" className="font-semibold">
                  Read the {source}
                </a>
              )}
            </p>
          </header>

          {loading && showLoader && (
            <div style={{ background: '#fff', border: '1px solid #d5d9d3', borderRadius: 6 }}>
              <SummaryLoader />
            </div>
          )}

          {!loading && error && (
            <div className="bg-surface border border-rule rounded-[6px] p-6" style={{ textAlign: 'center' }}>
              <p className="m-0 font-semibold text-signal" style={{ marginBottom: 4 }}>
                We couldn&apos;t write this summary.
              </p>
              <p className="m-0 text-[15px] text-ink-2" style={{ marginBottom: meeting ? 16 : 0 }}>
                {error}
              </p>
              {meeting && (
                <div className="flex flex-wrap justify-center gap-3" style={{ marginBottom: errorPermanent ? 0 : 16 }}>
                  {meeting.agendaUrl && (
                    <a href={meeting.agendaUrl} target="_blank" rel="noopener noreferrer" className="text-[14px] font-medium">Agenda</a>
                  )}
                  {meeting.minutesUrl && (
                    <a href={meeting.minutesUrl} target="_blank" rel="noopener noreferrer" className="text-[14px] font-medium">Minutes</a>
                  )}
                  {meeting.directorLetterUrl && (
                    <a href={meeting.directorLetterUrl} target="_blank" rel="noopener noreferrer" className="text-[14px] font-medium">Director&apos;s letter</a>
                  )}
                </div>
              )}
              {!errorPermanent && (
                <button
                  type="button"
                  onClick={() => { setError(''); setErrorPermanent(false); setRetryCount((c) => c + 1) }}
                  className="h-10 px-5 font-semibold text-[15px] rounded cursor-pointer"
                  style={{ background: '#1E4D36', color: '#fff', border: 'none', fontFamily: 'inherit' }}
                >
                  Try again
                </button>
              )}
            </div>
          )}

          {!loading && !error && summary && (
            <>
              {/* At a glance */}
              {summary.key_figures.length > 0 && (
                <section aria-labelledby="glance-h" className="flex flex-col gap-4">
                  <h2
                    id="glance-h"
                    className="m-0 font-mono text-[12px] font-medium tracking-[0.08em] uppercase text-muted"
                  >
                    At a glance
                  </h2>
                  <dl
                    className="m-0 grid gap-px border border-rule rounded-[6px] overflow-hidden"
                    style={{
                      gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))',
                      background: '#D5D9D3',
                    }}
                  >
                    {summary.key_figures.map((kf) => (
                      <div key={kf.label} className="bg-surface px-5 py-[18px] flex flex-col gap-1 min-w-0">
                        <dt className="text-[13px] text-muted leading-snug">{kf.label}</dt>
                        <dd
                          className="m-0 font-display font-semibold leading-tight"
                          style={{ fontSize: 'clamp(17px, 2.5vw, 22px)', overflowWrap: 'break-word', wordBreak: 'break-word' }}
                        >
                          {kf.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              {/* Votes (minutes source: extracted data) */}
              {source === 'minutes' && meeting?.minutesUrl && (
                <VotesSection
                  extraction={extraction}
                  roster={roster}
                  loading={extractionLoading}
                  slug={slug}
                  board={board}
                  boardType={boardType}
                  meeting={meeting}
                />
              )}

              {/* Decisions (non-minutes source: AI decisions) */}
              {source !== 'minutes' && summary.decisions.length > 0 && (
                <section aria-labelledby="decisions-h" className="flex flex-col gap-4">
                  <h2
                    id="decisions-h"
                    className="m-0 font-display font-semibold text-[28px] tracking-[-0.01em]"
                  >
                    Decisions
                  </h2>
                  <ol className="list-none m-0 p-0 flex flex-col" style={{ borderTop: '1px solid #15201B' }}>
                    {summary.decisions.map((d, i) => (
                      <li
                        key={i}
                        className="flex flex-wrap gap-2 py-[18px] border-b border-rule"
                        style={{ columnGap: '20px' }}
                      >
                        <span
                          className="w-[92px] font-mono text-[12px] tracking-[0.06em] uppercase pt-1"
                          style={{ flexShrink: 0, color: statusColor(d.status) }}
                        >
                          {d.status}
                        </span>
                        <div className="flex-[1_1_360px] min-w-0 flex flex-col gap-1">
                          <p className="m-0 text-[17px] leading-[1.5] font-semibold">{d.motion}</p>
                          {d.notes && (
                            <p className="m-0 text-[15px] leading-[1.55] text-ink-2">{d.notes}</p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* Narrative sections */}
              {summary.sections.length > 0 && (
                <div className="flex flex-col gap-8 text-[18px] leading-[1.65]" style={{ maxWidth: '680px' }}>
                  {summary.sections.map((s) => (
                    <div key={s.heading} className="flex flex-col gap-2.5">
                      <h2 className="m-0 font-display font-semibold text-[24px]">{s.heading}</h2>
                      <p className="m-0">{s.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Article footer */}
          {!loading && (
            <footer className="flex flex-wrap justify-between gap-4 pt-6 border-t border-rule text-[15px]">
              <span className="flex gap-6 font-medium">
                {nextMeeting && (
                  <Link href={`/village/${slug}/${board}/${nextMeeting.parsedDate}?source=${source}`}>
                    ← {formatShortDate(nextMeeting.parsedDate)}
                  </Link>
                )}
                {prevMeeting && (
                  <Link href={`/village/${slug}/${board}/${prevMeeting.parsedDate}?source=${source}`}>
                    {formatShortDate(prevMeeting.parsedDate)} →
                  </Link>
                )}
              </span>
            </footer>
          )}
        </article>

        {/* ── Sidebar ── */}
        <aside
          aria-label="About this meeting"
          className="flex-[1_1_260px] min-w-0 flex flex-col gap-7"
          style={{ maxWidth: '320px' }}
        >
          {/* Official documents */}
          {meeting && (
            <div className="flex flex-col gap-3 bg-surface border border-rule rounded-[6px] p-6">
              <h2 className="m-0 font-mono text-[12px] font-medium tracking-[0.08em] uppercase text-muted">
                Official documents
              </h2>
              <ul className="list-none m-0 p-0 flex flex-col text-[16px] font-medium">
                {meeting.minutesUrl && (
                  <li className="border-b border-rule-soft">
                    <a
                      href={meeting.minutesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex justify-between items-center py-3 no-underline"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                    >
                      Minutes
                      <ExternalLinkIcon />
                    </a>
                  </li>
                )}
                {meeting.agendaUrl && (
                  <li className="border-b border-rule-soft">
                    <a
                      href={meeting.agendaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex justify-between items-center py-3 no-underline"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                    >
                      Agenda
                      <ExternalLinkIcon />
                    </a>
                  </li>
                )}
                {meeting.videoUrl && (
                  <li className="border-b border-rule-soft">
                    <a
                      href={meeting.videoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex justify-between items-center py-3 no-underline"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                    >
                      Video recording
                      <ExternalLinkIcon />
                    </a>
                  </li>
                )}
                {meeting.directorLetterUrl && (
                  <li>
                    <a
                      href={meeting.directorLetterUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex justify-between items-center py-3 no-underline"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                    >
                      Director&apos;s letter
                      <ExternalLinkIcon />
                    </a>
                  </li>
                )}
              </ul>
            </div>
          )}

          {/* Other summaries */}
          {availableSources.length > 1 && (
            <div className="flex flex-col gap-3">
              <h2 className="m-0 font-mono text-[12px] font-medium tracking-[0.08em] uppercase text-muted">
                Other summaries
              </h2>
              <div role="tablist" aria-label="Summary source" className="flex flex-col gap-1.5">
                {availableSources.map((s) => (
                  <Link
                    key={s.key}
                    href={`/village/${slug}/${board}/${date}?source=${s.key}`}
                    aria-current={source === s.key ? 'page' : undefined}
                    className="py-3 px-3.5 font-medium text-[15px] no-underline rounded"
                    style={{
                      textDecoration: 'none',
                      background: source === s.key ? '#1E4D36' : 'transparent',
                      color: source === s.key ? '#FFFFFF' : 'inherit',
                      border: source === s.key ? 'none' : '1px solid #D5D9D3',
                      fontWeight: source === s.key ? 600 : 500,
                    }}
                  >
                    {s.label}
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Copy link */}
          <div className="flex flex-col gap-2.5">
            <h2 className="m-0 font-mono text-[12px] font-medium tracking-[0.08em] uppercase text-muted">
              Share
            </h2>
            <CopyLinkButton />
          </div>
        </aside>
      </div>

    </div>
  )
}

function ExternalLinkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17L17 7M9 7h8v8" />
    </svg>
  )
}

function CopyLinkButton() {
  const [copied, setCopied] = useState(false)

  function handleCopy() {
    navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="h-11 px-4 flex items-center justify-center gap-2 text-[15px] font-semibold text-accent rounded cursor-pointer"
      style={{
        fontFamily: 'inherit',
        background: 'transparent',
        border: '1.5px solid #A9B1AB',
      }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
        <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
      </svg>
      {copied ? 'Copied!' : 'Copy link'}
    </button>
  )
}

export default function SummaryPage({
  params,
}: {
  params: Promise<{ slug: string; board: string; date: string }>
}) {
  return (
    <Suspense>
      <SummaryPageInner params={params} />
    </Suspense>
  )
}
