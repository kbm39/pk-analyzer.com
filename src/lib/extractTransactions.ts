import { supabase } from './supabase'
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

export type ParsedTransaction = {
  date: string
  description: string
  amount: number
  category?: string
  /** Card issuer or bank named on the statement, when the reader could tell. */
  account?: string
  /** True when the row came from a Quicken export: its category is Quicken's and should be kept. */
  fromQuicken?: boolean
}

// A full checkbook register can run to thousands of rows.
const MAX_TRANSACTIONS = 20000

const amountPattern = /\(?-?\$?\s*[\d,]+(?:\.\d{1,2})?\)?(?:\s*(?:cr|dr))?|\$?\s*[\d,]+(?:\.\d{1,2})?-(?=\s|$)/i
const datePattern = /(\d{1,2}\s*[\/\-.]\s*\d{1,2}(?:\s*[\/\-.]\s*\d{2,4})?|\d{4}\s*[\/\-.]\s*\d{1,2}\s*[\/\-.]\s*\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,\s*\d{2,4})?)/i

function debugLog(message: string, data?: unknown): void {
  console.log(`[PARSE DEBUG] ${message}`, data ?? '')
}

function toNumber(raw: string): number | null {
  const normalized = raw.trim()
  const hasTrailingMinus = /-\s*$/.test(normalized)
  const hasDr = /\bdr\b/i.test(normalized)
  const hasCr = /\bcr\b/i.test(normalized)
  const cleaned = normalized.replace(/\$/g, '').replace(/,/g, '').replace(/\b(?:cr|dr)\b/gi, '').trim()
  if (!cleaned) {
    return null
  }

  const isNegative = cleaned.startsWith('(') && cleaned.endsWith(')')
  const numeric = Number(cleaned.replace(/[()]/g, ''))
  if (Number.isNaN(numeric)) {
    return null
  }

  if (isNegative || hasTrailingMinus || hasDr) return -Math.abs(numeric)
  if (hasCr) return Math.abs(numeric)
  return numeric
}

function splitCsvRow(row: string, delimiter: string): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < row.length; i += 1) {
    const char = row[i]

    if (char === '"') {
      const escapedQuote = inQuotes && row[i + 1] === '"'
      if (escapedQuote) {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }

    if (char === delimiter && !inQuotes) {
      fields.push(current.trim())
      current = ''
      continue
    }

    current += char
  }

  fields.push(current.trim())
  return fields
}

function detectDelimiter(headerLine: string): string {
  const candidates = [',', ';', '\t']
  const counts = candidates.map((delimiter) => ({
    delimiter,
    count: headerLine.split(delimiter).length,
  }))

  counts.sort((a, b) => b.count - a.count)
  return counts[0]?.delimiter ?? ','
}

function normalizeDate(raw: string): string {
  const value = raw.trim()
  if (!value) {
    return new Date().toISOString().slice(0, 10)
  }

  const parsed = new Date(value)
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10)
  }

  const mmddyyyy = value.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/)
  if (mmddyyyy) {
    const month = mmddyyyy[1].padStart(2, '0')
    const day = mmddyyyy[2].padStart(2, '0')
    const year = mmddyyyy[3].length === 2 ? `20${mmddyyyy[3]}` : mmddyyyy[3]
    return `${year}-${month}-${day}`
  }

  const yyyymmdd = value.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/)
  if (yyyymmdd) {
    const year = yyyymmdd[1]
    const month = yyyymmdd[2].padStart(2, '0')
    const day = yyyymmdd[3].padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  const monthNamed = value.match(/^([a-zA-Z]{3,9})\s+(\d{1,2})(?:,\s*(\d{2,4}))?$/)
  if (monthNamed) {
    const yearPart = monthNamed[3] ?? String(new Date().getFullYear())
    const year = yearPart.length === 2 ? `20${yearPart}` : yearPart
    const parsedNamed = new Date(`${monthNamed[1]} ${monthNamed[2]}, ${year}`)
    if (!Number.isNaN(parsedNamed.getTime())) return parsedNamed.toISOString().slice(0, 10)
  }

  return value
}

function getColumnIndex(headers: string[], aliases: string[]): number {
  return headers.findIndex((header) => aliases.some((alias) => header.includes(alias)))
}

// Quicken "Category Transaction" style reports. Categories are headings, not
// columns, and each transaction line names the Quicken account:
//
//   "Category",,Date,Account,Payee,Amount
//   "Expenses",,,,,
//   ,"Auto & Transport",,,,
//   ," - Auto Insurance",,,,
//   ,,"1/11/24","Discover","SPI*PURE WHITE PLAINS NY","-1,686.00"
//   ," -  - Total Auto Insurance",,,,"-1,776.00"
//
// Each transaction gets "Auto & Transport: Auto Insurance" as its category and
// the Quicken account ("Discover") as its account.
function isQuickenReport(lines: string[]): boolean {
  const top = lines.slice(0, 15)
  return top.some((line) => {
    const cells = splitCsvRow(line.toLowerCase(), ',').map((c) => c.trim())
    return cells[0] === 'category' && cells.includes('date') && cells.includes('account') && cells.includes('payee') && cells.includes('amount')
  })
}

function parseQuickenReport(lines: string[]): ParsedTransaction[] {
  const headerIndex = lines.findIndex((line) => {
    const cells = splitCsvRow(line.toLowerCase(), ',').map((c) => c.trim())
    return cells[0] === 'category' && cells.includes('date') && cells.includes('amount')
  })
  if (headerIndex < 0) return []
  const header = splitCsvRow(lines[headerIndex].toLowerCase(), ',').map((c) => c.trim())
  const dateCol = header.indexOf('date')
  const accountCol = header.indexOf('account')
  const payeeCol = header.indexOf('payee')
  const memoCol = header.findIndex((h) => h === 'memo' || h === 'memo/notes' || h === 'notes')
  const amountCol = header.indexOf('amount')

  // path[0] = "Auto & Transport", path[1] = "Auto Insurance", ...
  const path: string[] = []
  const records: ParsedTransaction[] = []

  for (let i = headerIndex + 1; i < lines.length && records.length < MAX_TRANSACTIONS; i += 1) {
    const cells = splitCsvRow(lines[i], ',')
    if (cells.every((c) => !c.trim() || /^-+$/.test(c.trim()))) continue

    const rawDate = (cells[dateCol] ?? '').trim()
    if (rawDate) {
      const date = qifDate(rawDate)
      const amount = toNumber(cells[amountCol] ?? '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || amount === null) continue
      const payee = (cells[payeeCol] ?? '').trim()
      const memo = memoCol >= 0 ? (cells[memoCol] ?? '').trim() : ''
      const quickenAccount = accountCol >= 0 ? (cells[accountCol] ?? '').trim() : ''
      const category = path.filter((part) => !/^(expenses|income|transfers?|uncategorized)$/i.test(part)).join(': ')
      records.push({
        date,
        description: payee || memo || 'Unknown',
        amount,
        ...(category ? { category } : {}),
        ...(quickenAccount ? { account: quickenAccount } : {}),
        fromQuicken: true,
      })
      continue
    }

    // A heading or a total line. Its text is in column 0 (top level) or 1.
    const labelCol = (cells[0] ?? '').trim() ? 0 : 1
    const raw = cells[labelCol] ?? ''
    const depthMarks = (raw.match(/^\s*((?:-\s+)*)/)?.[1] ?? '').split('-').length - 1
    const label = raw.replace(/^\s*(?:-\s+)*/, '').trim()
    if (!label || /^total\b/i.test(label)) continue

    // Column 0 holds the top level (Expenses / Income); column 1 holds categories,
    // one " - " per level below the first.
    const depth = labelCol === 0 ? 0 : 1 + depthMarks
    path.length = depth
    // "Auto & Transport (Other)" means transactions in the parent category itself.
    path[depth] = label.replace(/\s*\(other\)$/i, '')
    if (depth > 0 && path[depth] === path[depth - 1]) path.length = depth
  }

  return records
}

function parseCsv(text: string): ParsedTransaction[] {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (isQuickenReport(rawLines)) {
    debugLog('CSV looks like a Quicken report; reading categories from its headings')
    return parseQuickenReport(rawLines)
  }
  const lines = rawLines
    .map((line) => line.trim())
    .filter(Boolean)

  if (lines.length < 2) {
    return []
  }

  // Quicken and many banks put a few title lines above the column headers.
  // Use the first of the top 25 lines that names a date column and an amount column.
  let headerRow = 0
  for (let i = 0; i < Math.min(lines.length, 25); i += 1) {
    const candidate = splitCsvRow(lines[i].toLowerCase(), detectDelimiter(lines[i]))
    const hasDate = getColumnIndex(candidate, ['date', 'posted']) >= 0
    const hasMoney = getColumnIndex(candidate, ['amount', 'value', 'debit', 'withdrawal', 'credit', 'deposit', 'payment']) >= 0
    if (hasDate && hasMoney) {
      headerRow = i
      break
    }
  }

  const delimiter = detectDelimiter(lines[headerRow])
  const headers = splitCsvRow(lines[headerRow].toLowerCase(), delimiter)

  const dateIndex = getColumnIndex(headers, ['date', 'posted'])
  const descriptionIndex = getColumnIndex(headers, ['description', 'merchant', 'details', 'payee', 'name'])
  const amountIndex = getColumnIndex(headers, ['amount', 'value'])
  const debitIndex = getColumnIndex(headers, ['debit', 'withdrawal'])
  const creditIndex = getColumnIndex(headers, ['credit', 'deposit'])
  // Prioritise 'categor' substring so "Category", "Categories", "Categorization" all match.
  // Avoid 'type' and 'memo' — both can false-match unrelated columns (e.g. "Transaction Type").
  const categoryIndex = getColumnIndex(headers, ['categor', 'tag', 'label', 'classification'])

  const records: ParsedTransaction[] = []

  for (let i = headerRow + 1; i < lines.length && records.length < MAX_TRANSACTIONS; i += 1) {
    const fields = splitCsvRow(lines[i], delimiter)

    // Rows without a real date are totals, split lines or blank filler: skip them
    // (an empty date would otherwise become today's date).
    const rawDate = (fields[dateIndex] ?? '').trim()
    if (dateIndex < 0 || !rawDate) continue
    const date = normalizeDate(rawDate)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const description = (fields[descriptionIndex] ?? '').replace(/\s+/g, ' ').trim()

    let amount: number | null = null
    if (amountIndex >= 0) {
      amount = toNumber(fields[amountIndex] ?? '')
    } else {
      const debit = debitIndex >= 0 ? toNumber(fields[debitIndex] ?? '') ?? 0 : 0
      const credit = creditIndex >= 0 ? toNumber(fields[creditIndex] ?? '') ?? 0 : 0
      amount = credit !== 0 ? credit : debit !== 0 ? -Math.abs(debit) : null
    }

    if (!description || amount === null) {
      continue
    }

    const rawCategory = categoryIndex >= 0 ? (fields[categoryIndex] ?? '').trim() : undefined

    records.push({ date, description, amount, ...(rawCategory ? { category: rawCategory } : {}) })
  }

  return records
}

// Quicken Interchange Format (.qif): one field per line, each record ends with "^".
//   D = date, T/U = amount, P = payee, M = memo, L = category ([Account] = transfer)
function qifDate(raw: string): string {
  // Quicken writes dates like 12/5'26, 12/ 5/26, 12/05/2026 or 2026-12-05.
  const value = raw.trim().replace(/\s+/g, '')
  const m = value.match(/^(\d{1,2})[\/-](\d{1,2})['\/-](\d{2,4})$/)
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  }
  return normalizeDate(value)
}

function parseQif(text: string): ParsedTransaction[] {
  const records: ParsedTransaction[] = []
  // Only read register sections; skip category lists, memorized payees, investments.
  const registerTypes = /^!type:(bank|ccard|cash|oth a|oth l)\s*$/i
  let inRegister = false
  let current: { date?: string; amount?: number; payee?: string; memo?: string; category?: string } = {}

  const flush = () => {
    if (current.date && current.amount !== undefined && records.length < MAX_TRANSACTIONS) {
      const description = (current.payee || current.memo || 'Unknown').replace(/\s+/g, ' ').trim()
      let category = current.category?.trim()
      if (category && /^\[.*\]$/.test(category)) category = 'Transfer'
      // Keep Quicken's full category, e.g. "Auto & Transport: Gas & Fuel".
      if (category) category = category.split(':').map((part) => part.trim()).filter(Boolean).join(': ')
      if (/^\d{4}-\d{2}-\d{2}$/.test(current.date)) {
        records.push({ date: current.date, description, amount: current.amount, ...(category ? { category } : {}), fromQuicken: true })
      }
    }
    current = {}
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line) continue
    if (line.startsWith('!')) {
      flush()
      if (/^!type:/i.test(line)) inRegister = registerTypes.test(line)
      continue
    }
    if (!inRegister) continue

    const code = line[0]
    const value = line.slice(1).trim()
    if (code === '^') flush()
    else if (code === 'D') current.date = qifDate(value)
    else if (code === 'T' || (code === 'U' && current.amount === undefined)) {
      const n = toNumber(value)
      if (n !== null) current.amount = n
    } else if (code === 'P') current.payee = value
    else if (code === 'M') current.memo = value
    else if (code === 'L') current.category = value
  }
  flush()
  return records
}

function parseText(text: string): ParsedTransaction[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const records: ParsedTransaction[] = []

  for (const line of lines) {
    if (records.length >= MAX_TRANSACTIONS) {
      break
    }

    const amountMatch = line.match(amountPattern)
    const dateMatch = line.match(datePattern)
    if (!amountMatch || !dateMatch) {
      continue
    }

    const amount = toNumber(amountMatch[0])
    if (amount === null) {
      continue
    }

    const date = normalizeDate(dateMatch[0])
    const description = line
      .replace(dateMatch[0], '')
      .replace(amountMatch[0], '')
      .replace(/\s+/g, ' ')
      .trim()

    if (!description) {
      continue
    }

    records.push({ date, description, amount })
  }

  return records
}

function parseStatementLikeLines(text: string): ParsedTransaction[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const records: ParsedTransaction[] = []

  for (const line of lines) {
    if (records.length >= MAX_TRANSACTIONS) break

    const dateMatch = line.match(datePattern)
    if (!dateMatch) continue

    const amounts = Array.from(line.matchAll(new RegExp(amountPattern, 'gi')))
    const amountToken = amounts.length > 0 ? amounts[amounts.length - 1][0] : null
    if (!amountToken) continue

    const amount = toNumber(amountToken)
    if (amount === null) continue

    const dateToken = dateMatch[0]
    const description = line
      .replace(dateToken, ' ')
      .replace(amountToken, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (!description || description.length < 2) continue

    records.push({
      date: normalizeDate(dateToken),
      description,
      amount,
    })
  }

  return records
}

function parseAdjacentLinePairs(text: string): ParsedTransaction[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const records: ParsedTransaction[] = []

  for (let i = 0; i < lines.length - 1 && records.length < MAX_TRANSACTIONS; i += 1) {
    const combined = `${lines[i]} ${lines[i + 1]}`
    const dateMatch = combined.match(datePattern)
    const amountMatches = Array.from(combined.matchAll(new RegExp(amountPattern, 'gi')))
    const amountToken = amountMatches.length > 0 ? amountMatches[amountMatches.length - 1][0] : null

    if (!dateMatch || !amountToken) continue

    const amount = toNumber(amountToken)
    if (amount === null) continue

    const dateToken = dateMatch[0]
    const description = combined
      .replace(dateToken, ' ')
      .replace(amountToken, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (!description || description.length < 2) continue

    records.push({
      date: normalizeDate(dateToken),
      description,
      amount,
    })
    i += 1
  }

  return records
}

function parseWindowedLines(text: string): ParsedTransaction[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const records: ParsedTransaction[] = []

  for (let i = 0; i < lines.length && records.length < MAX_TRANSACTIONS; i += 1) {
    for (let windowSize = 2; windowSize <= 4; windowSize += 1) {
      if (i + windowSize > lines.length) break

      const combined = lines.slice(i, i + windowSize).join(' ')
      const dateMatch = combined.match(datePattern)
      if (!dateMatch) continue

      const amountMatches = Array.from(combined.matchAll(new RegExp(amountPattern, 'gi')))
      const amountToken = amountMatches.length > 0 ? amountMatches[amountMatches.length - 1][0] : null
      if (!amountToken) continue

      const amount = toNumber(amountToken)
      if (amount === null) continue

      const dateToken = dateMatch[0]
      const description = combined
        .replace(dateToken, ' ')
        .replace(amountToken, ' ')
        .replace(/\s+/g, ' ')
        .trim()

      if (!description || description.length < 2) continue

      records.push({
        date: normalizeDate(dateToken),
        description,
        amount,
      })

      i += windowSize - 1
      break
    }
  }

  return records
}

function parseRunningDateLedger(text: string): ParsedTransaction[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const records: ParsedTransaction[] = []
  let activeDate: string | null = null

  for (const line of lines) {
    if (records.length >= MAX_TRANSACTIONS) break

    const dateMatch = line.match(datePattern)
    if (dateMatch) {
      activeDate = normalizeDate(dateMatch[0])
    }

    if (!activeDate) continue

    const amountMatches = Array.from(line.matchAll(new RegExp(amountPattern, 'gi')))
    const amountToken = amountMatches.length > 0 ? amountMatches[amountMatches.length - 1][0] : null
    if (!amountToken) continue

    const amount = toNumber(amountToken)
    if (amount === null) continue

    const description = line
      .replace(datePattern, ' ')
      .replace(amountToken, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (!description || description.length < 2) continue

    records.push({
      date: activeDate,
      description,
      amount,
    })
  }

  return records
}

function parseLoosePdfText(text: string): ParsedTransaction[] {
  const records: ParsedTransaction[] = []
  const datePattern = /\b(\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?)\b/g

  const matches = Array.from(text.matchAll(datePattern))
  if (matches.length === 0) {
    return []
  }

  for (let i = 0; i < matches.length && records.length < MAX_TRANSACTIONS; i += 1) {
    const match = matches[i]
    const dateText = match[1]
    const start = match.index ?? 0
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : Math.min(start + 240, text.length)
    const chunk = text.slice(start, end)

    const amounts = Array.from(chunk.matchAll(/\(?-?\$?\s*[\d,]+(?:\.\d{1,2})?\)?/g))
    const bestAmount = amounts.length > 0 ? amounts[amounts.length - 1][0] : null
    if (!bestAmount) {
      continue
    }

    const amount = toNumber(bestAmount)
    if (amount === null) {
      continue
    }

    const description = chunk
      .replace(dateText, ' ')
      .replace(bestAmount, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (!description || description.length < 2) {
      continue
    }

    records.push({
      date: normalizeDate(dateText),
      description,
      amount,
    })
  }

  return records
}

function parseBruteForce(text: string): ParsedTransaction[] {
  debugLog('Attempting brute force parsing...')
  const records: ParsedTransaction[] = []
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  
  // Look for ANY pattern of: date-like thing, text, number-like thing
  const anyDatePattern = /(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}|\d{4}[\/-]\d{1,2}[\/-]\d{1,2})/
  const anyAmountPattern = /[\d,]{2,}\.\d{1,2}|[\d,]+(?=\s|$)/
  
  for (const line of lines) {
    if (records.length >= MAX_TRANSACTIONS) break
    
    const dateMatch = line.match(anyDatePattern)
    const amountMatch = line.match(anyAmountPattern)
    
    if (!dateMatch || !amountMatch) continue
    
    const amount = toNumber(amountMatch[0])
    if (amount === null) continue
    
    const description = line
      .replace(dateMatch[0], '')
      .replace(amountMatch[0], '')
      .replace(/\s+/g, ' ')
      .trim()
    
    if (description.length < 2) continue
    
    records.push({
      date: normalizeDate(dateMatch[0]),
      description,
      amount,
    })
  }
  
  debugLog(`Brute force found ${records.length} transactions`)
  return records
}

async function parseXlsx(file: File): Promise<ParsedTransaction[]> {
  const readXlsxFile = (await import('read-excel-file/browser')).default
  const rows = await readXlsxFile(file)
  if (rows.length < 2) return []

  const toCell = (cell: unknown): string => {
    if (cell instanceof Date) return cell.toISOString().slice(0, 10)
    if (cell === null || cell === undefined) return ''
    return String(cell)
  }

  const csvText = (rows as unknown[][])
    .map((row: unknown[]) => row.map((cell: unknown) => `"${toCell(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n')

  return parseCsv(csvText)
}

async function extractPdfText(
  pdfjsLib: {
    getDocument: (args: { data: ArrayBuffer; disableWorker?: boolean }) => {
      promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }> }>
    }
    GlobalWorkerOptions?: { workerSrc?: string }
  },
  buffer: ArrayBuffer,
  disableWorker = false,
): Promise<string> {
  const pdf = await pdfjsLib.getDocument({ data: buffer.slice(0), disableWorker }).promise
  let fullText = ''

  for (let i = 1; i <= pdf.numPages; i += 1) {
    try {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()

      const positionedItems = content.items
        .map((item) => {
          const candidate = item as Record<string, unknown>
          const str = 'str' in candidate ? String((candidate as { str: unknown }).str ?? '') : ''
          const transform = Array.isArray(candidate.transform) ? (candidate.transform as number[]) : null
          if (!str || !transform || transform.length < 6) return null
          return {
            str: str.replace(/\s+/g, ' ').trim(),
            x: Number(transform[4] ?? 0),
            y: Number(transform[5] ?? 0),
          }
        })
        .filter((item): item is { str: string; x: number; y: number } => Boolean(item?.str))

      // Group glyphs by Y coordinate to rebuild visual rows from bank statement tables.
      if (positionedItems.length > 0) {
        positionedItems.sort((a, b) => {
          if (Math.abs(a.y - b.y) > 1.5) return b.y - a.y
          return a.x - b.x
        })

        const rows: Array<{ y: number; items: Array<{ str: string; x: number }> }> = []
        for (const item of positionedItems) {
          const existingRow = rows.find((row) => Math.abs(row.y - item.y) <= 1.8)
          if (existingRow) {
            existingRow.items.push({ str: item.str, x: item.x })
          } else {
            rows.push({ y: item.y, items: [{ str: item.str, x: item.x }] })
          }
        }

        rows.sort((a, b) => b.y - a.y)
        const pageLines = rows
          .map((row) =>
            row.items
              .sort((a, b) => a.x - b.x)
              .map((entry) => entry.str)
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim(),
          )
          .filter(Boolean)

        fullText += `${pageLines.join('\n')}\n`
      } else {
        const pageText = content.items
          .map((item) => ('str' in (item as Record<string, unknown>) ? String((item as { str: unknown }).str ?? '') : ''))
          .join(' ')
        fullText += `${pageText}\n`
      }
    } catch {
      // Skip problematic pages and continue extracting whatever is readable.
    }
  }

  return fullText
}

async function extractPdfTextWithOcr(buffer: ArrayBuffer): Promise<string> {
  if (typeof document === 'undefined') return ''

  try {
    const [pdfjsLib, tesseract] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('tesseract.js'),
    ])

    const pdf = await pdfjsLib.getDocument({ data: buffer.slice(0), disableWorker: true } as any).promise
    const pageLimit = Math.min(pdf.numPages, 20)
    let fullText = ''

    for (let i = 1; i <= pageLimit; i += 1) {
      try {
        const page = await pdf.getPage(i)
        const viewport = page.getViewport({ scale: 2 })
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        if (!ctx) continue

        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)

        await page.render({ canvas: canvas as any, canvasContext: ctx, viewport } as any).promise
        const result = await tesseract.recognize(canvas, 'eng')
        const pageText = result?.data?.text ?? ''
        fullText += `${pageText}\n`
      } catch {
        // Continue OCR for remaining pages even if one page fails.
      }
    }

    return fullText
  } catch {
    return ''
  }
}

async function parsePdf(buffer: ArrayBuffer): Promise<ParsedTransaction[]> {
  let fullText = ''
  debugLog('Starting PDF parsing...')

  try {
    const pdfjsLib = await import('pdfjs-dist')
    if (pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc
    }
    fullText = await extractPdfText(pdfjsLib, buffer)
    debugLog('PDF text extraction (ESM) succeeded', { length: fullText.length })
  } catch (e) {
    debugLog('PDF text extraction (ESM) failed', { error: String(e) })
  }

  if (!fullText.trim()) {
    try {
      const pdfjsLib = await import('pdfjs-dist')
      fullText = await extractPdfText(pdfjsLib, buffer, true)
      debugLog('PDF text extraction (no worker) succeeded', { length: fullText.length })
    } catch (e) {
      debugLog('PDF text extraction (no worker) failed', { error: String(e) })
    }
  }

  if (!fullText.trim()) {
    try {
      // Fallback for PDFs/environments that fail on the default bundle/worker path.
      const legacyPdfJsLib = await import('pdfjs-dist/legacy/build/pdf.mjs')
      fullText = await extractPdfText(legacyPdfJsLib, buffer, true)
      debugLog('PDF text extraction (legacy) succeeded', { length: fullText.length })
    } catch (e) {
      debugLog('PDF text extraction (legacy) failed', { error: String(e) })
    }
  }

  if (!fullText.trim()) {
    debugLog('Attempting OCR fallback...')
    fullText = await safeOcr(buffer)
    debugLog('OCR extraction completed', { length: fullText.length })
  }

  if (!fullText.trim()) {
    debugLog('No text extracted from PDF — trying Claude API directly...')
    try {
      const claudeResult = await parseWithClaude(buffer)
      if (claudeResult.length > 0) {
        debugLog('✓ Claude API (no text) succeeded', { count: claudeResult.length })
        return claudeResult
      }
    } catch (e) {
      debugLog('✗ Claude API (no text) failed', { error: String(e) })
    }
    return []
  }

  debugLog('PDF text extracted, attempting parsers...', { textLength: fullText.length, firstChars: fullText.slice(0, 500) })

  const csvCandidate = parseCsv(fullText)
  if (csvCandidate.length > 0) {
    debugLog('✓ CSV parser succeeded', { count: csvCandidate.length })
    return csvCandidate
  }
  debugLog('✗ CSV parser failed')

  const lineCandidate = parseText(fullText)
  if (lineCandidate.length > 0) {
    debugLog('✓ Line parser succeeded', { count: lineCandidate.length })
    return lineCandidate
  }
  debugLog('✗ Line parser failed')

  const statementCandidate = parseStatementLikeLines(fullText)
  if (statementCandidate.length > 0) {
    debugLog('✓ Statement parser succeeded', { count: statementCandidate.length })
    return statementCandidate
  }
  debugLog('✗ Statement parser failed')

  const adjacentLineCandidate = parseAdjacentLinePairs(fullText)
  if (adjacentLineCandidate.length > 0) {
    debugLog('✓ Adjacent lines parser succeeded', { count: adjacentLineCandidate.length })
    return adjacentLineCandidate
  }
  debugLog('✗ Adjacent lines parser failed')

  const windowedCandidate = parseWindowedLines(fullText)
  if (windowedCandidate.length > 0) {
    debugLog('✓ Windowed lines parser succeeded', { count: windowedCandidate.length })
    return windowedCandidate
  }
  debugLog('✗ Windowed lines parser failed')

  const runningDateCandidate = parseRunningDateLedger(fullText)
  if (runningDateCandidate.length > 0) {
    debugLog('✓ Running date parser succeeded', { count: runningDateCandidate.length })
    return runningDateCandidate
  }
  debugLog('✗ Running date parser failed')

  const looseCandidate = parseLoosePdfText(fullText)
  if (looseCandidate.length > 0) {
    debugLog('✓ Loose PDF parser succeeded', { count: looseCandidate.length })
    return looseCandidate
  }
  debugLog('✗ Loose PDF parser failed')

  const bruteCandidate = parseBruteForce(fullText)
  if (bruteCandidate.length > 0) {
    debugLog('✓ Brute force parser succeeded', { count: bruteCandidate.length })
    return bruteCandidate
  }
  debugLog('✗ Brute force parser failed')

  // Text was extracted but all parsers failed — the embedded text may be garbage/unstructured.
  // Fall back to OCR unconditionally on the original buffer.
  debugLog('All text parsers failed — attempting OCR as final fallback on original buffer...')
  const ocrText = await safeOcr(buffer)
  debugLog('OCR final fallback text length', { length: ocrText.length, firstChars: ocrText.slice(0, 200) })

  if (!ocrText.trim()) {
    debugLog('OCR final fallback returned no text — trying Claude API...')
    try {
      const claudeResult = await parseWithClaude(buffer)
      if (claudeResult.length > 0) {
        debugLog('✓ Claude API fallback succeeded', { count: claudeResult.length })
        return claudeResult
      }
    } catch (e) {
      debugLog('✗ Claude API fallback failed', { error: String(e) })
    }
    return []
  }

  // Run every parser on the OCR output
  for (const [name, fn] of [
    ['CSV', parseCsv],
    ['Line', parseText],
    ['Statement', parseStatementLikeLines],
    ['Adjacent', parseAdjacentLinePairs],
    ['Windowed', parseWindowedLines],
    ['RunningDate', parseRunningDateLedger],
    ['Loose', parseLoosePdfText],
    ['BruteForce', parseBruteForce],
  ] as Array<[string, (t: string) => ParsedTransaction[]]>) {
    const result = fn(ocrText)
    if (result.length > 0) {
      debugLog(`✓ OCR fallback + ${name} parser succeeded`, { count: result.length })
      return result
    }
    debugLog(`✗ OCR fallback + ${name} parser failed`)
  }

  debugLog('All parsers exhausted including OCR fallback — trying Claude API fallback...')
  try {
    const claudeResult = await parseWithClaude(buffer)
    if (claudeResult.length > 0) {
      debugLog('✓ Claude API fallback succeeded', { count: claudeResult.length })
      return claudeResult
    }
  } catch (e) {
    debugLog('✗ Claude API fallback failed', { error: String(e) })
  }

  debugLog('All parsers exhausted including Claude fallback')
  return []
}

async function safeOcr(buffer: ArrayBuffer): Promise<string> {
  try {
    return await extractPdfTextWithOcr(buffer)
  } catch (e) {
    debugLog('OCR failed', { error: String(e) })
    return ''
  }
}

/** Why the last PDF read failed, shown to the user. Empty when nothing failed. */
export let lastPdfProblem = ''

async function parseWithClaude(buffer: ArrayBuffer): Promise<ParsedTransaction[]> {
  lastPdfProblem = ''
  const bytes = new Uint8Array(buffer)
  const chunkSize = 8192
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  const pdfBase64 = btoa(binary)

  if (!pdfBase64) {
    lastPdfProblem = 'The PDF could not be read in the browser (empty file data).'
    return []
  }

  let res: Response
  try {
    const token = supabase ? (await supabase.auth.getSession()).data.session?.access_token : undefined
    res = await fetch('/api/parse-transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ pdfBase64, supabaseUrl: import.meta.env.VITE_SUPABASE_URL, supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY }),
    })
  } catch (e) {
    lastPdfProblem = `Could not reach the statement reader (${String(e)}).`
    return []
  }

  const data = (await res.json().catch(() => ({}))) as { transactions?: unknown[]; error?: string; account?: string | null }
  if (!res.ok) {
    lastPdfProblem = `The statement reader returned an error: ${data.error ?? `HTTP ${res.status}`}.`
    return []
  }
  if (!Array.isArray(data.transactions)) {
    lastPdfProblem = data.error ?? 'The statement reader sent back no transaction list.'
    return []
  }

  const cleaned: ParsedTransaction[] = []
  for (const item of data.transactions) {
    if (!item || typeof item !== 'object') continue
    const t = item as Record<string, unknown>
    const amount = typeof t.amount === 'number' ? t.amount : Number(String(t.amount ?? '').replace(/[$,\s]/g, ''))
    if (typeof t.date !== 'string' || !Number.isFinite(amount)) continue
    cleaned.push({
      date: t.date,
      description: String(t.description ?? '').trim() || 'Unknown',
      amount,
      ...(data.account ? { account: data.account } : {}),
    })
  }
  if (cleaned.length === 0) {
    lastPdfProblem = `The statement reader found ${data.transactions.length} items but none had a usable date and amount.`
  }
  return cleaned
}

export async function extractTransactionsFromFile(file: File): Promise<ParsedTransaction[]> {
  lastPdfProblem = ''
  const lowerName = file.name.toLowerCase()
  debugLog(`Processing file: ${file.name} (${file.size} bytes)`)

  if (lowerName.endsWith('.qif')) {
    debugLog('File type: QIF (Quicken)')
    const result = parseQif(await file.text())
    debugLog(`QIF parsing resulted in ${result.length} transactions`)
    return result
  }

  if (lowerName.endsWith('.xlsx')) {
    debugLog('File type: XLSX')
    try {
      const result = await parseXlsx(file)
      debugLog(`XLSX parsing resulted in ${result.length} transactions`)
      return result
    } catch (e) {
      debugLog('XLSX parsing error', { error: String(e) })
      return []
    }
  }

  if (lowerName.endsWith('.pdf')) {
    debugLog('File type: PDF')
    try {
      const buffer = await file.arrayBuffer()
      const result = await parsePdf(buffer)
      debugLog(`PDF parsing resulted in ${result.length} transactions`)
      return result
    } catch (e) {
      debugLog('PDF parsing error', { error: String(e) })
      return []
    }
  }

  try {
    const text = await file.text()
    debugLog(`File text extracted (${text.length} chars)`)

    if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
      debugLog('File type: CSV/TSV')
      const result = parseCsv(text)
      debugLog(`CSV parsing resulted in ${result.length} transactions`)
      return result
    }

    debugLog('File type: Text (trying parsers)')
    const csvCandidate = parseCsv(text)
    if (csvCandidate.length > 0) {
      debugLog(`CSV parser found ${csvCandidate.length} transactions`)
      return csvCandidate
    }

    const textCandidate = parseText(text)
    if (textCandidate.length > 0) {
      debugLog(`Text parser found ${textCandidate.length} transactions`)
      return textCandidate
    }

    const statementCandidate = parseStatementLikeLines(text)
    if (statementCandidate.length > 0) {
      debugLog(`Statement parser found ${statementCandidate.length} transactions`)
      return statementCandidate
    }

    const adjacentCandidate = parseAdjacentLinePairs(text)
    if (adjacentCandidate.length > 0) {
      debugLog(`Adjacent parser found ${adjacentCandidate.length} transactions`)
      return adjacentCandidate
    }

    const windowedCandidate = parseWindowedLines(text)
    if (windowedCandidate.length > 0) {
      debugLog(`Windowed parser found ${windowedCandidate.length} transactions`)
      return windowedCandidate
    }

    const runningDateCandidate = parseRunningDateLedger(text)
    if (runningDateCandidate.length > 0) {
      debugLog(`Running date parser found ${runningDateCandidate.length} transactions`)
      return runningDateCandidate
    }

    const looseCandidate = parseLoosePdfText(text)
    if (looseCandidate.length > 0) {
      debugLog(`Loose parser found ${looseCandidate.length} transactions`)
      return looseCandidate
    }

    const bruteCandidate = parseBruteForce(text)
    if (bruteCandidate.length > 0) {
      debugLog(`Brute force parser found ${bruteCandidate.length} transactions`)
      return bruteCandidate
    }

    debugLog('All parsers failed - no transactions found')
    return []
  } catch (e) {
    debugLog('File text extraction error', { error: String(e) })
    return []
  }
}

export function suggestCategory(description: string, amount: number): string {
  const value = description.toLowerCase()

  if (amount > 0 && /(payroll|salary|direct deposit|income|deposit)/.test(value)) {
    return 'Income'
  }
  if (/(rent|mortgage)/.test(value)) {
    return 'Housing'
  }
  if (/(electric|water|gas|utility|internet|phone)/.test(value)) {
    return 'Utilities'
  }
  if (/(grocery|market|whole foods|trader joe|costco|safeway)/.test(value)) {
    return 'Groceries'
  }
  if (/(restaurant|coffee|cafe|doordash|ubereats|grubhub)/.test(value)) {
    return 'Dining'
  }
  if (/(uber|lyft|shell|chevron|exxon|transit|parking|toll)/.test(value)) {
    return 'Transport'
  }
  if (/(doctor|hospital|clinic|pharmacy|cvs|walgreens)/.test(value)) {
    return 'Healthcare'
  }
  if (/(insurance|geico|state farm|progressive)/.test(value)) {
    return 'Insurance'
  }
  if (/(transfer|zelle|venmo|cash app|paypal)/.test(value)) {
    return 'Transfer'
  }

  return 'Other'
}
