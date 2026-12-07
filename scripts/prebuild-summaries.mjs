/**
 * Pre-generate and cache AI summaries for all villages and boards.
 * Run with: node scripts/prebuild-summaries.mjs
 */

const BASE_URL = 'https://villagehallrecord.org'

const VILLAGES = ['elmwood-park-il', 'riverside-il']

// Safety cap: max new (non-cached) Anthropic API calls per run.
// Override: MAX_AI_CALLS=400 node scripts/prebuild-summaries.mjs
const MAX_AI_CALLS = parseInt(process.env.MAX_AI_CALLS ?? '100', 10)
let newApiCalls = 0

async function fetchMeetings(village, board) {
  const url =
    board === 'library'
      ? `${BASE_URL}/api/meetings?village=${village}`
      : board === 'village'
        ? `${BASE_URL}/api/village-meetings?village=${village}`
        : `${BASE_URL}/api/school-meetings?village=${village}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch ${village}/${board} meetings: ${res.status}`)
  return res.json()
}

async function generateSummary(pdfUrl, docType, boardType, village, board, date) {
  const res = await fetch(`${BASE_URL}/api/summarize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pdfUrl, docType, boardType, structured: true, village, board, date }),
  })
  const data = await res.json()
  if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

function boardSlug(boardType) {
  return boardType === 'library' ? 'library-board'
    : boardType === 'village' ? 'village-board'
    : 'school-board'
}

async function isVotesCached(village, board, date) {
  const res = await fetch(`${BASE_URL}/api/votes?village=${village}&board=${board}&date=${date}`)
  return res.ok
}

async function extractVotes(village, board, meeting) {
  const res = await fetch(`${BASE_URL}/api/votes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      minutesUrl: meeting.minutesUrl,
      meetingDate: meeting.parsedDate,
      meetingDateLabel: meeting.date,
      village,
      board,
    }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

async function run() {
  const currentYear = new Date().getFullYear()
  console.log(`Fetching meetings for year ${currentYear}...\n`)

  const sources = [
    { key: 'agenda',   urlField: 'agendaUrl',        label: 'agenda' },
    { key: 'minutes',  urlField: 'minutesUrl',        label: 'minutes' },
    { key: 'director', urlField: 'directorLetterUrl', label: "director's letter" },
  ]

  let done = 0
  let skipped = 0
  let failed = 0

  for (const village of VILLAGES) {
    console.log(`── ${village} ──`)

    let library = [], village_meetings = [], school = []
    try {
      ;[library, village_meetings, school] = await Promise.all([
        fetchMeetings(village, 'library'),
        fetchMeetings(village, 'village'),
        fetchMeetings(village, 'school'),
      ])
    } catch (err) {
      console.error(`  Failed to fetch meetings for ${village}:`, err.message)
      continue
    }

    const meetings = [
      ...library.filter(m => m.year === currentYear).map(m => ({ ...m, boardType: 'library' })),
      ...village_meetings.filter(m => m.year === currentYear).map(m => ({ ...m, boardType: 'village' })),
      ...school.filter(m => m.year === currentYear).map(m => ({ ...m, boardType: 'school' })),
    ]

    console.log(`  ${meetings.length} meetings in ${currentYear}`)

    for (const meeting of meetings) {
      for (const source of sources) {
        const url = meeting[source.urlField]
        if (!url) continue

        const label = `${meeting.boardType} / ${meeting.parsedDate} / ${source.label}`
        process.stdout.write(`  ${label}... `)

        try {
          if (newApiCalls >= MAX_AI_CALLS) {
            console.error(`\n[COST GUARD] Reached limit of ${MAX_AI_CALLS} new API calls. Stopping.`)
            console.error(`  To run more, set: MAX_AI_CALLS=${MAX_AI_CALLS + 100} node scripts/prebuild-summaries.mjs`)
            process.exit(1)
          }
          const result = await generateSummary(url, source.key, meeting.boardType, village, boardSlug(meeting.boardType), meeting.parsedDate)
          if (result.fromCache) {
            console.log('already cached')
            skipped++
          } else {
            newApiCalls++
            if (result.cacheError) {
              console.log(`generated but cache FAILED: ${result.cacheError}`)
            } else {
              console.log('generated + cached ✓')
            }
            done++
          }
        } catch (err) {
          console.log(`FAILED: ${err.message}`)
          failed++
        }
      }
    }

    // Extract roll-call votes for meetings with minutes
    const withMinutes = meetings.filter(m => m.minutesUrl)
    if (withMinutes.length > 0) {
      console.log(`  Extracting votes for ${withMinutes.length} meetings with minutes...`)
      let vDone = 0, vSkipped = 0, vFailed = 0
      for (const meeting of withMinutes) {
        const slug = boardSlug(meeting.boardType)
        const label = `${meeting.boardType} / ${meeting.parsedDate}`
        process.stdout.write(`  votes ${label}... `)
        try {
          if (newApiCalls >= MAX_AI_CALLS) {
            console.error(`\n[COST GUARD] Reached limit of ${MAX_AI_CALLS} new API calls. Stopping.`)
            console.error(`  To run more, set: MAX_AI_CALLS=${MAX_AI_CALLS + 100} node scripts/prebuild-summaries.mjs`)
            process.exit(1)
          }
          const cached = await isVotesCached(village, slug, meeting.parsedDate)
          if (cached) {
            console.log('already cached')
            vSkipped++
          } else {
            newApiCalls++
            await extractVotes(village, slug, meeting)
            console.log('extracted + cached ✓')
            vDone++
          }
        } catch (err) {
          console.log(`FAILED: ${err.message}`)
          vFailed++
        }
      }
      console.log(`  Votes — extracted: ${vDone}, already cached: ${vSkipped}, failed: ${vFailed}`)
    }

    console.log()
  }

  console.log(`Done. Generated: ${done}, Already cached: ${skipped}, Failed: ${failed}`)
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
