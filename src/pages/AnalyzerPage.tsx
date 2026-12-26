import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { extractTransactionsFromFile, lastPdfProblem, suggestCategory } from '../lib/extractTransactions'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { ACCOUNT_OPTIONS, UNASSIGNED, guessAccount, normalizeAccount } from '../lib/accounts'
import { fixSigns } from '../lib/signs'
import AssistantPanel from '../components/AssistantPanel'
import {
  addToIndex,
  buildIndex,
  checkStatement,
  findDuplicateTransactions,
  isDuplicate,
  MATCH_WINDOW_DAYS,
  type IndexedTransaction,
  type SavedTransaction,
  type StatementCheck,
  type TransactionIndex,
} from '../lib/duplicateStatements'

type Transaction = {
  id: string
  date: string
  description: string
  amount: number
  category: string
  /** The file the transaction was loaded from. */
  source?: string | null
  /** Which account it belongs to: Amex, Citibank, Quicken ledger, ... */
  account?: string | null
}

type PreparedStatement = {
  fileName: string
  rows: Transaction[]
}

type DuplicateStatement = {
  statement: PreparedStatement
  check: StatementCheck
}

type DuplicatePrompt = {
  fresh: PreparedStatement[]
  duplicates: DuplicateStatement[]
  notes: string[]
  saved: SavedTransaction[]
}

// One incoming transaction that looks like a copy of one already loaded.
type MarkedDuplicate = {
  key: string
  fileName: string
  rowIndex: number
  incoming: Transaction
  existing: SavedTransaction
  dayGap: number
}

type TransactionReview = {
  fresh: PreparedStatement[]
  reloads: DuplicateStatement[]
  notes: string[]
  marked: MarkedDuplicate[]
}

type DbCategory = {
  id: string
  name: string
  is_default: boolean
}

type DbTransaction = {
  id: string
  tx_date: string
  description: string
  amount: number
  category_name: string
  source_file?: string | null
  account?: string | null
}

// Friendlier label for the source column. Older saves without a file name
// were recorded as "manual-hard-save".
function sourceLabel(source: string | null | undefined): string {
  if (!source) return 'Unknown'
  if (source === 'manual-hard-save') return 'Hard save (file not recorded)'
  return source
}

type PayeeRule = {
  id: string
  payee_pattern: string
  category_name: string
}

type DbPayeeRule = {
  id: string
  payee_pattern: string
  category_name: string
}

const BASE_CATEGORIES = [
  'Housing',
  'Utilities',
  'Groceries',
  'Dining',
  'Transport',
  'Healthcare',
  'Insurance',
  'Transfer',
  'Income',
  'Other',
]

function formatAmount(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(value)
}

function sortTransactionsDescending(items: Transaction[]): Transaction[] {
  return [...items].sort((a, b) => b.date.localeCompare(a.date))
}

// "2026-11" -> "November 2026"
function formatMonth(key: string): string {
  const [year, month] = key.split('-').map(Number)
  if (!year || !month) return key
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function isMissingAccountColumn(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const e = value as { code?: string; message?: string }
  return e.code === '42703' || (typeof e.message === 'string' && /account/i.test(e.message) && /column/i.test(e.message))
}

function escCsv(s: string): string {
  return `"${s.replace(/"/g, '""')}"`
}

function slugifyFilePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'export'
}

// Turns a transaction description into a payee pattern that will also match
// future charges from the same payee. Store numbers, reference codes and dates
// change from charge to charge, so the pattern stops at the first word that
// contains a digit or a * / # marker: "STARBUCKS STORE 12345" -> "starbucks store",
// "AMAZON MKTPL*AB12C" -> "amazon mktpl".
function payeePatternFor(description: string): string {
  // Drop card-processor prefixes shared by many unrelated businesses
  // ("SQ *" Square, "TST*" Toast, "PY *", "SP *", "PAYPAL *", ...).
  const cleaned = description
    .trim()
    .toLowerCase()
    .replace(/^(sq|tst|py|sp|pp|paypal|dd|ckc|toast|square)\s*\*\s*/, '')
  const words = cleaned.split(/\s+/).filter(Boolean)
  const kept: string[] = []
  for (const word of words) {
    const cut = word.search(/[0-9*#]/)
    if (cut === -1) {
      kept.push(word)
      continue
    }
    if (kept.length === 0) {
      // A name that starts with a digit ("7-eleven", "1-800-flowers") is kept whole.
      kept.push(word)
      continue
    }
    if (cut > 0) kept.push(word.slice(0, cut))
    break
  }
  const pattern = kept.join(' ').replace(/[\s\-.,:;]+$/, '').trim()
  return pattern.length >= 3 ? pattern : description.trim().toLowerCase()
}

function mergeCategories(current: string[], incoming: string[]): string[] {
  const seen = new Set(current.map((value) => value.toLowerCase()))
  const next = [...current]

  for (const value of incoming) {
    const trimmed = value.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    next.push(trimmed)
  }

  return next
}

export default function AnalyzerPage() {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [duplicatePrompt, setDuplicatePrompt] = useState<DuplicatePrompt | null>(null)
  const [transactionReview, setTransactionReview] = useState<TransactionReview | null>(null)
  // True once the database has the "account" column.
  const [accountsSupported, setAccountsSupported] = useState(false)
  // Newest transactions at the top by default; the Date header flips it.
  const [oldestFirst, setOldestFirst] = useState(false)
  // Keys of marked duplicates the user chose to keep (everything else marked is deleted).
  const [keptDuplicates, setKeptDuplicates] = useState<Set<string>>(new Set())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [categories, setCategories] = useState<string[]>(BASE_CATEGORIES)
  const [payeeRules, setPayeeRules] = useState<PayeeRule[]>([])
  const [payeeSearch, setPayeeSearch] = useState('')
  const [payeeRuleCategory, setPayeeRuleCategory] = useState('')
  const [transactionSearchTerm, setTransactionSearchTerm] = useState('')
  const [transactionSearchMode, setTransactionSearchMode] = useState<'pin' | 'filter'>('pin')
  const [selectedExportCategories, setSelectedExportCategories] = useState<string[]>([])
  const [exportPanelOpen, setExportPanelOpen] = useState(false)
  const [exportFrom, setExportFrom] = useState('')
  const [exportTo, setExportTo] = useState('')
  const [isSavingPayeeRule, setIsSavingPayeeRule] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)
  const [isPersistenceReady, setIsPersistenceReady] = useState(false)
  const [newCategory, setNewCategory] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isExtracting, setIsExtracting] = useState(false)
  const [isHardSaving, setIsHardSaving] = useState(false)
  const [isLoadingSavedData, setIsLoadingSavedData] = useState(false)
  const [categoryChangeModal, setCategoryChangeModal] = useState<{
    transactionId: string
    payee: string
    oldCategory: string
    newCategory: string
    matchingCount: number
  } | null>(null)
  const [applyingCategoryChange, setApplyingCategoryChange] = useState(false)
  // Bumped after the assistant changes data, to reload everything.
  const [dataVersion, setDataVersion] = useState(0)
  // The saved payee rules list starts folded away to save space.
  const [showRules, setShowRules] = useState(false)
  const [ruleFilter, setRuleFilter] = useState('')

  const isMissingPayeeRulesTableError = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false
    const errorLike = value as { message?: string; code?: string }
    return (
      errorLike.code === '42P01' ||
      (typeof errorLike.message === 'string' &&
        errorLike.message.toLowerCase().includes('relation') &&
        errorLike.message.toLowerCase().includes('payee_rules'))
    )
  }

  useEffect(() => {
    const loadSavedData = async () => {
      if (!isSupabaseConfigured || !supabase) {
        return
      }

      setIsLoadingSavedData(true)

      const {
        data: { user },
      } = await supabase.auth.getUser()

      if (!user) {
        setIsLoadingSavedData(false)
        return
      }

      setUserId(user.id)

      const { data: existingCategories, error: categoryReadError } = await supabase
        .from('categories')
        .select('id, name, is_default')
        .eq('user_id', user.id)
        .order('name', { ascending: true })

      if (categoryReadError) {
        setError('Supabase tables are not ready yet. Run the SQL in supabase/schema.sql to enable persistence.')
        setIsLoadingSavedData(false)
        return
      }

      const categoryRows = (existingCategories as DbCategory[]) ?? []
      const existingNames = new Set(categoryRows.map((item) => item.name.toLowerCase()))
      const missingDefaults = BASE_CATEGORIES.filter((name) => !existingNames.has(name.toLowerCase()))

      if (missingDefaults.length > 0) {
        await supabase.from('categories').insert(
          missingDefaults.map((name) => ({
            user_id: user.id,
            name,
            is_default: true,
          })),
        )
      }

      const { data: mergedCategories } = await supabase
        .from('categories')
        .select('name')
        .eq('user_id', user.id)
        .order('name', { ascending: true })

      const loadedCategories = ((mergedCategories as Array<{ name: string }> | null) ?? []).map(
        (item) => item.name,
      )
      if (loadedCategories.length > 0) {
        setCategories(loadedCategories)
      }

      // Load every saved transaction (1,000 per request), not just the newest 500.
      const readAll = async (columns: string) => {
        const rows: DbTransaction[] = []
        for (let from = 0; ; from += 1000) {
          const { data, error: pageError } = await supabase!
            .from('transactions')
            .select(columns)
            .eq('user_id', user.id)
            .order('tx_date', { ascending: false })
            .order('id', { ascending: true })
            .range(from, from + 999)
          if (pageError) return { rows, error: pageError as unknown }
          const page = (data as unknown as DbTransaction[] | null) ?? []
          rows.push(...page)
          if (page.length < 1000) break
        }
        return { rows, error: null as unknown }
      }

      // Older databases have no "account" column yet; fall back without it.
      let { rows: txRows, error: txReadError } = await readAll('id, tx_date, description, amount, category_name, source_file, account')
      if (txReadError && isMissingAccountColumn(txReadError)) {
        ;({ rows: txRows, error: txReadError } = await readAll('id, tx_date, description, amount, category_name, source_file'))
      } else if (!txReadError) {
        setAccountsSupported(true)
      }

      if (txReadError) {
        setError('Transactions table is not ready yet. Run the SQL in supabase/schema.sql to enable persistence.')
        setIsLoadingSavedData(false)
        return
      }

      const loadedTransactions = txRows.map((item) => ({
        id: String(item.id),
        date: item.tx_date,
        description: item.description,
        amount: Number(item.amount),
        category: item.category_name,
        source: item.source_file ?? null,
        account: item.account ?? null,
      }))

      setTransactions(loadedTransactions)

      const { data: ruleRows, error: ruleReadError } = await supabase
        .from('payee_rules')
        .select('id, payee_pattern, category_name')
        .eq('user_id', user.id)
        .order('payee_pattern', { ascending: true })

      if (ruleReadError && !isMissingPayeeRulesTableError(ruleReadError)) {
        setError(ruleReadError.message)
      }

      setPayeeRules(((ruleRows as DbPayeeRule[]) ?? []).map((r) => ({
        id: String(r.id),
        payee_pattern: r.payee_pattern,
        category_name: r.category_name,
      })))

      setIsPersistenceReady(true)
      setIsLoadingSavedData(false)
    }

    void loadSavedData()
  }, [dataVersion])

  const displayedTransactions = useMemo(() => {
    const byDate = (a: Transaction, b: Transaction) =>
      oldestFirst ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)
    const term = transactionSearchTerm.trim().toLowerCase()
    if (!term) {
      return [...transactions].sort(byDate)
    }

    const score = (tx: Transaction): number => {
      const description = tx.description.toLowerCase()
      const category = tx.category.toLowerCase()
      const date = tx.date.toLowerCase()

      if (description === term) return 100
      if (description.startsWith(term)) return 80
      if (description.includes(term)) return 60
      if (category.startsWith(term)) return 40
      if (category.includes(term)) return 30
      if (date.includes(term)) return 20
      return 0
    }

    const withMatchState = transactions.map((tx) => {
      const haystack = `${tx.description} ${tx.category} ${tx.date} ${tx.amount} ${tx.source ?? ''} ${tx.account ?? ''}`.toLowerCase()
      const isMatch = haystack.includes(term)
      return { tx, isMatch, rank: score(tx) }
    })

    if (transactionSearchMode === 'filter') {
      return withMatchState
        .filter((entry) => entry.isMatch)
        .sort((a, b) => {
          const diff = b.rank - a.rank
          if (diff !== 0) return diff
          return byDate(a.tx, b.tx)
        })
        .map((entry) => entry.tx)
    }

    return withMatchState
      .sort((a, b) => {
        if (a.isMatch !== b.isMatch) return a.isMatch ? -1 : 1
        const diff = b.rank - a.rank
        if (diff !== 0) return diff
        return byDate(a.tx, b.tx)
      })
      .map((entry) => entry.tx)
  }, [oldestFirst, transactionSearchMode, transactionSearchTerm, transactions])

  // Month headings only make sense when the list is in date order
  // (not when search matches are pinned to the top).
  const showMonthHeadings = !transactionSearchTerm.trim() || transactionSearchMode === 'filter'
  const monthTotals = useMemo(() => {
    const totals = new Map<string, { count: number; spent: number; credits: number }>()
    for (const tx of displayedTransactions) {
      const key = tx.date.slice(0, 7)
      const t = totals.get(key) ?? { count: 0, spent: 0, credits: 0 }
      t.count += 1
      if (tx.amount < 0) t.spent += -tx.amount
      else t.credits += tx.amount
      totals.set(key, t)
    }
    return totals
  }, [displayedTransactions])

  const summarySource = useMemo(
    () => (transactionSearchMode === 'filter' ? displayedTransactions : transactions),
    [displayedTransactions, transactionSearchMode, transactions],
  )

  const totalIncome = useMemo(
    () => summarySource.filter((tx) => tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0),
    [summarySource],
  )

  const totalExpenses = useMemo(
    () => summarySource.filter((tx) => tx.amount < 0).reduce((sum, tx) => sum + tx.amount, 0),
    [summarySource],
  )

  const byCategory = useMemo(() => {
    const map = new Map<string, number>()
    for (const tx of summarySource) {
      map.set(tx.category, (map.get(tx.category) ?? 0) + tx.amount)
    }
    return [...map.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
  }, [summarySource])

  const exportableCategories = useMemo(() => byCategory.map(([category]) => category), [byCategory])

  useEffect(() => {
    setSelectedExportCategories((prev) => prev.filter((category) => exportableCategories.includes(category)))
  }, [exportableCategories])

  // Reads every transaction already saved for this user (not just the 500 shown
  // on screen) so a re-uploaded statement is caught even if it is old.
  const loadDuplicateIndex = async (): Promise<{ index: TransactionIndex; saved: SavedTransaction[] } | null> => {
    if (isPersistenceReady && supabase && userId) {
      const saved: SavedTransaction[] = []
      const pageSize = 1000
      for (let from = 0; ; from += pageSize) {
        const { data, error: readError } = await supabase
          .from('transactions')
          .select('id, tx_date, amount, description, source_file')
          .eq('user_id', userId)
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1)

        if (readError) {
          setError(`Could not check for duplicate statements: ${readError.message}`)
          return null
        }

        const rows = (data as Array<{ id: string | number; tx_date: string; amount: number | string; description: string; source_file: string | null }> | null) ?? []
        for (const row of rows) {
          saved.push({
            id: String(row.id),
            date: row.tx_date,
            amount: Number(row.amount),
            description: row.description,
            source: row.source_file,
          })
        }
        if (rows.length < pageSize) break
      }
      return { index: buildIndex(saved as IndexedTransaction[]), saved }
    }

    const saved = transactions.map((tx) => ({ id: tx.id, date: tx.date, amount: tx.amount, description: tx.description }))
    return { index: buildIndex(saved), saved }
  }

  const handleExtract = async () => {
    if (selectedFiles.length === 0) {
      setError('Choose one or more statement files first (.csv, .tsv, .xlsx, or .pdf).')
      return
    }

    setError('')
    setMessage('')
    setIsExtracting(true)

    try {
      // Enable debug mode for troubleshooting (check browser console)
      ;(window as any).__DEBUG_PARSE__ = true

      // The longest matching pattern wins, so "amazon prime" beats "amazon".
      const applyPayeeRule = (description: string): string | null => {
        const lower = description.toLowerCase()
        let best: PayeeRule | null = null
        for (const rule of payeeRules) {
          const pattern = rule.payee_pattern.toLowerCase()
          if (pattern && lower.includes(pattern) && (!best || pattern.length > best.payee_pattern.length)) {
            best = rule
          }
        }
        return best ? best.category_name : null
      }

      // 1. Read every selected file.
      const prepared: PreparedStatement[] = []
      const unreadable: string[] = []
      const signFixed: string[] = []

      for (const file of selectedFiles) {
        try {
          const extracted = await extractTransactionsFromFile(file)
          // Charges must be negative; some exports (e.g. Amex spreadsheets) write them as positive.
          const { rows: parsed, flipped } = fixSigns(extracted)
          if (flipped) signFixed.push(file.name)
          if (parsed.length === 0) {
            unreadable.push(lastPdfProblem && file.name.toLowerCase().endsWith('.pdf') ? `${file.name} (${lastPdfProblem})` : file.name)
            continue
          }
          const fileAccount = guessAccount(file.name, parsed.filter((tx) => !tx.fromQuicken), transactions)
          prepared.push({
            fileName: file.name,
            rows: parsed.map((tx, index) => {
              const fileCategory = tx.category && tx.category.trim() ? tx.category.trim() : null
              return {
                ...tx,
                source: file.name,
                // Quicken exports name the account on every line ("Chase Freedom",
                // "Hilton Honors Card"); keep it per transaction. Other files use one account.
                account: tx.fromQuicken
                  ? normalizeAccount(tx.account) ?? 'Quicken ledger'
                  : fileAccount,
                id: `${tx.date}-${index}-${Math.random().toString(36).slice(2, 8)}`,
                // Quicken files: Quicken's category is kept as is.
                // Other files: 1) your payee rules, 2) category in the file, 3) heuristic suggestion.
                category: tx.fromQuicken && fileCategory
                  ? fileCategory
                  : applyPayeeRule(tx.description) ?? fileCategory ?? suggestCategory(tx.description, tx.amount),
              }
            }),
          })
        } catch (fileError) {
          console.warn(`Could not read ${file.name}`, fileError)
          unreadable.push(file.name)
        }
      }

      if (prepared.length === 0) {
        setError(
          `No transactions were found in ${unreadable.join(', ')}. Supported formats: CSV, TSV, Excel (.xlsx), and PDF statements. Check the browser console (F12, Console tab) for "[PARSE DEBUG]" logs.`,
        )
        return
      }

      // 2. Compare each statement with what is already saved, and with the
      //    other files in this same upload.
      const loaded = await loadDuplicateIndex()
      if (!loaded) return
      const savedIndex = loaded.index

      const batchIndex = buildIndex([])
      const fresh: PreparedStatement[] = []
      const alreadyLoaded: DuplicateStatement[] = []
      const repeatedInUpload: string[] = []

      for (const statement of prepared) {
        const inUpload = checkStatement(statement.rows, batchIndex)
        if (isDuplicate(inUpload)) {
          repeatedInUpload.push(statement.fileName)
          continue
        }

        const vsSaved = checkStatement(statement.rows, savedIndex)
        if (isDuplicate(vsSaved)) {
          alreadyLoaded.push({ statement, check: vsSaved })
        } else {
          fresh.push(statement)
        }

        statement.rows.forEach((row, index) =>
          addToIndex(batchIndex, { id: `${statement.fileName}#${index}`, date: row.date, amount: row.amount }),
        )
      }

      const notes: string[] = []
      if (repeatedInUpload.length > 0) {
        notes.push(`Skipped ${repeatedInUpload.join(', ')} (same statement selected twice in this upload).`)
      }
      if (unreadable.length > 0) {
        notes.push(`No transactions found in ${unreadable.join(', ')}.`)
      }
      if (signFixed.length > 0) {
        notes.push(`Charges in ${signFixed.join(', ')} were listed as positive numbers and have been made negative.`)
      }

      // 3. Ask before touching anything that is already loaded.
      if (alreadyLoaded.length > 0) {
        setDuplicatePrompt({ fresh, duplicates: alreadyLoaded, notes, saved: loaded.saved })
        return
      }

      reviewTransactionDuplicates(fresh, [], notes, loaded.saved)
    } catch (extractError) {
      console.error(extractError)
      setError('Could not process these files. Supported formats: CSV, TSV, Excel (.xlsx), and text-layer PDFs.')
    } finally {
      setIsExtracting(false)
    }
  }

  // Saves the new statements. Any statement in `reloads` first has its
  // previously loaded copy removed, so reloading never doubles transactions.
  const saveStatements = async (
    fresh: PreparedStatement[],
    reloads: DuplicateStatement[],
    notes: string[],
  ) => {
    const toLoad = [...fresh, ...reloads.map((item) => item.statement)]
    const skippedNote = notes.join(' ')

    if (toLoad.length === 0) {
      setMessage(skippedNote || 'Nothing new to load.')
      return
    }

    const allRows = toLoad.flatMap((statement) => statement.rows)

    const importedCategories = Array.from(new Set(allRows.map((tx) => tx.category.trim()).filter(Boolean)))
    const missingImportedCategories = importedCategories.filter(
      (candidate) => !categories.some((existing) => existing.toLowerCase() === candidate.toLowerCase()),
    )

    if (missingImportedCategories.length > 0) {
      setCategories((prev) => mergeCategories(prev, missingImportedCategories))

      if (isPersistenceReady && supabase && userId) {
        const { error: categoryInsertError } = await supabase.from('categories').insert(
          missingImportedCategories.map((name) => ({
            user_id: userId,
            name,
            is_default: false,
          })),
        )

        if (categoryInsertError && categoryInsertError.code !== '23505') {
          setError(categoryInsertError.message)
        }
      }
    }

    const idsToReplace = reloads.flatMap((item) => item.check.matchedIds)
    const replacedIdSet = new Set(idsToReplace)

    if (isPersistenceReady && supabase && userId) {
      for (let i = 0; i < idsToReplace.length; i += 200) {
        const chunk = idsToReplace.slice(i, i + 200)
        const { error: deleteError } = await supabase
          .from('transactions')
          .delete()
          .in('id', chunk)
          .eq('user_id', userId)

        if (deleteError) {
          setError(`Could not remove the earlier copy before reloading: ${deleteError.message}`)
          return
        }
      }

      const payload = toLoad.flatMap((statement) =>
        statement.rows.map((tx) => ({
          user_id: userId,
          tx_date: tx.date,
          description: tx.description,
          amount: tx.amount,
          category_name: tx.category,
          source_file: statement.fileName,
          ...(accountsSupported ? { account: tx.account ?? null } : {}),
        })),
      )

      const { data: insertedRows, error: insertError } = await supabase
        .from('transactions')
        .insert(payload)
        .select(accountsSupported ? 'id, tx_date, description, amount, category_name, source_file, account' : 'id, tx_date, description, amount, category_name, source_file')

      if (insertError) {
        setError(insertError.message)
        return
      }

      const guessedBySource = new Map(toLoad.map((statement) => [statement.fileName, statement.rows[0]?.account ?? null]))
      const persistedTransactions = ((insertedRows as unknown as DbTransaction[]) ?? []).map((item) => ({
        id: String(item.id),
        date: item.tx_date,
        description: item.description,
        amount: Number(item.amount),
        category: item.category_name,
        source: item.source_file ?? null,
        account: item.account ?? guessedBySource.get(item.source_file ?? '') ?? null,
      }))

      setTransactions((prev) =>
        sortTransactionsDescending([
          ...persistedTransactions,
          ...prev.filter((tx) => !replacedIdSet.has(String(tx.id))),
        ]),
      )
    } else {
      setTransactions((prev) =>
        sortTransactionsDescending([...allRows, ...prev.filter((tx) => !replacedIdSet.has(tx.id))]),
      )
    }

    const loadedNames = toLoad.map((statement) => statement.fileName)
    const parts = [
      `Loaded ${allRows.length} transaction${allRows.length === 1 ? '' : 's'} from ${loadedNames.length} statement${loadedNames.length === 1 ? '' : 's'}.`,
    ]
    if (reloads.length > 0) {
      parts.push(`Reloaded ${reloads.map((item) => item.statement.fileName).join(', ')} (earlier copy replaced).`)
    }
    if (!(isPersistenceReady && supabase && userId)) {
      parts.push('Local mode: configure Supabase tables to persist data.')
    }
    if (skippedNote) parts.push(skippedNote)
    setMessage(parts.join(' '))

    setSelectedFiles([])
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  // Looks for individual transactions in the new files that are already loaded
  // (for example card charges that also appear in a Quicken register). If any
  // are found they are marked for deletion and shown for review before saving.
  const reviewTransactionDuplicates = (
    fresh: PreparedStatement[],
    reloads: DuplicateStatement[],
    notes: string[],
    saved: SavedTransaction[],
  ) => {
    const pool: SavedTransaction[] = [...saved]
    const marked: MarkedDuplicate[] = []

    for (const statement of fresh) {
      const matches = findDuplicateTransactions(statement.rows, pool)
      const matchedIndexes = new Set(matches.map((m) => m.newIndex))
      for (const match of matches) {
        marked.push({
          key: `${statement.fileName}#${match.newIndex}`,
          fileName: statement.fileName,
          rowIndex: match.newIndex,
          incoming: statement.rows[match.newIndex],
          existing: match.saved,
          dayGap: match.dayGap,
        })
      }
      // Later files in the same upload are also checked against this one.
      statement.rows.forEach((row, index) => {
        if (!matchedIndexes.has(index)) {
          pool.push({ id: `${statement.fileName}#${index}`, date: row.date, amount: row.amount, description: row.description, source: statement.fileName })
        }
      })
    }

    if (marked.length === 0) {
      void saveStatements(fresh, reloads, notes)
      return
    }

    setKeptDuplicates(new Set())
    setTransactionReview({ fresh, reloads, notes, marked })
  }

  const handleConfirmTransactionReview = async () => {
    if (!transactionReview) return
    const { fresh, reloads, notes, marked } = transactionReview
    const toDelete = marked.filter((item) => !keptDuplicates.has(item.key))
    const dropByFile = new Map<string, Set<number>>()
    for (const item of toDelete) {
      const set = dropByFile.get(item.fileName) ?? new Set<number>()
      set.add(item.rowIndex)
      dropByFile.set(item.fileName, set)
    }
    const trimmed = fresh.map((statement) => ({
      ...statement,
      rows: statement.rows.filter((_, index) => !dropByFile.get(statement.fileName)?.has(index)),
    }))

    setTransactionReview(null)
    setIsExtracting(true)
    try {
      const deletedNote = toDelete.length > 0
        ? `Deleted ${toDelete.length} duplicate transaction${toDelete.length === 1 ? '' : 's'} already loaded from another source.`
        : ''
      await saveStatements(trimmed.filter((statement) => statement.rows.length > 0), reloads, deletedNote ? [deletedNote, ...notes] : notes)
    } finally {
      setIsExtracting(false)
    }
  }

  const toggleKeepDuplicate = (key: string) => {
    setKeptDuplicates((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleDuplicateDecision = async (reload: boolean) => {
    if (!duplicatePrompt) return
    const { fresh, duplicates, notes } = duplicatePrompt
    setDuplicatePrompt(null)
    setIsExtracting(true)
    try {
      if (reload) {
        reviewTransactionDuplicates(fresh, duplicates, notes, duplicatePrompt.saved)
      } else {
        const skipped = `Skipped ${duplicates.length} statement${duplicates.length === 1 ? '' : 's'} already loaded: ${duplicates
          .map((item) => item.statement.fileName)
          .join(', ')}.`
        reviewTransactionDuplicates(fresh, [], [skipped, ...notes], duplicatePrompt.saved)
      }
    } finally {
      setIsExtracting(false)
    }
  }

  const handleAddCategory = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const candidate = newCategory.trim()
    if (!candidate) {
      return
    }

    const exists = categories.some((category) => category.toLowerCase() === candidate.toLowerCase())
    if (exists) {
      setNewCategory('')
      return
    }

    if (isPersistenceReady && supabase && userId) {
      const { error: insertError } = await supabase.from('categories').insert({
        user_id: userId,
        name: candidate,
        is_default: false,
      })

      if (insertError) {
        setError(insertError.message)
        return
      }
    }

    setCategories((prev) => [...prev, candidate])
    setMessage(`Category "${candidate}" added.`)
    setNewCategory('')
  }

  
  const handleSavePayeeRule = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setMessage('')

    const pattern = payeeSearch.trim()
    const category = payeeRuleCategory.trim()
    if (!pattern || !category) {
      setError('Enter a payee and select a category before saving.')
      return
    }

    setIsSavingPayeeRule(true)

    const existing = payeeRules.find((r) => r.payee_pattern.toLowerCase() === pattern.toLowerCase())

    try {
      if (isPersistenceReady && supabase && userId) {
        if (existing) {
          const { error: updateError } = await supabase
            .from('payee_rules')
            .update({ category_name: category })
            .eq('id', existing.id)
            .eq('user_id', userId)

          if (updateError && !isMissingPayeeRulesTableError(updateError)) {
            setError(updateError.message)
            return
          }

          setPayeeRules((prev) =>
            prev.map((r) =>
              r.id === existing.id || r.payee_pattern.toLowerCase() === pattern.toLowerCase()
                ? { ...r, category_name: category }
                : r,
            ),
          )
        } else {
          const { data, error: insertError } = await supabase
            .from('payee_rules')
            .insert({ user_id: userId, payee_pattern: pattern, category_name: category })
            .select('id, payee_pattern, category_name')
            .single()

          if (insertError && !isMissingPayeeRulesTableError(insertError)) {
            setError(insertError.message)
            return
          }

          if (data) {
            const row = data as DbPayeeRule
            setPayeeRules((prev) => [
              ...prev,
              { id: String(row.id), payee_pattern: row.payee_pattern, category_name: row.category_name },
            ])
          } else {
            setPayeeRules((prev) => [
              ...prev,
              { id: `local-${Date.now()}`, payee_pattern: pattern, category_name: category },
            ])
            setMessage('Rule saved locally. Run the payee_rules SQL to persist rules in Supabase.')
          }
        }
      } else {
        if (existing) {
          setPayeeRules((prev) =>
            prev.map((r) =>
              r.payee_pattern.toLowerCase() === pattern.toLowerCase() ? { ...r, category_name: category } : r,
            ),
          )
        } else {
          setPayeeRules((prev) => [
            ...prev,
            { id: `local-${Date.now()}`, payee_pattern: pattern, category_name: category },
          ])
        }
      }

      setMessage((prev) => prev || `Rule saved: "${pattern}" -> ${category}`)
      setPayeeSearch('')
      setPayeeRuleCategory('')
    } finally {
      setIsSavingPayeeRule(false)
    }
  }

  const handleDeletePayeeRule = async (rule: PayeeRule) => {
    if (isPersistenceReady && supabase && userId) {
      const { error: deleteError } = await supabase
        .from('payee_rules')
        .delete()
        .eq('id', rule.id)
        .eq('user_id', userId)
      if (deleteError) { setError(deleteError.message); return }
    }
    setPayeeRules((prev) => prev.filter((r) => r.id !== rule.id))
  }

  const handleSignOut = async () => {
    if (!supabase) {
      return
    }
    await supabase.auth.signOut()
  }

  // Saves (or updates) a payee rule so future uploads from this payee get this category.
  const rememberPayeeCategory = async (description: string, category: string): Promise<string | null> => {
    const pattern = payeePatternFor(description)
    if (!pattern) return null

    const existing = payeeRules.find((r) => r.payee_pattern.toLowerCase() === pattern.toLowerCase())
    if (existing && existing.category_name === category) return pattern

    if (isPersistenceReady && supabase && userId) {
      if (existing) {
        const { error: updateError } = await supabase
          .from('payee_rules')
          .update({ category_name: category })
          .eq('user_id', userId)
          .eq('payee_pattern', existing.payee_pattern)
        if (updateError && !isMissingPayeeRulesTableError(updateError)) {
          setError(`Category changed, but the rule for future uploads was not saved: ${updateError.message}`)
          return null
        }
      } else {
        const { data, error: insertError } = await supabase
          .from('payee_rules')
          .insert({ user_id: userId, payee_pattern: pattern, category_name: category })
          .select('id, payee_pattern, category_name')
          .single()
        if (insertError && !isMissingPayeeRulesTableError(insertError)) {
          setError(`Category changed, but the rule for future uploads was not saved: ${insertError.message}`)
          return null
        }
        if (data) {
          const row = data as DbPayeeRule
          setPayeeRules((prev) => [...prev, { id: String(row.id), payee_pattern: row.payee_pattern, category_name: row.category_name }])
          return pattern
        }
      }
    }

    setPayeeRules((prev) =>
      existing
        ? prev.map((r) => (r.id === existing.id ? { ...r, category_name: category } : r))
        : [...prev, { id: `local-${Date.now()}`, payee_pattern: pattern, category_name: category }],
    )
    return pattern
  }

  const applyCategoryChange = async (
    transactionId: string,
    payee: string,
    newCategory: string,
    applyToAll: boolean,
  ) => {
    setError('')
    setApplyingCategoryChange(true)

    try {
      const ids = applyToAll
        ? transactions.filter((tx) => tx.description.toLowerCase() === payee.toLowerCase()).map((tx) => tx.id)
        : [transactionId]

      if (isPersistenceReady && supabase && userId) {
        const { error: updateError } = await supabase
          .from('transactions')
          .update({ category_name: newCategory })
          .in('id', ids)
          .eq('user_id', userId)

        if (updateError) {
          setError(updateError.message)
          return
        }
      }

      const idSet = new Set(ids)
      setTransactions((prev) => prev.map((tx) => (idSet.has(tx.id) ? { ...tx, category: newCategory } : tx)))

      const pattern = await rememberPayeeCategory(payee, newCategory)
      const changed = applyToAll
        ? `Updated ${ids.length} transaction${ids.length === 1 ? '' : 's'} for "${payee}" to ${newCategory}.`
        : `Changed to ${newCategory}.`
      setMessage(pattern ? `${changed} Future uploads matching "${pattern}" will use ${newCategory}.` : changed)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setCategoryChangeModal(null)
      setApplyingCategoryChange(false)
    }
  }

  const handleCategoryChange = (transactionId: string, newCategory: string) => {
    const transaction = transactions.find((tx) => tx.id === transactionId)
    if (!transaction || transaction.category === newCategory) return

    const payee = transaction.description
    const matchingCount = transactions.filter((tx) =>
      tx.description.toLowerCase() === payee.toLowerCase() && tx.category !== newCategory,
    ).length

    // Only one transaction from this payee: just change it, no pop-up.
    if (matchingCount <= 1) {
      void applyCategoryChange(transactionId, payee, newCategory, false)
      return
    }

    setCategoryChangeModal({
      transactionId,
      payee,
      oldCategory: transaction.category,
      newCategory,
      matchingCount,
    })
  }

  const handleConfirmCategoryChange = async (applyToAll: boolean) => {
    if (!categoryChangeModal) return
    const { transactionId, payee, newCategory } = categoryChangeModal
    await applyCategoryChange(transactionId, payee, newCategory, applyToAll)
  }

  // Sets the account for every transaction loaded from one file.
  const handleAccountChange = async (source: string | null | undefined, account: string) => {
    if (!source) return
    let next = account
    if (account === '__other__') {
      const typed = window.prompt('Account name (for example "Chase checking"):')?.trim()
      if (!typed) return
      next = typed
    }
    const value = next === UNASSIGNED ? null : next
    const count = transactions.filter((tx) => tx.source === source).length

    if (isPersistenceReady && supabase && userId && accountsSupported) {
      const { error: updateError } = await supabase
        .from('transactions')
        .update({ account: value })
        .eq('user_id', userId)
        .eq('source_file', source)
      if (updateError) {
        setError(updateError.message)
        return
      }
    }

    setTransactions((prev) => prev.map((tx) => (tx.source === source ? { ...tx, account: value } : tx)))
    setMessage(
      `Set ${count} transaction${count === 1 ? '' : 's'} from "${source}" to ${value ?? UNASSIGNED}.` +
        (accountsSupported ? '' : ' (Not saved yet: the database needs its account column added.)'),
    )
  }

  const accountChoices = useMemo(() => {
    const seen = new Set<string>(ACCOUNT_OPTIONS)
    for (const tx of transactions) if (tx.account) seen.add(tx.account)
    return [...seen]
  }, [transactions])

  const handleCancelCategoryChange = () => {
    setCategoryChangeModal(null)
  }

  const inExportRange = (tx: Transaction) =>
    (!exportFrom || tx.date >= exportFrom) && (!exportTo || tx.date <= exportTo)

  // Counts and totals per category inside the chosen date range, for the export panel.
  const exportCategoryStats = useMemo(() => {
    const stats = new Map<string, { count: number; total: number }>()
    for (const tx of summarySource) {
      if ((exportFrom && tx.date < exportFrom) || (exportTo && tx.date > exportTo)) continue
      const s = stats.get(tx.category) ?? { count: 0, total: 0 }
      s.count += 1
      s.total += tx.amount
      stats.set(tx.category, s)
    }
    return stats
  }, [summarySource, exportFrom, exportTo])

  const exportPreview = useMemo(() => {
    let count = 0
    let total = 0
    for (const category of selectedExportCategories) {
      const s = exportCategoryStats.get(category)
      if (s) {
        count += s.count
        total += s.total
      }
    }
    return { count, total }
  }, [exportCategoryStats, selectedExportCategories])

  const setExportPreset = (preset: 'all' | 'this-year' | 'last-year' | 'this-month' | 'last-month') => {
    const now = new Date()
    const y = now.getFullYear()
    const m = now.getMonth()
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    if (preset === 'all') {
      setExportFrom('')
      setExportTo('')
    } else if (preset === 'this-year') {
      setExportFrom(`${y}-01-01`)
      setExportTo(`${y}-12-31`)
    } else if (preset === 'last-year') {
      setExportFrom(`${y - 1}-01-01`)
      setExportTo(`${y - 1}-12-31`)
    } else if (preset === 'this-month') {
      setExportFrom(iso(new Date(y, m, 1)))
      setExportTo(iso(new Date(y, m + 1, 0)))
    } else {
      setExportFrom(iso(new Date(y, m - 1, 1)))
      setExportTo(iso(new Date(y, m, 0)))
    }
  }

  const exportRangeLabel = () => {
    if (!exportFrom && !exportTo) return 'all-dates'
    return `${exportFrom || 'start'}-to-${exportTo || 'end'}`
  }

  const buildGroupedExportRows = (categoriesToExport: string[]) => {
    const grouped = new Map<string, Transaction[]>()
    for (const category of categoriesToExport) grouped.set(category, [])
    for (const tx of summarySource) {
      if (!inExportRange(tx)) continue
      if (!grouped.has(tx.category)) continue
      const arr = grouped.get(tx.category) ?? []
      arr.push(tx)
      grouped.set(tx.category, arr)
    }

    const rows: string[] = ['Date,Description,Amount,Category,Account,Source']
    for (const [cat, txs] of grouped) {
      if (txs.length === 0) continue
      const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date))
      for (const tx of sorted) {
        rows.push(`${tx.date},${escCsv(tx.description)},${tx.amount.toFixed(2)},${escCsv(cat)},${escCsv(tx.account ?? UNASSIGNED)},${escCsv(sourceLabel(tx.source))}`)
      }
      const subtotal = txs.reduce((s, t) => s + t.amount, 0)
      rows.push(`SUBTOTAL – ${cat},,${subtotal.toFixed(2)},,,`)
      rows.push('')
    }

    return rows
  }

  const handleExportCategory = (category: string) => {
    const txs = summarySource
      .filter((tx) => tx.category === category)
      .sort((a, b) => a.date.localeCompare(b.date))
    if (txs.length === 0) return

    const rows: string[] = ['Date,Description,Amount,Category,Account,Source']
    for (const tx of txs) {
      rows.push(`${tx.date},${escCsv(tx.description)},${tx.amount.toFixed(2)},${escCsv(category)},${escCsv(tx.account ?? UNASSIGNED)},${escCsv(sourceLabel(tx.source))}`)
    }
    const total = txs.reduce((s, t) => s + t.amount, 0)
    rows.push(`TOTAL – ${category},,${total.toFixed(2)},,,`)

    const blob = new Blob([rows.join('\n')], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleToggleExportCategory = (category: string) => {
    setSelectedExportCategories((prev) =>
      prev.includes(category) ? prev.filter((value) => value !== category) : [...prev, category],
    )
  }

  const handleExportSelectedCategories = () => {
    if (selectedExportCategories.length === 0 || exportPreview.count === 0) return

    const rows = buildGroupedExportRows(selectedExportCategories)
    const grandTotal = exportPreview.total
    rows.push(`GRAND TOTAL,,${grandTotal.toFixed(2)},,,`)

    const blob = new Blob([rows.join('\n')], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const categoryPart =
      selectedExportCategories.length === exportableCategories.length
        ? 'all-categories'
        : slugifyFilePart(selectedExportCategories.join('-')).slice(0, 60)
    a.download = `transactions-${categoryPart}-${exportRangeLabel()}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleHardSaveToCloud = async () => {
    setError('')
    setMessage('')

    const categoryCandidates = Array.from(
      new Set(categories.map((value) => value.trim()).filter(Boolean)),
    )

    if (transactions.length === 0 && categoryCandidates.length === 0 && payeeRules.length === 0) {
      setError('No analyzer data to hard save yet.')
      return
    }

    if (!isSupabaseConfigured || !supabase || !userId) {
      setError('Hard save needs an active Supabase session. Sign in first.')
      return
    }

    setIsHardSaving(true)

    try {
      // Sync categories first so referenced category names exist before rule/transaction writes.
      const { data: existingCategoryRows, error: categoryReadError } = await supabase
        .from('categories')
        .select('name')
        .eq('user_id', userId)

      if (categoryReadError) {
        setError(categoryReadError.message)
        return
      }

      const existingCategoryNames = new Set(
        (((existingCategoryRows as Array<{ name: string }> | null) ?? []).map((row) => row.name.toLowerCase())),
      )

      const categoriesToInsert = categoryCandidates
        .filter((name) => !existingCategoryNames.has(name.toLowerCase()))
        .map((name) => ({
          user_id: userId,
          name,
          is_default: BASE_CATEGORIES.some((base) => base.toLowerCase() === name.toLowerCase()),
        }))

      if (categoriesToInsert.length > 0) {
        const { error: categoryInsertError } = await supabase.from('categories').insert(categoriesToInsert)
        if (categoryInsertError && categoryInsertError.code !== '23505') {
          setError(categoryInsertError.message)
          return
        }
      }

      let insertedRules = 0
      let updatedRules = 0

      if (payeeRules.length > 0) {
        const { data: existingRuleRows, error: ruleReadError } = await supabase
          .from('payee_rules')
          .select('id, payee_pattern, category_name')
          .eq('user_id', userId)

        if (ruleReadError && !isMissingPayeeRulesTableError(ruleReadError)) {
          setError(ruleReadError.message)
          return
        }

        if (!ruleReadError) {
          const existingRuleMap = new Map(
            (((existingRuleRows as Array<{ id: string; payee_pattern: string; category_name: string }> | null) ?? [])
              .map((row) => [row.payee_pattern.toLowerCase(), row])),
          )

          const rulesToInsert = payeeRules
            .filter((rule) => !existingRuleMap.has(rule.payee_pattern.toLowerCase()))
            .map((rule) => ({
              user_id: userId,
              payee_pattern: rule.payee_pattern,
              category_name: rule.category_name,
            }))

          const rulesToUpdate = payeeRules
            .filter((rule) => {
              const existingRule = existingRuleMap.get(rule.payee_pattern.toLowerCase())
              return (
                existingRule &&
                existingRule.category_name.trim().toLowerCase() !== rule.category_name.trim().toLowerCase()
              )
            })

          if (rulesToInsert.length > 0) {
            const { error: ruleInsertError } = await supabase.from('payee_rules').insert(rulesToInsert)
            if (ruleInsertError && !isMissingPayeeRulesTableError(ruleInsertError)) {
              setError(ruleInsertError.message)
              return
            }
            if (!ruleInsertError) insertedRules = rulesToInsert.length
          }

          for (const rule of rulesToUpdate) {
            const { error: ruleUpdateError } = await supabase
              .from('payee_rules')
              .update({ category_name: rule.category_name })
              .eq('user_id', userId)
              .eq('payee_pattern', rule.payee_pattern)

            if (ruleUpdateError && !isMissingPayeeRulesTableError(ruleUpdateError)) {
              setError(ruleUpdateError.message)
              return
            }

            if (!ruleUpdateError) updatedRules += 1
          }
        }
      }

      const signature = (row: {
        tx_date: string
        description: string
        amount: number
        category_name: string
      }): string => {
        return [
          row.tx_date,
          row.description.trim().toLowerCase(),
          row.amount.toFixed(2),
          row.category_name.trim().toLowerCase(),
        ].join('|')
      }

      const existing = new Set<string>()
      const pageSize = 1000

      for (let from = 0; ; from += pageSize) {
        const to = from + pageSize - 1
        const { data, error: readError } = await supabase
          .from('transactions')
          .select('tx_date, description, amount, category_name')
          .eq('user_id', userId)
          .range(from, to)

        if (readError) {
          setError(readError.message)
          return
        }

        const rows = ((data as Array<{
          tx_date: string
          description: string
          amount: number
          category_name: string
        }> | null) ?? [])

        for (const row of rows) {
          existing.add(signature(row))
        }

        if (rows.length < pageSize) break
      }

      const payload = transactions
        .map((tx) => ({
          user_id: userId,
          tx_date: tx.date,
          description: tx.description,
          amount: tx.amount,
          category_name: tx.category,
          source_file: tx.source ?? 'manual-hard-save',
        }))
        .filter((row) => !existing.has(signature(row)))

      if (payload.length === 0) {
        const categoryLabel = `${categoriesToInsert.length} categor${categoriesToInsert.length === 1 ? 'y' : 'ies'}`
        const ruleLabel = `${insertedRules + updatedRules} payee rule${insertedRules + updatedRules === 1 ? '' : 's'}`
        setMessage(
          `Hard save complete. No new transactions were needed; synced ${categoryLabel} and ${ruleLabel} to offsite backup.`,
        )
        return
      }

      const { error: insertError } = await supabase.from('transactions').insert(payload)
      if (insertError) {
        setError(insertError.message)
        return
      }

      const txLabel = `${payload.length} transaction${payload.length === 1 ? '' : 's'}`
      const categoryLabel = `${categoriesToInsert.length} categor${categoriesToInsert.length === 1 ? 'y' : 'ies'}`
      const ruleLabel = `${insertedRules + updatedRules} payee rule${insertedRules + updatedRules === 1 ? '' : 's'}`
      setMessage(`Hard save complete. Synced ${txLabel}, ${categoryLabel}, and ${ruleLabel} to your offsite server.`)
    } finally {
      setIsHardSaving(false)
    }
  }

  const handleEraseAllTransactions = async () => {
    if (transactions.length === 0) return

    const confirmed = window.confirm('Erase all transactions? This cannot be undone.')
    if (!confirmed) return

    setError('')
    setMessage('')

    if (isPersistenceReady && supabase && userId) {
      const { error: deleteError } = await supabase
        .from('transactions')
        .delete()
        .eq('user_id', userId)

      if (deleteError) {
        setError(deleteError.message)
        return
      }
    }

    setTransactions([])
    setTransactionSearchTerm('')
    setSelectedFiles([])
    if (fileInputRef.current) fileInputRef.current.value = ''
    setMessage('All transactions erased.')
  }

  return (
    <main className="page">
      <header className="page-header">
        <h1>Analyzer</h1>
        <nav className="page-nav">
          <Link to="/reports">Reports</Link>
          <Link to="/tax">Tax report</Link>
          <Link to="/dashboard">Back to Dashboard</Link>
          <button type="button" className="secondary" onClick={handleSignOut}>
            Sign Out
          </button>
        </nav>
      </header>

      <section className="card">
        <h2>Statement Upload</h2>
        <p className="muted">Upload one or more CSV, TSV, Excel (.xlsx), PDF, or Quicken (.qif) files to extract transactions automatically. Statements and individual transactions that were already loaded are flagged before anything is saved.</p>
        {isLoadingSavedData ? <p className="muted">Loading your saved data...</p> : null}
        {!isLoadingSavedData && isPersistenceReady ? (
          <p className="muted">Persistence is active. Extracted transactions are saved to Supabase.</p>
        ) : null}
        {!isLoadingSavedData && !isPersistenceReady ? (
          <p className="muted">Persistence is not active yet. Data will remain local until Supabase tables are created.</p>
        ) : null}

        <div className="upload-row">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".csv,.tsv,.txt,.xlsx,.pdf,.qif,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/pdf"
            onChange={(event) => setSelectedFiles(Array.from(event.target.files ?? []))}
          />
          <button type="button" onClick={handleExtract} disabled={isExtracting}>
            {isExtracting ? 'Extracting...' : 'Extract Transactions'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={handleHardSaveToCloud}
            disabled={isHardSaving || transactions.length === 0}
          >
            {isHardSaving ? 'Hard Saving...' : 'Hard Save to Cloud'}
          </button>
        </div>

        {selectedFiles.length > 0 ? (
          <p className="muted">
            Selected {selectedFiles.length === 1 ? 'file' : `${selectedFiles.length} files`}:{' '}
            {selectedFiles.map((file) => file.name).join(', ')}
          </p>
        ) : null}
        {error ? <p className="status error">{error}</p> : null}
        {message ? <p className="status success">{message}</p> : null}
      </section>

      <section className="card">
        <h2>Categories</h2>
        <p className="muted">Use defaults below or add your own category labels.</p>

        <form className="inline-form" onSubmit={handleAddCategory}>
          <input
            type="text"
            placeholder="Add custom category"
            value={newCategory}
            onChange={(event) => setNewCategory(event.target.value)}
          />
          <button type="submit">Add Category</button>
        </form>

        <div className="pill-list">
          {categories.map((category) => (
            <span key={category} className="pill">
              {category}
            </span>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Payee Rules</h2>
        <p className="muted">Assign a category to a payee name. All future uploads matching that payee will use this category automatically.</p>

        <form className="inline-form" onSubmit={handleSavePayeeRule}>
          <input
            type="text"
            placeholder="Payee name (e.g. Amazon, Starbucks)"
            value={payeeSearch}
            onChange={(e) => setPayeeSearch(e.target.value)}
            list="payee-suggestions"
          />
          <datalist id="payee-suggestions">
            {[...new Set(transactions.map((tx) => tx.description))].map((desc) => (
              <option key={desc} value={desc} />
            ))}
          </datalist>
          <select
            value={payeeRuleCategory}
            onChange={(e) => setPayeeRuleCategory(e.target.value)}
          >
            <option value="">Select category...</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
          <button type="submit" disabled={isSavingPayeeRule || !payeeSearch.trim() || !payeeRuleCategory}>
            {isSavingPayeeRule ? 'Saving...' : 'Save Rule'}
          </button>
        </form>

        {error ? <p className="status error">{error}</p> : null}
        {message ? <p className="status success">{message}</p> : null}

        {payeeRules.length > 0 ? (
          <div className="rules-toggle">
            <button type="button" className="secondary" onClick={() => setShowRules((v) => !v)} aria-expanded={showRules}>
              {showRules ? 'Hide saved rules' : `Show saved rules (${payeeRules.length})`}
            </button>
            {showRules ? (
              <input
                type="search"
                placeholder="Find a rule by payee or category"
                value={ruleFilter}
                onChange={(e) => setRuleFilter(e.target.value)}
              />
            ) : null}
          </div>
        ) : null}

        {payeeRules.length > 0 && showRules ? (
          <table className="payee-rules-table">
            <thead>
              <tr>
                <th>Payee Pattern</th>
                <th>Category</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {payeeRules
                .filter((rule) => {
                  const f = ruleFilter.trim().toLowerCase()
                  return !f || rule.payee_pattern.toLowerCase().includes(f) || rule.category_name.toLowerCase().includes(f)
                })
                .map((rule) => (
                <tr key={rule.id}>
                  <td>{rule.payee_pattern}</td>
                  <td>{rule.category_name}</td>
                  <td>
                    <button
                      type="button"
                      className="danger-small"
                      onClick={() => handleDeletePayeeRule(rule)}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : payeeRules.length === 0 ? (
          <p className="muted">No payee rules yet.</p>
        ) : null}
      </section>

      <section className="card">
        <h2>Transaction Results</h2>
        <p className="muted">
          {transactions.length === 0
            ? 'No extracted transactions yet.'
            : transactionSearchTerm.trim() && transactionSearchMode === 'filter'
              ? `${displayedTransactions.length} of ${transactions.length} transaction${transactions.length === 1 ? '' : 's'} (filtered)`
              : `${transactions.length} transaction${transactions.length === 1 ? '' : 's'} total`}
        </p>

        <div className="inline-form">
          <input
            type="text"
            placeholder="Search transactions (payee, category, date, amount, account, source)"
            value={transactionSearchTerm}
            onChange={(event) => setTransactionSearchTerm(event.target.value)}
          />
          <select
            value={transactionSearchMode}
            onChange={(event) => setTransactionSearchMode(event.target.value as 'pin' | 'filter')}
            aria-label="Search mode"
          >
            <option value="pin">Pin matches to top</option>
            <option value="filter">Show matches only</option>
          </select>
          <button type="button" className="secondary" onClick={() => setTransactionSearchTerm('')}>
            Clear
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (selectedExportCategories.length === 0) setSelectedExportCategories(exportableCategories)
              setExportPanelOpen(true)
            }}
            disabled={summarySource.length === 0}
          >
            Export…
          </button>
          <button
            type="button"
            className="danger"
            onClick={handleEraseAllTransactions}
            disabled={transactions.length === 0}
          >
            Erase All
          </button>
        </div>

        {displayedTransactions.length > 0 ? (
          <>
            <div className="stats-grid">
              <div className="stat-box">
                <span className="label">Income</span>
                <strong>{formatAmount(totalIncome)}</strong>
              </div>
              <div className="stat-box">
                <span className="label">Expenses</span>
                <strong>{formatAmount(totalExpenses)}</strong>
              </div>
              <div className="stat-box">
                <span className="label">Net</span>
                <strong>{formatAmount(totalIncome + totalExpenses)}</strong>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>
                      <button
                        type="button"
                        className="sort-header"
                        onClick={() => setOldestFirst((v) => !v)}
                        title={oldestFirst ? 'Showing oldest first. Click for newest first.' : 'Showing newest first. Click for oldest first.'}
                      >
                        Date {oldestFirst ? '↑' : '↓'}
                      </button>
                    </th>
                    <th>Description</th>
                    <th>Amount</th>
                    <th>Category</th>
                    <th>Account</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedTransactions.map((tx, index) => {
                    const month = tx.date.slice(0, 7)
                    const newMonth = showMonthHeadings && (index === 0 || displayedTransactions[index - 1].date.slice(0, 7) !== month)
                    const totals = monthTotals.get(month)
                    return (
                    <Fragment key={tx.id}>
                    {newMonth && (
                      <tr className="month-row">
                        <td colSpan={6}>
                          <span className="month-name">{formatMonth(month)}</span>
                          {totals && (
                            <span className="month-stats">
                              {totals.count} transaction{totals.count === 1 ? '' : 's'} · Spent {formatAmount(totals.spent)}
                              {totals.credits > 0 ? ` · Credits ${formatAmount(totals.credits)}` : ''}
                            </span>
                          )}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td>{tx.date}</td>
                      <td>{tx.description}</td>
                      <td className={tx.amount < 0 ? 'negative' : 'positive'}>{formatAmount(tx.amount)}</td>
                      <td>
                        <select
                          value={tx.category}
                          onChange={(event) => handleCategoryChange(tx.id, event.target.value)}
                        >
                          {categories.map((category) => (
                            <option key={category} value={category}>
                              {category}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          className={`account-select${tx.account ? '' : ' unassigned'}`}
                          value={tx.account ?? UNASSIGNED}
                          onChange={(event) => void handleAccountChange(tx.source, event.target.value)}
                          title="Changes the account for every transaction from this file"
                          disabled={!tx.source}
                        >
                          <option value={UNASSIGNED}>{UNASSIGNED}</option>
                          {accountChoices.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                          <option value="__other__">Other…</option>
                        </select>
                      </td>
                      <td className="source-cell" title={sourceLabel(tx.source)}>
                        {sourceLabel(tx.source)}
                      </td>
                    </tr>
                    </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="category-summary">
              <div className="category-summary-header">
                <div>
                  <h3>Category Totals</h3>
                  <p className="muted category-summary-note">Tick categories here or in Export… (above the list) to choose what goes into an export.</p>
                </div>
                <div className="category-summary-tools">
                  <button
                    type="button"
                    className="secondary small-button"
                    onClick={() => setSelectedExportCategories(exportableCategories)}
                    disabled={exportableCategories.length === 0}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    className="secondary small-button"
                    onClick={() => setSelectedExportCategories([])}
                    disabled={selectedExportCategories.length === 0}
                  >
                    Clear
                  </button>
                </div>
              </div>
              <ul>
                {byCategory.map(([category, amount]) => (
                  <li key={category}>
                    <label className="category-export-option">
                      <input
                        type="checkbox"
                        checked={selectedExportCategories.includes(category)}
                        onChange={() => handleToggleExportCategory(category)}
                      />
                      <span>{category}</span>
                    </label>
                    <div className="category-row-actions">
                      <strong>{formatAmount(amount)}</strong>
                      <button
                        type="button"
                        className="export-small"
                        onClick={() => handleExportCategory(category)}
                      >
                        Export
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </>
        ) : null}
      </section>

      {exportPanelOpen && (
        <div className="modal-overlay" onClick={() => setExportPanelOpen(false)}>
          <div className="modal-content modal-wide export-panel" onClick={(e) => e.stopPropagation()}>
            <h3>Export transactions</h3>

            <h4>Date range</h4>
            <div className="export-dates">
              <label>
                From
                <input type="date" value={exportFrom} max={exportTo || undefined} onChange={(e) => setExportFrom(e.target.value)} />
              </label>
              <label>
                To
                <input type="date" value={exportTo} min={exportFrom || undefined} onChange={(e) => setExportTo(e.target.value)} />
              </label>
            </div>
            <div className="export-presets">
              <button type="button" className="secondary small-button" onClick={() => setExportPreset('all')}>All dates</button>
              <button type="button" className="secondary small-button" onClick={() => setExportPreset('this-year')}>This year</button>
              <button type="button" className="secondary small-button" onClick={() => setExportPreset('last-year')}>Last year</button>
              <button type="button" className="secondary small-button" onClick={() => setExportPreset('this-month')}>This month</button>
              <button type="button" className="secondary small-button" onClick={() => setExportPreset('last-month')}>Last month</button>
            </div>

            <div className="export-cat-header">
              <h4>Categories</h4>
              <div>
                <button type="button" className="secondary small-button" onClick={() => setSelectedExportCategories(exportableCategories)}>Select all</button>
                <button type="button" className="secondary small-button" onClick={() => setSelectedExportCategories([])}>Clear</button>
              </div>
            </div>
            <div className="export-cat-list">
              {exportableCategories.map((category) => {
                const stats = exportCategoryStats.get(category)
                return (
                  <label key={category} className={`export-cat${stats ? '' : ' empty'}`}>
                    <input
                      type="checkbox"
                      checked={selectedExportCategories.includes(category)}
                      onChange={() => handleToggleExportCategory(category)}
                    />
                    <span className="export-cat-name">{category}</span>
                    <span className="export-cat-stats">
                      {stats ? `${stats.count} · ${formatAmount(stats.total)}` : 'none in range'}
                    </span>
                  </label>
                )
              })}
            </div>

            <p className="export-summary">
              {exportPreview.count} transaction{exportPreview.count === 1 ? '' : 's'} · total {formatAmount(exportPreview.total)}
              {exportFrom || exportTo ? ` · ${exportFrom || 'start'} to ${exportTo || 'latest'}` : ' · all dates'}
            </p>

            <div className="modal-buttons">
              <button type="button" className="secondary" onClick={() => setExportPanelOpen(false)}>
                Close
              </button>
              <button
                type="button"
                className="primary"
                onClick={handleExportSelectedCategories}
                disabled={exportPreview.count === 0}
              >
                Download CSV
              </button>
            </div>
          </div>
        </div>
      )}

      {duplicatePrompt && (
        <div className="modal-overlay" onClick={() => setDuplicatePrompt(null)}>
          <div className="modal-content modal-wide" onClick={(e) => e.stopPropagation()}>
            <h3>
              {duplicatePrompt.duplicates.length === 1
                ? 'This statement was already loaded'
                : `${duplicatePrompt.duplicates.length} statements were already loaded`}
            </h3>
            <ul className="duplicate-list">
              {duplicatePrompt.duplicates.map(({ statement, check }) => (
                <li key={statement.fileName}>
                  <strong>{statement.fileName}</strong>
                  <span className="muted">
                    {check.matched} of {check.total} transactions are already in your account
                    {check.previousSources.length > 0 ? ` (from ${check.previousSources.join(', ')})` : ''}.
                  </span>
                </li>
              ))}
            </ul>
            <p>
              Do you want to reload {duplicatePrompt.duplicates.length === 1 ? 'it' : 'them'}? Reloading replaces the
              copy already saved, so nothing is doubled.
            </p>
            {duplicatePrompt.fresh.length > 0 ? (
              <p className="muted">
                Either way, {duplicatePrompt.fresh.length} new statement{duplicatePrompt.fresh.length === 1 ? '' : 's'} will
                be loaded: {duplicatePrompt.fresh.map((item) => item.fileName).join(', ')}.
              </p>
            ) : null}
            <div className="modal-buttons">
              <button type="button" className="secondary" onClick={() => setDuplicatePrompt(null)}>
                Cancel
              </button>
              <button type="button" onClick={() => void handleDuplicateDecision(true)}>
                Yes, reload
              </button>
              <button type="button" className="primary" onClick={() => void handleDuplicateDecision(false)}>
                {duplicatePrompt.fresh.length > 0 ? 'No, load only new statements' : 'No, skip'}
              </button>
            </div>
          </div>
        </div>
      )}

      {transactionReview && (
        <div className="modal-overlay">
          <div className="modal-content modal-review" onClick={(e) => e.stopPropagation()}>
            <h3>
              {transactionReview.marked.length} duplicate transaction{transactionReview.marked.length === 1 ? '' : 's'} marked for deletion
            </h3>
            <p>
              These transactions in the new file match ones already loaded (same amount, dates no more than{' '}
              {MATCH_WINDOW_DAYS} days apart). Marked ones will not be added. Untick any that are not really duplicates.
            </p>
            <div className="review-tools">
              <button type="button" className="secondary small-button" onClick={() => setKeptDuplicates(new Set())}>
                Mark all
              </button>
              <button
                type="button"
                className="secondary small-button"
                onClick={() => setKeptDuplicates(new Set(transactionReview.marked.map((item) => item.key)))}
              >
                Unmark all
              </button>
              <span className="muted">
                {transactionReview.marked.length - keptDuplicates.size} of {transactionReview.marked.length} marked for deletion
              </span>
            </div>
            <div className="review-table-wrap">
              <table className="review-table">
                <thead>
                  <tr>
                    <th>Delete</th>
                    <th>New ({transactionReview.fresh.length === 1 ? transactionReview.fresh[0].fileName : 'uploaded file'})</th>
                    <th>Already loaded</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {transactionReview.marked.map((item) => {
                    const marked = !keptDuplicates.has(item.key)
                    return (
                      <tr key={item.key} className={marked ? 'marked' : ''}>
                        <td>
                          <input
                            type="checkbox"
                            checked={marked}
                            onChange={() => toggleKeepDuplicate(item.key)}
                            aria-label={`Delete ${item.incoming.description} on ${item.incoming.date}`}
                          />
                        </td>
                        <td>
                          <div>{item.incoming.description}</div>
                          <div className="muted">{item.incoming.date}{transactionReview.fresh.length > 1 ? ` · ${item.fileName}` : ''}</div>
                        </td>
                        <td>
                          <div>{item.existing.description}</div>
                          <div className="muted">
                            {item.existing.date}
                            {item.dayGap > 0 ? ` (${item.dayGap} day${item.dayGap === 1 ? '' : 's'} apart)` : ''}
                            {item.existing.source ? ` · ${item.existing.source}` : ''}
                          </div>
                        </td>
                        <td className={`num ${item.incoming.amount < 0 ? 'negative' : 'positive'}`}>{formatAmount(item.incoming.amount)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="modal-buttons">
              <button type="button" className="secondary" onClick={() => setTransactionReview(null)}>
                Cancel upload
              </button>
              <button type="button" className="primary" onClick={() => void handleConfirmTransactionReview()}>
                Delete {transactionReview.marked.length - keptDuplicates.size} marked and load the rest
              </button>
            </div>
          </div>
        </div>
      )}

      {categoryChangeModal && (
        <div className="modal-overlay" onClick={handleCancelCategoryChange}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h3>Change Category</h3>
            <p>
              Change category for "<strong>{categoryChangeModal.payee}</strong>" from{' '}
              <strong>{categoryChangeModal.oldCategory}</strong> to{' '}
              <strong>{categoryChangeModal.newCategory}</strong>?
            </p>
            <p className="muted">Either way, future uploads from this payee will be filed under {categoryChangeModal.newCategory}.</p>
            {categoryChangeModal.matchingCount > 1 && (
              <p className="muted">
                There {categoryChangeModal.matchingCount === 1 ? 'is' : 'are'}{' '}
                <strong>{categoryChangeModal.matchingCount}</strong> transaction
                {categoryChangeModal.matchingCount === 1 ? '' : 's'} with this payee.
              </p>
            )}
            <div className="modal-buttons">
              <button
                type="button"
                className="secondary"
                onClick={handleCancelCategoryChange}
                disabled={applyingCategoryChange}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmCategoryChange(false)}
                disabled={applyingCategoryChange}
              >
                {applyingCategoryChange ? 'Updating...' : 'Change This Only'}
              </button>
              {categoryChangeModal.matchingCount > 1 && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => handleConfirmCategoryChange(true)}
                  disabled={applyingCategoryChange}
                >
                  {applyingCategoryChange ? 'Updating...' : `Change All ${categoryChangeModal.matchingCount}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <AssistantPanel
        userId={userId}
        categories={categories}
        onApplied={(text) => {
          setMessage(text)
          setDataVersion((v) => v + 1)
        }}
      />
    </main>
  )
}
