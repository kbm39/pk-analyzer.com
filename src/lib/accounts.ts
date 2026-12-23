// Which account (card or ledger) a statement belongs to.

export const ACCOUNT_OPTIONS = ['Amex Blue Business Cash', 'Amex Platinum', 'Amex Hilton Honors', 'Amex Bonvoy Bevy', 'Citibank', 'Quicken ledger']
export const UNASSIGNED = 'Unassigned'

/** Maps an issuer name as written on a statement to a short account label. */
export function normalizeAccount(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim()
  if (!value) return null
  const lower = value.toLowerCase()
  // Card names as Quicken and statements write them, mapped to the labels used in the analyzer.
  if (/hilton/.test(lower)) return 'Amex Hilton Honors'
  if (/bevy|bonvoy/.test(lower)) return 'Amex Bonvoy Bevy'
  if (/blue business|business cash/.test(lower)) return 'Amex Blue Business Cash'
  if (/platinum/.test(lower) && /amex|american express|platinum card/.test(lower)) return 'Amex Platinum'
  if (/american express|\bamex\b/.test(lower)) return 'Amex'
  if (/\bciti(bank|group|cards)?\b|citi®|aadvantage/.test(lower)) return 'Citibank'
  if (/quicken/.test(lower)) return 'Quicken ledger'
  return value.replace(/[®™]/g, '').replace(/\s+/g, ' ').trim()
}

const MONTHS = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d/i

/**
 * A rough "naming style" for a statement file, so a new file can inherit the
 * account of earlier files named the same way:
 *   "2026-05-12.pdf", "2026-01-12-2.pdf"  -> "dated:pdf"
 *   "May 22-4.pdf", "October 22.pdf"      -> "month:pdf"
 */
export function fileNameStyle(fileName: string | null | undefined): string | null {
  const name = (fileName ?? '').trim().toLowerCase()
  if (!name) return null
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  if (/^\d{4}-\d{2}-\d{2}/.test(name)) return `dated:${ext}`
  if (MONTHS.test(name)) return `month:${ext}`
  return null
}

/**
 * Best guess at a statement's account, in this order:
 *   1. the issuer the PDF reader found on the statement
 *   2. issuer names in the transaction descriptions
 *   3. Quicken file types (.qif, or a .csv/.tsv export)
 *   4. earlier files with the same naming style
 */
export function guessAccount(
  fileName: string,
  rows: Array<{ description: string; account?: string }>,
  known: Array<{ source?: string | null; account?: string | null }>,
): string | null {
  const fromReader = rows.map((row) => normalizeAccount(row.account)).find(Boolean)
  if (fromReader) return fromReader

  const text = rows.map((row) => row.description).join(' ').toLowerCase()
  if (/american express|\bamex\b/.test(text)) return 'Amex'
  if (/\bcitibank\b|\bciti flex\b|\bciti\b/.test(text)) return 'Citibank'

  const lower = fileName.toLowerCase()
  if (lower.endsWith('.qif') || /quicken/.test(lower)) return 'Quicken ledger'
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return 'Quicken ledger'

  const style = fileNameStyle(fileName)
  if (style) {
    const counts = new Map<string, number>()
    for (const item of known) {
      if (!item.account || item.account === UNASSIGNED) continue
      if (fileNameStyle(item.source) !== style) continue
      counts.set(item.account, (counts.get(item.account) ?? 0) + 1)
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
    if (best) return best[0]
  }

  return null
}
