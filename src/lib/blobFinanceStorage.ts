import { put, head } from '@vercel/blob'
import type { FinancialSnapshot } from '@/types'

function blobPath(village: string, board: string, date: string) {
  return `finances/${village}/${board}/${date}.json`
}

export async function getBlobFinances(
  village: string,
  board: string,
  date: string
): Promise<FinancialSnapshot | null> {
  try {
    const blob = await head(blobPath(village, board, date))
    const res = await fetch(blob.url, {
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
      cache: 'no-store',
    })
    if (!res.ok) return null
    return (await res.json()) as FinancialSnapshot
  } catch {
    return null
  }
}

export async function saveBlobFinances(
  village: string,
  board: string,
  date: string,
  data: FinancialSnapshot
): Promise<void> {
  await put(blobPath(village, board, date), JSON.stringify(data), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  })
}
