import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/*
  The assistant reads the signed-in user's transactions through Supabase with the
  user's own sign-in token, so row-level security limits it to that user's data.
  It never writes: changes come back as proposals, and the browser applies them
  only after the user presses Apply.
*/

const MODEL = 'claude-sonnet-4-6'
const MAX_TURNS = 8

type Row = { id: number; tx_date: string; description: string; amount: number; category_name: string; account: string | null; source_file: string | null }

type Filters = {
  query?: string
  category?: string
  account?: string
  date_from?: string
  date_to?: string
  min_amount?: number
  max_amount?: number
  money?: 'out' | 'in'
}

type Change =
  | { kind: 'recategorize'; transaction_ids: number[]; to_category: string; reason?: string }
  | { kind: 'set_account'; transaction_ids: number[]; to_account: string; reason?: string }
  | { kind: 'payee_rule'; pattern: string; to_category: string; reason?: string }
  | { kind: 'tax_rule'; rule: Record<string, unknown>; reason?: string }
  | { kind: 'tax_setting'; setting: 'firearms_pct' | 'mileage_rate'; value: number; year?: string; reason?: string }
  | { kind: 'balance_item'; item: { side: 'asset' | 'liability'; entity: 'P&K Publications' | 'Personal'; name: string; value: number; note?: string }; reason?: string }

type Proposal = {
  summary: string
  changes: Array<Change & { count?: number; samples?: Array<{ date: string; description: string; amount: number; category: string }> }>
}

const FILTER_PROPS = {
  query: { type: 'string', description: 'Words that appear in the payee description, case-insensitive (for example "clubcorp" or "fiverr")' },
  category: { type: 'string', description: 'Exact category name' },
  account: { type: 'string', description: 'Exact account name, for example "Amex Platinum" or "Citibank"' },
  date_from: { type: 'string', description: 'YYYY-MM-DD, inclusive' },
  date_to: { type: 'string', description: 'YYYY-MM-DD, inclusive' },
  min_amount: { type: 'number', description: 'Smallest signed amount (spending is negative)' },
  max_amount: { type: 'number', description: 'Largest signed amount' },
  money: { type: 'string', enum: ['out', 'in'], description: '"out" for spending only, "in" for money received only' },
}

const TOOLS = [
  {
    name: 'search_transactions',
    description: 'Find transactions. Returns id, date, description, amount, category, account and source file, newest first.',
    input_schema: { type: 'object', properties: { ...FILTER_PROPS, limit: { type: 'integer', description: 'Up to 300, default 50' } } },
  },
  {
    name: 'summarize',
    description: 'Totals and counts grouped by category, account, month, year or payee, for transactions matching the filters. Use this for questions about how much was spent.',
    input_schema: {
      type: 'object',
      properties: { ...FILTER_PROPS, group_by: { type: 'string', enum: ['category', 'account', 'month', 'year', 'payee'] } },
      required: ['group_by'],
    },
  },
  {
    name: 'list_categories_and_rules',
    description: "The user's categories and their saved payee rules (a rule files every future charge from a payee into a category).",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_tax_settings',
    description: "The user's saved tax report settings: range (firearms) business share, IRS mileage rates by year, range destinations, business income by year, and tax rules saved from earlier conversations.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'propose_changes',
    description:
      'Propose changes for the user to approve. Nothing changes until the user presses Apply. Use transaction ids from search_transactions. Kinds: "recategorize" (move transactions to a category), "set_account" (relabel which card or account), "payee_rule" (file future charges whose description contains the pattern into a category), "tax_rule" (how the tax report treats matching charges, now and in future years), "tax_setting" (firearms_pct: range business share 0 to 1; mileage_rate: IRS rate in dollars per mile for a year), "balance_item" (add an asset or liability to the balance sheet, only with a value the user gave you).',
    input_schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One or two plain sentences saying what will change and why' },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['recategorize', 'set_account', 'payee_rule'] },
              transaction_ids: { type: 'array', items: { type: 'integer' } },
              to_category: { type: 'string' },
              to_account: { type: 'string' },
              pattern: { type: 'string', description: 'For payee_rule: lowercase words from the description, like "clubcorp"' },
              reason: { type: 'string' },
              rule: {
                type: 'object',
                description: 'For tax_rule',
                properties: {
                  match: { type: 'string', description: 'Regular expression matched against the payee description, case-insensitive, e.g. "CLUBCORP" or "^CHECK"' },
                  categories: { type: 'array', items: { type: 'string' }, description: 'Only for transactions in these categories (optional)' },
                  amounts: { type: 'array', items: { type: 'number' }, description: 'Only these exact dollar amounts, positive (optional)' },
                  section: { type: 'string', enum: ['business', 'medical', 'charity', 'itemized', 'exclude'] },
                  line: { type: 'string', description: 'Business tax line (e.g. "Software, AI tools & subscriptions", "Advertising & marketing", "Contract labor (freelancers)", "Legal & professional services", "Office expense, postage & printing", "Other P&K business expenses"), or a medical group ("Likely deductible medical", "Prescribed exercise (needs doctor letter)", "Needs a receipt", "Probably not deductible", "Not medical (misfiled)")' },
                  include: { type: 'boolean', description: 'Whether it counts toward the totals' },
                  share: { description: 'Business share 0 to 1, or "firearms" to use the range share' },
                  meal: { type: 'boolean', description: 'Business meal: 50% limit' },
                  note: { type: 'string' },
                },
                required: ['match', 'section', 'line', 'include'],
              },
              item: {
                type: 'object',
                description: 'For balance_item',
                properties: {
                  side: { type: 'string', enum: ['asset', 'liability'] },
                  entity: { type: 'string', enum: ['P&K Publications', 'Personal'] },
                  name: { type: 'string' },
                  value: { type: 'number', description: 'Positive dollars' },
                  note: { type: 'string' },
                },
                required: ['side', 'entity', 'name', 'value'],
              },
              setting: { type: 'string', enum: ['firearms_pct', 'mileage_rate'] },
              value: { type: 'number' },
              year: { type: 'string' },
            },
            required: ['kind'],
          },
        },
      },
      required: ['summary', 'changes'],
    },
  },
]

const SYSTEM = `You are the assistant inside PK Analyzer, an app that organizes a person's credit card, bank and Quicken transactions into categories for budgeting and tax time.

How the data works:
- Amounts are signed: spending is negative, money received (refunds, payments to a card, deposits) is positive. When you report spending, say it as a positive dollar figure.
- Dates are YYYY-MM-DD. Today is ${new Date().toISOString().slice(0, 10)}.
- Every transaction has a category, the card or account it came from, and the statement file it was read from.
- Card payments and transfers between accounts are not spending; leave them out of spending totals unless asked.

How to help:
- Look things up with the tools before answering; never guess numbers.
- Answer in plain language, briefly. Define any accounting or tax term the first time you use it.
- On tax questions, explain the general rule and what records would support it, say what the person should confirm with their accountant, and say that you are not a tax advisor. Do not decide for them what is deductible when it depends on facts only they know: ask.
- When the conversation settles how something should be filed, call propose_changes with the exact transaction ids (search first). Also propose a payee_rule when future charges from that payee should be filed the same way.
- Never say a change has been made. Changes happen only when the user presses Apply on your proposal.
- The app has a Tax report page. It sorts a year into business (Schedule C) lines, medical, charity and other itemized items using built-in rules plus the user's saved tax rules (get_tax_settings). When a talk settles how a kind of charge should be treated at tax time, propose a tax_rule so the report and future years follow it; when it settles the range business share or a mileage rate, propose a tax_setting. Recategorize transactions too when the category itself is wrong.
- The app also has a Reports page: P&K month by month (royalties saved from KDP reports against business costs), Amazon ads against royalties, subscriptions and repeat charges, spending by category year over year, and a balance sheet. Saved royalties and balance sheet items are in get_tax_settings (royalties, balance_sheet). Statements do not show account balances, so never invent a balance sheet value: ask, and propose a balance_item only with a figure the user gave.
- Write "Internal Revenue Service" rather than "IRS".
- Do not use em dashes or en dashes.`

function supabaseFor(token: string, body: Record<string, unknown>): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || (typeof body.supabaseUrl === 'string' ? body.supabaseUrl : '')
  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || (typeof body.supabaseAnonKey === 'string' ? body.supabaseAnonKey : '')
  if (!url || !key) return null
  try {
    if (!new URL(url).hostname.endsWith('.supabase.co')) return null
  } catch {
    return null
  }
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function applyFilters(q: any, f: Filters) {
  if (f.query) {
    for (const word of String(f.query).split(/\s+/).filter(Boolean).slice(0, 5)) {
      q = q.ilike('description', `%${word.replace(/[%_]/g, '')}%`)
    }
  }
  if (f.category) q = q.eq('category_name', f.category)
  if (f.account) q = q.eq('account', f.account)
  if (f.date_from) q = q.gte('tx_date', f.date_from)
  if (f.date_to) q = q.lte('tx_date', f.date_to)
  if (typeof f.min_amount === 'number') q = q.gte('amount', f.min_amount)
  if (typeof f.max_amount === 'number') q = q.lte('amount', f.max_amount)
  if (f.money === 'out') q = q.lt('amount', 0)
  if (f.money === 'in') q = q.gt('amount', 0)
  return q
}

const COLS = 'id, tx_date, description, amount, category_name, account, source_file'

async function fetchAll(db: SupabaseClient, f: Filters, cap = 20000): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await applyFilters(db.from('transactions').select(COLS), f)
      .order('tx_date', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...((data as Row[]) ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

function payeeKey(d: string) {
  return d.toUpperCase().replace(/^(SP |TST\* |SQ \*|PY \*|PAYPAL \*|BT\*|APLPAY )/, '').replace(/[#\d*.\-]+/g, ' ').split(/\s+/).filter(Boolean).slice(0, 3).join(' ')
}

const money = (n: number) => Math.round(n * 100) / 100

async function runTool(db: SupabaseClient, name: string, input: any, proposals: Proposal[]): Promise<unknown> {
  if (name === 'search_transactions') {
    const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 300)
    const { data, error } = await applyFilters(db.from('transactions').select(COLS, { count: 'exact' }), input)
      .order('tx_date', { ascending: false })
      .limit(limit)
    if (error) return { error: error.message }
    return { rows: data, shown: data?.length ?? 0 }
  }
  if (name === 'summarize') {
    const rows = await fetchAll(db, input)
    const groups = new Map<string, { total: number; count: number }>()
    for (const r of rows) {
      const k =
        input.group_by === 'category' ? r.category_name :
        input.group_by === 'account' ? r.account || 'Unassigned' :
        input.group_by === 'month' ? r.tx_date.slice(0, 7) :
        input.group_by === 'year' ? r.tx_date.slice(0, 4) :
        payeeKey(r.description)
      const g = groups.get(k) ?? { total: 0, count: 0 }
      g.total += Number(r.amount)
      g.count += 1
      groups.set(k, g)
    }
    const list = [...groups.entries()]
      .map(([key, g]) => ({ key, total: money(g.total), count: g.count }))
      .sort((a, b) => (input.group_by === 'month' || input.group_by === 'year' ? a.key.localeCompare(b.key) : Math.abs(b.total) - Math.abs(a.total)))
    return { matched: rows.length, net_total: money(rows.reduce((s, r) => s + Number(r.amount), 0)), groups: list.slice(0, 60), more_groups: Math.max(0, list.length - 60) }
  }
  if (name === 'list_categories_and_rules') {
    const [{ data: cats }, { data: rules }] = await Promise.all([
      db.from('categories').select('name').order('name'),
      db.from('payee_rules').select('payee_pattern, category_name').order('payee_pattern').limit(500),
    ])
    return { categories: (cats ?? []).map((c: any) => c.name), payee_rules: rules ?? [] }
  }
  if (name === 'get_tax_settings') {
    const { data } = await db.from('tax_settings').select('settings').maybeSingle()
    return { settings: (data as any)?.settings ?? {}, note: 'Empty fields fall back to the built-in defaults: range share 50%, mileage rates 2025 $0.70 and 2026 $0.725.' }
  }
  if (name === 'propose_changes') {
    const changes: Proposal['changes'] = []
    for (const c of (Array.isArray(input.changes) ? input.changes : []).slice(0, 10)) {
      if (c.kind === 'tax_rule' && c.rule && typeof c.rule.line === 'string' && typeof c.rule.section === 'string') {
        try {
          new RegExp(String(c.rule.match ?? ''), 'i')
        } catch {
          continue
        }
        const r = c.rule
        changes.push({
          kind: 'tax_rule',
          reason: c.reason,
          rule: {
            match: String(r.match ?? '').slice(0, 200),
            ...(Array.isArray(r.categories) && r.categories.length ? { categories: r.categories.map(String).slice(0, 10) } : {}),
            ...(Array.isArray(r.amounts) && r.amounts.length ? { amounts: r.amounts.map(Number).filter(Number.isFinite).slice(0, 10) } : {}),
            section: ['business', 'medical', 'charity', 'itemized', 'exclude'].includes(r.section) ? r.section : 'business',
            line: String(r.line).slice(0, 80),
            include: Boolean(r.include),
            ...(r.share === 'firearms' || (typeof r.share === 'number' && r.share >= 0 && r.share <= 1) ? { share: r.share } : {}),
            ...(r.meal ? { meal: true } : {}),
            ...(r.note ? { note: String(r.note).slice(0, 200) } : {}),
          },
        })
        continue
      }
      if (c.kind === 'tax_setting' && (c.setting === 'firearms_pct' || c.setting === 'mileage_rate') && typeof c.value === 'number') {
        if (c.setting === 'firearms_pct' && (c.value < 0 || c.value > 1)) continue
        if (c.setting === 'mileage_rate' && (!c.year || c.value <= 0 || c.value > 5)) continue
        changes.push({ kind: 'tax_setting', setting: c.setting, value: c.value, year: c.year ? String(c.year) : undefined, reason: c.reason })
        continue
      }
      if (c.kind === 'balance_item' && c.item && typeof c.item.name === 'string' && typeof c.item.value === 'number' && c.item.value >= 0) {
        changes.push({
          kind: 'balance_item',
          reason: c.reason,
          item: {
            side: c.item.side === 'liability' ? 'liability' : 'asset',
            entity: c.item.entity === 'Personal' ? 'Personal' : 'P&K Publications',
            name: c.item.name.slice(0, 80),
            value: Math.round(c.item.value * 100) / 100,
            ...(c.item.note ? { note: String(c.item.note).slice(0, 160) } : {}),
          },
        })
        continue
      }
      if (c.kind === 'payee_rule' && c.pattern && c.to_category) {
        changes.push({ kind: 'payee_rule', pattern: String(c.pattern).toLowerCase().slice(0, 80), to_category: String(c.to_category).slice(0, 60), reason: c.reason })
        continue
      }
      if ((c.kind === 'recategorize' && c.to_category) || (c.kind === 'set_account' && c.to_account)) {
        const ids = [...new Set((c.transaction_ids ?? []).map(Number).filter(Number.isFinite))].slice(0, 2000)
        if (!ids.length) continue
        const { data } = await db.from('transactions').select(COLS).in('id', ids)
        const found = (data as Row[]) ?? []
        if (!found.length) continue
        changes.push({
          ...c,
          transaction_ids: found.map((r) => r.id),
          count: found.length,
          samples: found.slice(0, 5).map((r) => ({ date: r.tx_date, description: r.description, amount: Number(r.amount), category: r.category_name })),
        })
      }
    }
    if (!changes.length) return { error: 'No valid changes: search first and pass real transaction ids.' }
    proposals.push({ summary: String(input.summary ?? '').slice(0, 600), changes })
    return { ok: true, note: 'Shown to the user with an Apply button. Do not say it has been applied.', changes: changes.map((c) => ({ kind: c.kind, count: c.count })) }
  }
  return { error: `Unknown tool ${name}` }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return res.status(500).json({ error: 'Server missing ANTHROPIC_API_KEY' })

  const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Please sign in again.' })
  const body = (req.body ?? {}) as Record<string, unknown>
  const db = supabaseFor(token, body)
  if (!db) return res.status(500).json({ error: 'Server missing Supabase settings' })
  const { data: userData, error: userError } = await db.auth.getUser(token)
  if (userError || !userData?.user) return res.status(401).json({ error: 'Please sign in again.' })

  const history = Array.isArray(body.messages) ? body.messages : []
  const messages: any[] = history
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-24)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 8000) }))
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Missing question' })
  }
  while (messages.length && messages[0].role !== 'user') messages.shift()

  const proposals: Proposal[] = []
  try {
    for (let turn = 0; turn < MAX_TURNS; turn += 1) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 2500,
          system: SYSTEM + (typeof body.context === 'string' && body.context ? `\n\nWhere the user is now: ${body.context.slice(0, 1000)}` : ''),
          tools: TOOLS,
          messages,
        }),
      })
      const data = (await r.json()) as any
      if (!r.ok) {
        console.error('Anthropic error', JSON.stringify(data).slice(0, 500))
        return res.status(502).json({ error: 'The assistant is unavailable right now.' })
      }
      messages.push({ role: 'assistant', content: data.content })
      const uses = (data.content ?? []).filter((b: any) => b.type === 'tool_use')
      if (data.stop_reason !== 'tool_use' || !uses.length) {
        const reply = (data.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim()
        return res.status(200).json({ reply, proposals })
      }
      const results = []
      for (const u of uses) {
        let out: unknown
        try {
          out = await runTool(db, u.name, u.input ?? {}, proposals)
        } catch (e) {
          out = { error: String(e) }
        }
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out).slice(0, 60000) })
      }
      messages.push({ role: 'user', content: results })
    }
    return res.status(200).json({ reply: 'That took more steps than I can do at once. Could you narrow the question?', proposals })
  } catch (err) {
    console.error('Assistant error', String(err))
    return res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}
