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
