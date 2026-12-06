// Detects when an uploaded statement has already been loaded.
//
// Transactions are matched on date + amount only. Descriptions are left out on
// purpose: PDF statements can be read slightly differently each time (spacing,
// truncation, OCR noise), so the same statement can produce different
// description text on a second upload, while dates and amounts stay stable.

export const DUPLICATE_THRESHOLD = 0.8

export type IndexedTransaction = {
  id: string
  date: string
  amount: number
  source?: string | null
}

export type StatementRow = {
  date: string
  amount: number
}

export type StatementCheck = {
  /** How many of the statement's transactions are already loaded. */
  matched: number
  /** How many transactions the statement has. */
  total: number
  /** matched / total, from 0 to 1. */
  ratio: number
  /** Ids of the already-loaded transactions this statement matches (one per match). */
  matchedIds: string[]
  /** File names the matching transactions came from, when known. */
  previousSources: string[]
}

export function matchKey(date: string, amount: number | string): string {
  return `${date.trim()}|${Number(amount).toFixed(2)}`
}

export type TransactionIndex = Map<string, IndexedTransaction[]>

export function buildIndex(items: IndexedTransaction[]): TransactionIndex {
  const index: TransactionIndex = new Map()
  for (const item of items) addToIndex(index, item)
  return index
}

export function addToIndex(index: TransactionIndex, item: IndexedTransaction): void {
  const key = matchKey(item.date, item.amount)
  const bucket = index.get(key)
  if (bucket) bucket.push(item)
  else index.set(key, [item])
}

/**
 * Counts how many of a statement's transactions already exist in the index.
 * Matching is one-to-one: two identical $4.50 charges on the same day in the
 * statement need two saved $4.50 charges on that day to both count as matched.
 */
export function checkStatement(rows: StatementRow[], index: TransactionIndex): StatementCheck {
  const used = new Map<string, number>()
  const matchedIds: string[] = []
  const sources = new Set<string>()

  for (const row of rows) {
    const key = matchKey(row.date, row.amount)
    const bucket = index.get(key)
    if (!bucket) continue
    const position = used.get(key) ?? 0
    if (position >= bucket.length) continue
    const hit = bucket[position]
    used.set(key, position + 1)
    matchedIds.push(hit.id)
    if (hit.source) sources.add(hit.source)
  }

  const total = rows.length
  const matched = matchedIds.length
  return {
    matched,
    total,
    ratio: total === 0 ? 0 : matched / total,
    matchedIds,
    previousSources: [...sources],
  }
}

export function isDuplicate(check: StatementCheck): boolean {
  return check.total > 0 && check.ratio >= DUPLICATE_THRESHOLD
}

// ---------------------------------------------------------------------------
// Transaction-level matching, for files that overlap only partly with what is
// already loaded (for example a Quicken checkbook register that also contains
// credit card charges already loaded from the card statements).
//
// Two transactions match when they have the same amount (same sign, to the
// cent) and their dates are at most MATCH_WINDOW_DAYS apart: a register often
// records the purchase date while a card statement shows the posting date.
// Each saved transaction can match at most one new transaction. Among several
// candidates, the closest date wins, then the most similar description.

export const MATCH_WINDOW_DAYS = 3

export type SavedTransaction = {
  id: string
  date: string
  amount: number
  description: string
  source?: string | null
}

export type NewTransaction = {
  date: string
  amount: number
  description: string
}

export type TransactionMatch = {
  /** Index of the new transaction in the list passed in. */
  newIndex: number
  /** The already-loaded transaction it duplicates. */
  saved: SavedTransaction
  /** Days between the two dates (0 = same day). */
  dayGap: number
}

function dayNumber(date: string): number | null {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000)
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  )
}

function similarity(a: string, b: string): number {
  const wa = words(a)
  const wb = words(b)
  let shared = 0
  for (const w of wa) if (wb.has(w)) shared += 1
  return shared
}

export function findDuplicateTransactions(
  incoming: NewTransaction[],
  saved: SavedTransaction[],
  windowDays = MATCH_WINDOW_DAYS,
): TransactionMatch[] {
  const byAmount = new Map<string, Array<SavedTransaction & { day: number }>>()
  for (const item of saved) {
    const day = dayNumber(item.date)
    if (day === null) continue
    const key = Number(item.amount).toFixed(2)
    const bucket = byAmount.get(key)
    if (bucket) bucket.push({ ...item, day })
    else byAmount.set(key, [{ ...item, day }])
  }

  // Every possible pairing, best first, then claim greedily one-to-one.
  const candidates: Array<{ newIndex: number; saved: SavedTransaction & { day: number }; gap: number; sim: number }> = []
  incoming.forEach((tx, newIndex) => {
    const day = dayNumber(tx.date)
    if (day === null) return
    for (const item of byAmount.get(Number(tx.amount).toFixed(2)) ?? []) {
      const gap = Math.abs(item.day - day)
      if (gap <= windowDays) candidates.push({ newIndex, saved: item, gap, sim: similarity(tx.description, item.description) })
    }
  })
  candidates.sort((a, b) => a.gap - b.gap || b.sim - a.sim)

  const usedNew = new Set<number>()
  const usedSaved = new Set<string>()
  const matches: TransactionMatch[] = []
  for (const c of candidates) {
    if (usedNew.has(c.newIndex) || usedSaved.has(c.saved.id)) continue
    usedNew.add(c.newIndex)
    usedSaved.add(c.saved.id)
    const { day: _day, ...savedItem } = c.saved
    void _day
    matches.push({ newIndex: c.newIndex, saved: savedItem, dayGap: c.gap })
  }
  return matches.sort((a, b) => a.newIndex - b.newIndex)
}
