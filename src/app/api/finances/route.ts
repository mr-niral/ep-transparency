import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import type { FinancialSnapshot } from '@/types'
import { getBlobFinances, saveBlobFinances } from '@/lib/blobFinanceStorage'
import { ANTHROPIC_MODEL } from '@/lib/aiConfig'

const client = new Anthropic()

// Static instructions — in system so the same content can be prompt-cached across calls
const FINANCES_SYSTEM = `You are extracting structured financial data from public library board meeting minutes.

Return ONLY a valid JSON object — no markdown, no explanation, no surrounding text. The JSON must match this exact schema:

{
  "meetingDate": "YYYY-MM-DD",
  "meetingDateLabel": "Month DD, YYYY",
  "cashBalances": {
    "generalFund": number or null,
    "buildingFund": number or null,
    "giftFund": number or null,
    "reserveAccount": number or null,
    "total": number or null
  },
  "ytdExpenditures": number or null,
  "fiscalYear": "YYYY-YY" or null,
  "notableItems": [
    {
      "amount": number,
      "description": "string describing the item",
      "type": "grant" | "purchase" | "advance" | "donation" | "other"
    }
  ]
}

Rules:
- Look for a treasurer's report or financial report section.
- Extract cash balances for: General Fund (Checking), Building Fund, Gift Fund, Reserve Account, and Total Cash on Hand.
- All dollar amounts should be numbers (no $ signs, no commas). E.g. "$210,480.00" → 210480.
- For ytdExpenditures, look for "YTD Expenditures", "Expenditures to Date", or similar. Extract the number.
- For fiscalYear, look for the fiscal year period (e.g. "FY 2026-27") and return it as "2026-27". Return null if not found.
- For notableItems, include significant one-time dollar amounts mentioned: grants received, intergovernmental advances, large purchases, donations, etc. Only include items with a specific dollar amount explicitly stated.
- Use type "grant" for grants and per capita payments, "advance" for intergovernmental advances or loans, "purchase" for equipment or capital purchases, "donation" for donations, "other" for anything else.
- If a field is not found in the document, use null (for numbers/strings) or [] (for arrays).
- Do not invent or guess any data.`

export async function POST(req: NextRequest) {
  const {
    minutesUrl,
    meetingDate,
    meetingDateLabel,
    village = 'elmwood-park-il',
    board = 'library-board',
  } = await req.json()

  if (!minutesUrl || typeof minutesUrl !== 'string') {
    return NextResponse.json({ error: 'Missing minutesUrl' }, { status: 400 })
  }
  if (!meetingDate || !meetingDateLabel) {
    return NextResponse.json({ error: 'Missing meetingDate or meetingDateLabel' }, { status: 400 })
  }

  // Check server-side blob cache before calling Anthropic
  const cached = await getBlobFinances(village, board, meetingDate)
  if (cached) {
    return NextResponse.json({ ...cached, fromCache: true })
  }

  // Fetch the PDF
  let pdfBuffer: Buffer
  try {
    const res = await fetch(minutesUrl, { headers: { 'User-Agent': 'ep-transparency/1.0' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    pdfBuffer = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    console.error('Failed to fetch PDF:', err)
    return NextResponse.json(
      { error: 'Could not retrieve the minutes PDF. It may no longer be available.' },
      { status: 502 }
    )
  }

  const base64Pdf = pdfBuffer.toString('base64')

  try {
    const message = await client.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: 2048,
      system: [{ type: 'text' as const, text: FINANCES_SYSTEM, cache_control: { type: 'ephemeral' } }],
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
              text: `Set "meetingDate" to "${meetingDate}" and "meetingDateLabel" to "${meetingDateLabel}" in your JSON output.`,
            },
          ],
        },
      ],
    })

    console.log(`[ai] route=finances model=${ANTHROPIC_MODEL} in=${message.usage.input_tokens} out=${message.usage.output_tokens} village=${village} board=${board} date=${meetingDate}`)

    const raw = message.content[0].type === 'text' ? message.content[0].text : ''

    let parsed: FinancialSnapshot
    try {
      parsed = JSON.parse(raw)
    } catch {
      console.error('Claude returned non-JSON:', raw)
      return NextResponse.json(
        { error: 'Claude returned malformed data. Please try again.' },
        { status: 500 }
      )
    }

    if (!parsed.cashBalances || !Array.isArray(parsed.notableItems)) {
      return NextResponse.json(
        { error: 'Claude response missing required fields.' },
        { status: 500 }
      )
    }

    // Save to blob so subsequent requests (from any user) are served from cache
    try {
      await saveBlobFinances(village, board, meetingDate, parsed)
    } catch (e) {
      console.error('[finances] failed to write blob cache:', e)
    }

    return NextResponse.json(parsed)
  } catch (err) {
    console.error('Claude API error:', err)
    return NextResponse.json(
      { error: 'Could not extract financial data. Please try again.' },
      { status: 500 }
    )
  }
}
