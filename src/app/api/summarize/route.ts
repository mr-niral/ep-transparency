import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import * as cheerio from 'cheerio'
import { put, head } from '@vercel/blob'
import { ANTHROPIC_MODEL } from '@/lib/aiConfig'

export const maxDuration = 60

const client = new Anthropic()

const UNPUBLISHED_PHRASES = [
  'not currently published',
  'not been published',
  'please try again later',
  'contact the publisher',
]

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
  // BoardBook renders agenda/minutes as structured HTML — grab the main content area
  const main = $('#AgendaContainer, #MinutesContainer, .agenda-content, main, #mainContent')
  const text = (main.length ? main : $('body')).text().replace(/\s+/g, ' ').trim()
  return text
}

function extractBoardBookDocumentId(html: string): string | null {
  // Minutes are served as a PDF viewer — the document ID is in a hidden input
  const match = html.match(/id="NewDocumentViewerDocumentID"[^>]*value="(\d+)"/)
  return match ? match[1] : null
}

function extractGranicusText(html: string): string {
  const $ = cheerio.load(html)
  $('script, style, noscript, head').remove()
  return $('body').text().replace(/\s+/g, ' ').trim()
}

function extractJsonFromText(text: string): string {
  // Strip markdown code fences
  let s = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  // Extract just the outermost JSON object in case there's surrounding prose
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start !== -1 && end > start) s = s.slice(start, end + 1)
  return s
}

const STRUCTURED_PROMPT = `Respond with a single raw JSON object and nothing else — no markdown fences, no explanation, no text before or after the JSON. Use this exact shape:
{"key_figures":[{"label":"...","value":"..."}],"decisions":[{"status":"approved","motion":"...","notes":"..."}],"sections":[{"heading":"...","body":"..."}]}
Rules:
- key_figures: 2–4 items with notable numbers, dollar amounts, or counts from the document.
- decisions: every formal motion or vote, status must be exactly "approved", "failed", or "tabled".
- sections: 3–6 short narrative paragraphs covering the main topics.
- No preamble, no date restatement, no "Here is a summary" opener. Plain text only inside JSON string values.`

function blobCachePath(village: string, board: string, date: string, docType: string): string {
  return `summaries/${village}/${board}/${date}/${docType}.json`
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

async function writeBlobCache(cachePath: string, payload: { summary: string }): Promise<void> {
  try {
    await put(cachePath, JSON.stringify(payload), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    })
  } catch (e) {
    console.error('[summarize] failed to write blob cache:', e)
  }
}

export async function POST(req: NextRequest) {
  const { pdfUrl, docType, boardType, structured, village, board, date } = await req.json()

  if (!pdfUrl || typeof pdfUrl !== 'string') {
    return NextResponse.json({ error: 'Missing pdfUrl' }, { status: 400 })
  }

  // Check server-side blob cache before calling Anthropic
  const cachePath = village && board && date && docType
    ? blobCachePath(village, board, date, docType)
    : null

  if (cachePath) {
    const cached = await readBlobCache(cachePath)
    if (cached) return NextResponse.json({ ...cached, fromCache: true })
  }

  const boardLabel = boardType === 'village' ? 'village board' : boardType === 'school' ? 'school board' : 'public library board'
  const typeLabel =
    docType === 'agenda'
      ? 'meeting agenda'
      : docType === 'director'
        ? "director's letter"
        : 'meeting minutes'

  const prompt = structured
    ? `This is a ${boardLabel} ${typeLabel}.\n${STRUCTURED_PROMPT}`
    : `This is a ${boardLabel} ${typeLabel}. Please summarize it in plain, accessible English for a community member who wants to understand what was discussed or decided. Use bullet points for the key topics or decisions. Keep it under 300 words. Avoid jargon.`

  // Granicus viewer pages return HTML — extract text and send as plain text to Claude
  if (isGranicusViewerUrl(pdfUrl)) {
    let htmlText: string
    try {
      const res = await fetch(pdfUrl, {
        headers: { 'User-Agent': 'ep-transparency/1.0' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      htmlText = await res.text()
    } catch (err) {
      console.error('Failed to fetch Granicus page:', pdfUrl, err)
      return NextResponse.json(
        { error: 'Step 1 failed: could not retrieve the agenda page.' },
        { status: 502 }
      )
    }

    const text = extractGranicusText(htmlText)
    const lowerText = text.toLowerCase()

    console.log(`Granicus text length for ${pdfUrl}: ${text.length}`)

    if (
      !text ||
      text.length < 200 ||
      UNPUBLISHED_PHRASES.some((p) => lowerText.includes(p))
    ) {
      return NextResponse.json(
        { error: 'This document has not been published yet.' },
        { status: 404 }
      )
    }

    try {
      const message = await client.messages.create({
        model: ANTHROPIC_MODEL,
        max_tokens: structured ? 2048 : 1024,
        system: structured
          ? [{ type: 'text' as const, text: STRUCTURED_PROMPT, cache_control: { type: 'ephemeral' } }]
          : undefined,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: structured
                  ? `This is a ${boardLabel} ${typeLabel}.\n\n---\n\n${text.slice(0, 12000)}`
                  : `${prompt}\n\n---\n\n${text.slice(0, 12000)}`,
              },
            ],
          },
        ],
      })

      console.log(`[ai] route=summarize/granicus model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens}`)
      const raw = message.content[0].type === 'text' ? message.content[0].text : ''
      if (structured) console.log('[summarize] raw structured output:', raw.slice(0, 500))
      const summary = structured ? extractJsonFromText(raw) : raw
      if (cachePath) await writeBlobCache(cachePath, { summary })
      return NextResponse.json({ summary })
    } catch (err) {
      console.error('Claude API error (Granicus):', err)
      const msg = err instanceof Error ? err.message : String(err)
      return NextResponse.json(
        { error: `Step 2 failed: ${msg}` },
        { status: 500 }
      )
    }
  }

  // BoardBook viewer pages — extract HTML text and send to Claude
  if (isBoardBookViewerUrl(pdfUrl)) {
    let htmlText: string
    try {
      const res = await fetch(pdfUrl, {
        headers: { 'User-Agent': 'village-hall-record/1.0' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      htmlText = await res.text()
    } catch (err) {
      console.error('Failed to fetch BoardBook page:', pdfUrl, err)
      return NextResponse.json(
        { error: 'Could not retrieve the document.' },
        { status: 502 }
      )
    }

    const text = extractBoardBookText(htmlText)
    console.log(`BoardBook text length for ${pdfUrl}: ${text.length}`)

    // Minutes are rendered as a JS PDF viewer — text will be < 200. Pivot to the actual PDF.
    if (text.length < 200) {
      const docId = extractBoardBookDocumentId(htmlText)
      if (docId) {
        const orgMatch = new URL(pdfUrl).pathname.match(/\/(\d+)(?:\/|$)/)
        const orgId = orgMatch ? orgMatch[1] : ''
        const directPdfUrl = `https://meetings.boardbook.org/Documents/DownloadPDF/${docId}?org=${orgId}`
        console.log(`BoardBook PDF viewer detected — fetching PDF: ${directPdfUrl}`)
        let pdfBuf: Buffer
        try {
          const pdfRes = await fetch(directPdfUrl, { headers: { 'User-Agent': 'village-hall-record/1.0' } })
          if (!pdfRes.ok) throw new Error(`HTTP ${pdfRes.status}`)
          pdfBuf = Buffer.from(await pdfRes.arrayBuffer())
        } catch (err) {
          console.error('Failed to fetch BoardBook PDF:', directPdfUrl, err)
          return NextResponse.json({ error: 'Could not retrieve the document.' }, { status: 502 })
        }
        try {
          const message = await client.messages.create({
            model: ANTHROPIC_MODEL,
            max_tokens: structured ? 2048 : 1024,
            system: structured
              ? [{ type: 'text' as const, text: STRUCTURED_PROMPT, cache_control: { type: 'ephemeral' } }]
              : undefined,
            messages: [{
              role: 'user',
              content: [
                {
                  type: 'document',
                  source: { type: 'base64', media_type: 'application/pdf', data: pdfBuf.toString('base64') },
                  cache_control: { type: 'ephemeral' },
                },
                { type: 'text', text: structured ? `This is a ${boardLabel} ${typeLabel}.` : prompt },
              ],
            }],
          })
          console.log(`[ai] route=summarize/boardbook-pdf model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens}`)
          const raw = message.content[0].type === 'text' ? message.content[0].text : ''
          const summary = structured ? extractJsonFromText(raw) : raw
          if (cachePath) await writeBlobCache(cachePath, { summary })
          return NextResponse.json({ summary })
        } catch (err) {
          console.error('Claude API error (BoardBook PDF):', err)
          const msg = err instanceof Error ? err.message : String(err)
          return NextResponse.json({ error: `Summary failed: ${msg}` }, { status: 500 })
        }
      }
      return NextResponse.json(
        { error: 'This document does not appear to be published yet.' },
        { status: 404 }
      )
    }

    try {
      const message = await client.messages.create({
        model: ANTHROPIC_MODEL,
        max_tokens: structured ? 2048 : 1024,
        system: structured
          ? [{ type: 'text' as const, text: STRUCTURED_PROMPT, cache_control: { type: 'ephemeral' } }]
          : undefined,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: structured
              ? `This is a ${boardLabel} ${typeLabel}.\n\n---\n\n${text.slice(0, 12000)}`
              : `${prompt}\n\n---\n\n${text.slice(0, 12000)}` }],
          },
        ],
      })
      console.log(`[ai] route=summarize/boardbook-text model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens}`)
      const raw = message.content[0].type === 'text' ? message.content[0].text : ''
      const summary = structured ? extractJsonFromText(raw) : raw
      if (cachePath) await writeBlobCache(cachePath, { summary })
      return NextResponse.json({ summary })
    } catch (err) {
      console.error('Claude API error (BoardBook):', err)
      const msg = err instanceof Error ? err.message : String(err)
      return NextResponse.json({ error: `Summary failed: ${msg}` }, { status: 500 })
    }
  }

  // PDF path — fetch binary and send as base64 document to Claude
  let pdfBuffer: Buffer
  try {
    const res = await fetch(pdfUrl, {
      headers: { 'User-Agent': 'ep-transparency/1.0' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('pdf') && !contentType.includes('octet-stream')) {
      console.error('Unexpected content-type for PDF fetch:', contentType, pdfUrl)
      return NextResponse.json(
        { error: 'Could not retrieve the document. It may no longer be available.' },
        { status: 502 }
      )
    }
    pdfBuffer = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    console.error('Failed to fetch PDF:', err)
    return NextResponse.json(
      { error: 'Could not retrieve the document. It may no longer be available.' },
      { status: 502 }
    )
  }

  const base64Pdf = pdfBuffer.toString('base64')

  try {
    const message = await client.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: structured ? 2048 : 1024,
      system: structured
        ? [{ type: 'text' as const, text: STRUCTURED_PROMPT, cache_control: { type: 'ephemeral' } }]
        : undefined,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: base64Pdf,
              },
              cache_control: { type: 'ephemeral' },
            },
            {
              type: 'text',
              text: structured ? `This is a ${boardLabel} ${typeLabel}.` : prompt,
            },
          ],
        },
      ],
    })

    console.log(`[ai] route=summarize/pdf model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens}`)
    const raw = message.content[0].type === 'text' ? message.content[0].text : ''
    if (structured) console.log('[summarize] raw PDF structured output:', raw.slice(0, 500))
    const summary = structured ? extractJsonFromText(raw) : raw
    if (cachePath) await writeBlobCache(cachePath, { summary })
    return NextResponse.json({ summary })
  } catch (err) {
    console.error('Claude API error:', err)
    return NextResponse.json(
      { error: 'Could not generate summary. Please try again.' },
      { status: 500 }
    )
  }
}
