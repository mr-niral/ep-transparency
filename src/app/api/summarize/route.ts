import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import * as cheerio from 'cheerio'
import { put, head } from '@vercel/blob'
import { ANTHROPIC_MODEL } from '@/lib/aiConfig'

export const maxDuration = 60

const client = new Anthropic()

// Bump this when the prompt or schema changes to invalidate old cached summaries.
const PROMPT_VERSION = 2

const UNPUBLISHED_PHRASES = [
  'not currently published',
  'not been published',
  'please try again later',
  'contact the publisher',
]

// ── Tool definition for structured output ───────────────────────────────────
// Using tool use guarantees the API returns structurally valid JSON — no
// markdown fences, no truncated output, no need for client-side regex cleanup.

const SUMMARY_TOOL: Anthropic.Tool = {
  name: 'summarize',
  description: 'Generate a structured summary of a government meeting document.',
  input_schema: {
    type: 'object' as const,
    properties: {
      key_figures: {
        type: 'array',
        description: '2–4 notable numbers, dollar amounts, or counts from the document.',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['label', 'value'],
        },
      },
      decisions: {
        type: 'array',
        description:
          'Every formal motion or vote in the document. For agendas, list items scheduled for consideration — do not use "approved" or "failed" for agenda items. For minutes, record the actual vote outcome.',
        items: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['approved', 'failed', 'tabled', 'scheduled'],
            },
            motion: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['status', 'motion'],
        },
      },
      sections: {
        type: 'array',
        description: '3–6 short narrative paragraphs covering the main topics.',
        items: {
          type: 'object',
          properties: {
            heading: { type: 'string' },
            body: { type: 'string' },
          },
          required: ['heading', 'body'],
        },
      },
    },
    required: ['key_figures', 'decisions', 'sections'],
  },
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isGranicusViewerUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      parsed.hostname.includes('granicus.com') &&
      (parsed.pathname.includes('AgendaViewer') || parsed.pathname.includes('MinutesViewer'))
    )
  } catch {
    return false
  }
}

function isBoardBookViewerUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      parsed.hostname.includes('boardbook.org') &&
      (parsed.pathname.includes('/Public/Agenda/') || parsed.pathname.includes('/Public/Minutes/'))
    )
  } catch {
    return false
  }
}

function extractBoardBookText(html: string): string {
  const $ = cheerio.load(html)
  $('script, style, noscript, head, nav, header, footer').remove()
  const main = $('#AgendaContainer, #MinutesContainer, .agenda-content, main, #mainContent')
  return (main.length ? main : $('body')).text().replace(/\s+/g, ' ').trim()
}

function extractBoardBookDocumentId(html: string): string | null {
  const match = html.match(/id="NewDocumentViewerDocumentID"[^>]*value="(\d+)"/)
  return match ? match[1] : null
}

function extractGranicusText(html: string): string {
  const $ = cheerio.load(html)
  $('script, style, noscript, head').remove()
  return $('body').text().replace(/\s+/g, ' ').trim()
}

interface StructuredSummary {
  key_figures: { label: string; value: string }[]
  decisions: { status: string; motion: string; notes?: string }[]
  sections: { heading: string; body: string }[]
}

function isValidSummary(obj: unknown): obj is StructuredSummary {
  if (!obj || typeof obj !== 'object') return false
  const s = obj as Record<string, unknown>
  return Array.isArray(s.key_figures) && Array.isArray(s.decisions) && Array.isArray(s.sections)
}

// ── Blob cache ───────────────────────────────────────────────────────────────

function blobCachePath(village: string, board: string, date: string, docType: string): string {
  return `summaries/${village}/${board}/${date}/${docType}-v${PROMPT_VERSION}.json`
}

async function readBlobCache(cachePath: string): Promise<{ summary: string } | null> {
  try {
    const blob = await head(cachePath)
    const res = await fetch(blob.url, { cache: 'no-store' })
    if (!res.ok) return null
    return await res.json() as { summary: string }
  } catch {
    return null
  }
}

async function writeBlobCache(cachePath: string, summary: StructuredSummary): Promise<void> {
  try {
    await put(cachePath, JSON.stringify({ summary: JSON.stringify(summary) }), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    })
  } catch (e) {
    console.error('[summarize] failed to write blob cache:', e)
  }
}

// ── In-process deduplication ─────────────────────────────────────────────────
// Concurrent requests on the same serverless instance share one generation.

const inFlight = new Map<string, Promise<StructuredSummary>>()

// ── Tool use helper ───────────────────────────────────────────────────────────

function extractToolResult(message: Anthropic.Message): StructuredSummary | null {
  const toolUse = message.content.find((c) => c.type === 'tool_use')
  if (!toolUse || toolUse.type !== 'tool_use') return null
  const input = toolUse.input
  return isValidSummary(input) ? input : null
}

async function callWithTool(messages: Anthropic.MessageParam[]): Promise<StructuredSummary> {
  const message = await client.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 4096,
    tools: [SUMMARY_TOOL],
    tool_choice: { type: 'tool', name: 'summarize' },
    messages,
  })
  console.log(
    `[ai] route=summarize model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens}`,
  )
  const result = extractToolResult(message)
  if (!result) throw new Error('Tool use returned no valid structured summary')
  return result
}

async function callWithToolAndRetry(messages: Anthropic.MessageParam[]): Promise<StructuredSummary> {
  try {
    return await callWithTool(messages)
  } catch (err) {
    console.error('[summarize] First attempt failed, retrying once:', err)
    return await callWithTool(messages)
  }
}

// ── Main handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const { pdfUrl, docType, boardType, structured, village, board, date } = await req.json()

  if (!pdfUrl || typeof pdfUrl !== 'string') {
    return NextResponse.json({ error: 'Missing pdfUrl' }, { status: 400 })
  }

  // Only the structured path is supported now; non-structured calls fall through
  // unchanged for backwards compatibility.
  if (!structured) {
    return NextResponse.json({ error: 'Only structured summaries are supported.' }, { status: 400 })
  }

  const cachePath =
    village && board && date && docType
      ? blobCachePath(village, board, date, docType)
      : null

  // Serve from blob cache if available
  if (cachePath) {
    const cached = await readBlobCache(cachePath)
    if (cached) {
      console.log(`[summarize] cache hit: ${cachePath}`)
      return NextResponse.json({ ...cached, fromCache: true })
    }
  }

  const boardLabel =
    boardType === 'village'
      ? 'village board'
      : boardType === 'school'
        ? 'school board'
        : 'public library board'

  const typeLabel =
    docType === 'agenda'
      ? 'meeting agenda (what is planned — nothing has been voted on yet)'
      : docType === 'director'
        ? "director's letter"
        : 'meeting minutes (record of what was discussed and decided)'

  const userInstruction = `This is a ${boardLabel} ${typeLabel}. Use the summarize tool.`

  // ── Generation function (shared by dedup) ────────────────────────────────

  async function generate(): Promise<StructuredSummary> {
    // ── Granicus viewer ──────────────────────────────────────────────────────
    if (isGranicusViewerUrl(pdfUrl)) {
      const res = await fetch(pdfUrl, { headers: { 'User-Agent': 'ep-transparency/1.0' } })
      if (!res.ok) throw new Error(`Granicus HTTP ${res.status}`)
      const text = extractGranicusText(await res.text())
      const lower = text.toLowerCase()
      if (!text || text.length < 200 || UNPUBLISHED_PHRASES.some((p) => lower.includes(p))) {
        throw Object.assign(new Error('Document not published'), { status: 404 })
      }
      console.log(`[summarize] Granicus text length: ${text.length}`)
      return callWithToolAndRetry([
        { role: 'user', content: `${userInstruction}\n\n---\n\n${text.slice(0, 12000)}` },
      ])
    }

    // ── BoardBook viewer ─────────────────────────────────────────────────────
    if (isBoardBookViewerUrl(pdfUrl)) {
      const res = await fetch(pdfUrl, { headers: { 'User-Agent': 'village-hall-record/1.0' } })
      if (!res.ok) throw new Error(`BoardBook HTTP ${res.status}`)
      const html = await res.text()
      const text = extractBoardBookText(html)
      console.log(`[summarize] BoardBook text length: ${text.length}`)

      if (text.length < 200) {
        // Minutes are in a PDF viewer — extract via direct PDF URL
        const docId = extractBoardBookDocumentId(html)
        if (!docId) throw Object.assign(new Error('Document not published'), { status: 404 })
        const orgMatch = new URL(pdfUrl).pathname.match(/\/(\d+)(?:\/|$)/)
        const orgId = orgMatch ? orgMatch[1] : ''
        const directPdfUrl = `https://meetings.boardbook.org/Documents/DownloadPDF/${docId}?org=${orgId}`
        const pdfRes = await fetch(directPdfUrl, { headers: { 'User-Agent': 'village-hall-record/1.0' } })
        if (!pdfRes.ok) throw new Error(`BoardBook PDF HTTP ${pdfRes.status}`)
        const pdfBuf = Buffer.from(await pdfRes.arrayBuffer())
        return callWithToolAndRetry([{
          role: 'user',
          content: [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBuf.toString('base64') }, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: userInstruction },
          ],
        }])
      }

      return callWithToolAndRetry([
        { role: 'user', content: `${userInstruction}\n\n---\n\n${text.slice(0, 12000)}` },
      ])
    }

    // ── PDF path ─────────────────────────────────────────────────────────────
    console.log(`[summarize] fetching PDF: ${pdfUrl}`)
    const res = await fetch(pdfUrl, { headers: { 'User-Agent': 'ep-transparency/1.0' } })
    if (!res.ok) {
      if (res.status === 403) {
        throw Object.assign(new Error('Document not accessible (403)'), { accessDenied: true })
      }
      throw new Error(`PDF HTTP ${res.status}`)
    }
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('pdf') && !contentType.includes('octet-stream')) {
      throw new Error(`Unexpected content-type: ${contentType}`)
    }
    const pdfBuffer = Buffer.from(await res.arrayBuffer())
    return callWithToolAndRetry([{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBuffer.toString('base64') }, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: userInstruction },
      ],
    }])
  }

  // ── Dedup + run ──────────────────────────────────────────────────────────

  const key = cachePath ?? pdfUrl
  let promise = inFlight.get(key)
  if (!promise) {
    promise = generate().finally(() => inFlight.delete(key))
    inFlight.set(key, promise)
  }

  let summary: StructuredSummary
  type StatusError = Error & { status?: number; accessDenied?: boolean }
  try {
    summary = await promise
  } catch (err) {
    const e = err as StatusError
    if (e.status === 404) {
      return NextResponse.json({ error: 'This document has not been published yet.' }, { status: 404 })
    }
    if (e.accessDenied) {
      return NextResponse.json(
        { error: 'The source website blocks automated access to this document.' },
        { status: 403 },
      )
    }
    console.error('[summarize] generation failed:', err)
    return NextResponse.json(
      { error: 'Could not generate summary. Please try again.' },
      { status: 500 },
    )
  }

  // Save only valid summaries to blob
  if (cachePath) {
    await writeBlobCache(cachePath, summary)
  }

  return NextResponse.json({ summary: JSON.stringify(summary) })
}
