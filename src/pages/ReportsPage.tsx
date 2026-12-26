import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'
import AssistantPanel from '../components/AssistantPanel'
import { classify, mergeSettings, type TaxSettings, type Tx } from '../lib/tax'

type Tab = 'pk' | 'ads' | 'subs' | 'yoy' | 'balance'
type BalanceItem = { id: string; side: 'asset' | 'liability'; entity: 'P&K Publications' | 'Personal'; name: string; value: number; note?: string }
type Extra = { royalties?: Record<string, number>; balance_sheet?: { as_of?: string; items: BalanceItem[] } }

const money = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
const money2 = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthName = (m: string) => new Date(`${m}-15T00:00:00`).toLocaleString('en-US', { month: 'short', year: 'numeric' })
const TRANSFER = /PAYMENT THANK YOU|AUTOPAY|AUTO PYMT|MOBILE PAYMENT|ONLINE PAYMENT|TFR |TRANSFER|AMERICAN EXPR ACH|APPLECARD|CHASE CREDIT|CITI AUTOPAY|WF CREDIT|DISCOVER|BANK OF AMERICA|INTEREST CHARGE|ANNUAL MEMBERSHIP FEE/i

function payeeKey(d: string) {
  return d.toUpperCase().replace(/^(SP |TST\* |SQ \*|PY \*|PAYPAL \*|BT\*|FS \*|APLPAY )/, '').replace(/[#\d*.\-,]+/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).join(' ')
}

function Bars({ rows }: { rows: { label: string; a: number; b?: number }[] }) {
  const max = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.a), Math.abs(r.b ?? 0)]))
  return (
    <div className="rp-bars">
      {rows.map((r) => (
        <div key={r.label} className="rp-bar-row">
          <span className="rp-bar-label">{r.label}</span>
          <div className="rp-bar-cell">
            <div className="rp-bar rp-a" style={{ width: `${(Math.abs(r.a) / max) * 100}%` }} title={money2(r.a)} />
            {r.b !== undefined ? <div className="rp-bar rp-b" style={{ width: `${(Math.abs(r.b) / max) * 100}%` }} title={money2(r.b)} /> : null}
          </div>
        </div>
      ))}
    </div>
  )
}

export default function ReportsPage() {
  const [tab, setTab] = useState<Tab>('pk')
  const [rows, setRows] = useState<Tx[]>([])
  const [settings, setSettings] = useState<TaxSettings>(mergeSettings(null))
  const [extra, setExtra] = useState<Extra>({})
  const [rawSettings, setRawSettings] = useState<Record<string, unknown>>({})
  const [userId, setUserId] = useState<string | null>(null)
  const [categories, setCategories] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [ask, setAsk] = useState<{ text: string; n: number } | null>(null)
  const [draft, setDraft] = useState<Omit<BalanceItem, 'id' | 'value'> & { value: string }>({ side: 'asset', entity: 'P&K Publications', name: '', value: '', note: '' })

  useEffect(() => {
    const load = async () => {
      if (!supabase) return
      setLoading(true)
      const { data: auth } = await supabase.auth.getUser()
      const user = auth.user
      if (!user) return
      setUserId(user.id)
      const out: Tx[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error: e } = await supabase
          .from('transactions')
          .select('id, tx_date, description, amount, category_name, account, source_file')
          .eq('user_id', user.id)
          .order('tx_date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + 999)
        if (e) {
          setError(e.message)
          break
        }
        out.push(...((data ?? []) as any[]).map((r) => ({ id: Number(r.id), date: r.tx_date, description: r.description, amount: Number(r.amount), category: r.category_name ?? '', account: r.account ?? '', source: r.source_file ?? '' })))
        if (!data || data.length < 1000) break
      }
      setRows(out)
      const [{ data: s }, { data: cats }] = await Promise.all([
        supabase.from('tax_settings').select('settings').eq('user_id', user.id).maybeSingle(),
        supabase.from('categories').select('name').eq('user_id', user.id).order('name'),
      ])
      const raw = ((s as any)?.settings ?? {}) as Record<string, unknown>
      setRawSettings(raw)
      setSettings(mergeSettings(raw as Partial<TaxSettings>))
      setExtra({ royalties: (raw.royalties as Record<string, number>) ?? {}, balance_sheet: (raw.balance_sheet as Extra['balance_sheet']) ?? { items: [] } })
      setCategories(((cats ?? []) as any[]).map((c) => c.name))
      setLoading(false)
    }
    void load()
  }, [version])

  const saveExtra = async (patch: Extra, msg: string) => {
    if (!supabase || !userId) return
    const next = { ...rawSettings, ...patch }
    const { error: e } = await supabase.from('tax_settings').upsert({ user_id: userId, settings: next, updated_at: new Date().toISOString() })
    if (e) {
      setError(e.message)
      return
    }
    setRawSettings(next)
    setExtra((x) => ({ ...x, ...patch }))
    setNotice(msg)
  }

  // Quicken copies of card charges are left out everywhere.
  const items = useMemo(() => classify(rows, settings), [rows, settings])
  const clean = useMemo(() => items.filter((c) => !c.duplicateOf), [items])
  const months = useMemo(() => [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort(), [rows])
  const royalties = extra.royalties ?? {}

  // 1. P&K monthly: royalties against business spending
  const pk = useMemo(() => {
    const ms = [...new Set([...months, ...Object.keys(royalties)])].sort()
    return ms.map((m) => {
      const biz = clean.filter((c) => c.date.startsWith(m) && c.section === 'business' && c.include)
      const spent = biz.reduce((s, c) => s + c.spent, 0)
      const claimed = biz.reduce((s, c) => s + c.deductible, 0)
      const income = royalties[m] ?? 0
      return { m, income, spent, claimed, net: income - claimed }
    })
  }, [clean, months, royalties])

  // 2. Amazon ads against royalties
  const ads = useMemo(() => {
    const ms = [...new Set([...months, ...Object.keys(royalties)])].sort()
    return ms.map((m) => {
      const spend = clean.filter((c) => c.date.startsWith(m) && /AMAZON MEDIA GROUP|AMZN ADS|AMAZON ADS/i.test(c.description)).reduce((s, c) => s + c.spent, 0)
      const inc = royalties[m] ?? 0
      return { m, spend, inc, ratio: inc ? spend / inc : null }
    })
  }, [clean, months, royalties])

  // 3. Subscriptions: payees charged in 3+ different months of the last 12, at steady amounts
  const subs = useMemo(() => {
    const last = rows.length ? rows[rows.length - 1].date : new Date().toISOString().slice(0, 10)
    const since = new Date(Date.parse(last) - 365 * 86400000).toISOString().slice(0, 10)
    const groups = new Map<string, Tx[]>()
    for (const c of clean) {
      if (c.amount >= 0 || c.date < since || TRANSFER.test(c.description) || /^CHECK|^CASH|ZELLE/i.test(c.description)) continue
      const k = payeeKey(c.description)
      groups.set(k, [...(groups.get(k) ?? []), c])
    }
    const out = []
    for (const [k, xs] of groups) {
      const ms = new Set(xs.map((x) => x.date.slice(0, 7)))
      if (ms.size < 3) continue
      const amts = xs.map((x) => -x.amount).sort((a, b) => a - b)
      const median = amts[Math.floor(amts.length / 2)]
      const steady = amts.filter((a) => Math.abs(a - median) <= Math.max(2, median * 0.15)).length / amts.length
      if (steady < 0.6) continue
      const lastDate = xs[xs.length - 1].date
      const daysSince = Math.round((Date.parse(last) - Date.parse(lastDate)) / 86400000)
      out.push({ name: k, sample: xs[xs.length - 1].description, months: ms.size, typical: median, year: amts.reduce((s, a) => s + a, 0), lastDate, stopped: daysSince > 45, category: xs[xs.length - 1].category })
    }
    return out.sort((a, b) => b.year - a.year)
  }, [clean, rows])

  // 4. Year over year by category (spending only, no transfers)
  const yoy = useMemo(() => {
    const years = [...new Set(rows.map((r) => r.date.slice(0, 4)))].sort().slice(-2)
    const cats = new Map<string, Record<string, number>>()
    for (const c of clean) {
      if (c.amount >= 0 || TRANSFER.test(c.description) || c.category === 'Transfer') continue
      const y = c.date.slice(0, 4)
      if (!years.includes(y)) continue
      const rec = cats.get(c.category) ?? {}
      rec[y] = (rec[y] ?? 0) - c.amount
      cats.set(c.category, rec)
    }
    const list = [...cats.entries()].map(([cat, v]) => ({ cat, a: v[years[0]] ?? 0, b: v[years[1]] ?? 0 })).sort((x, y) => y.b + y.a - (x.b + x.a))
    const coverage = years.map((y) => ({ y, accounts: [...new Set(rows.filter((r) => r.date.startsWith(y)).map((r) => r.account))].sort() }))
    return { years, list, coverage }
  }, [clean, rows])

  const bs = extra.balance_sheet ?? { items: [] }
  const totals = (entity?: string) => {
    const xs = bs.items.filter((i) => !entity || i.entity === entity)
    const a = xs.filter((i) => i.side === 'asset').reduce((s, i) => s + i.value, 0)
    const l = xs.filter((i) => i.side === 'liability').reduce((s, i) => s + i.value, 0)
    return { a, l, net: a - l }
  }

  const importKdp = async (file: File) => {
    try {
      const wb = XLSX.read(await file.arrayBuffer())
      const sheet = wb.Sheets['Summary'] ?? wb.Sheets[wb.SheetNames[0]]
      const data = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet)
      const next: Record<string, number> = { ...royalties }
      let n = 0
      for (const r of data) {
        const d = r['Date'] ?? r['Month'] ?? r['Royalty Date']
        const v = r['Royalty (USD)'] ?? r['Royalty USD'] ?? r['Royalty']
        if (d == null || v == null) continue
        let m = ''
        if (typeof d === 'number') {
          const dt = XLSX.SSF.parse_date_code(d)
          m = `${dt.y}-${String(dt.m).padStart(2, '0')}`
        } else {
          const dt = new Date(String(d))
          if (!Number.isNaN(dt.getTime())) m = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`
          else if (/^\d{4}-\d{2}/.test(String(d))) m = String(d).slice(0, 7)
        }
        const amt = Number(String(v).replace(/[$,]/g, ''))
        if (!m || !Number.isFinite(amt)) continue
        next[m] = Math.round(amt * 100) / 100
        n += 1
      }
      if (!n) throw new Error('No monthly "Royalty (USD)" figures found. Use the KDP Royalties Estimator export.')
      await saveExtra({ royalties: next }, `${n} months of royalties saved from ${file.name}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const talk = (text: string) => setAsk({ text, n: Date.now() })
  const pkTotals = pk.reduce((s, r) => ({ income: s.income + r.income, claimed: s.claimed + r.claimed }), { income: 0, claimed: 0 })
  const tabs: [Tab, string][] = [['pk', 'P&K month by month'], ['ads', 'Amazon ads'], ['subs', 'Subscriptions'], ['yoy', 'Year over year'], ['balance', 'Balance sheet']]

  return (
    <main className="page reports-page">
      <header className="page-header">
        <h1>Reports</h1>
        <nav className="page-nav">
          <Link to="/analyzer">Analyzer</Link>
          <Link to="/tax">Tax report</Link>
          <Link to="/dashboard">Dashboard</Link>
        </nav>
      </header>
      <div className="rp-tabs no-print">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? '' : 'secondary'} onClick={() => setTab(k)}>{label}</button>
        ))}
        <button type="button" className="secondary" onClick={() => window.print()}>Print or save as PDF</button>
      </div>
      {error ? <p className="status error">{error}</p> : null}
      {notice ? <p className="status success no-print">{notice}</p> : null}
      {loading ? <p className="muted">Loading your transactions...</p> : null}

      {!loading && (tab === 'pk' || tab === 'ads') ? (
        <section className="card no-print">
          <h2>Royalties</h2>
          <p className="muted">
            {Object.keys(royalties).length ? `${Object.keys(royalties).length} months of royalties saved. ` : 'No royalties saved yet. '}
            Upload the KDP Royalties Estimator export (Excel) for each year; months are read from its Summary sheet and replace any saved figure for the same month.
          </p>
          <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importKdp(f); e.target.value = '' }} />
        </section>
      ) : null}

      {!loading && tab === 'pk' ? (
        <section className="card">
          <h2>P&amp;K Publications, month by month</h2>
          <p className="muted">
            Royalties against business costs as claimed (range costs at the {Math.round(settings.firearms_pct * 100)}% share, meals at 50%, no mileage). A shrinking gap is the best evidence of a business heading to profit.
          </p>
          <div className="rp-legend"><span className="rp-key rp-a" /> Royalties <span className="rp-key rp-b" /> Business costs</div>
          <Bars rows={pk.map((r) => ({ label: monthName(r.m), a: r.income, b: r.claimed }))} />
          <table className="tax-table">
            <thead><tr><th>Month</th><th>Royalties</th><th>Costs claimed</th><th>Net</th></tr></thead>
            <tbody>
              {pk.map((r) => (
                <tr key={r.m}><td>{monthName(r.m)}</td><td className="num">{money(r.income)}</td><td className="num">{money(r.claimed)}</td><td className={`num ${r.net < 0 ? 'neg' : ''}`}>{money(r.net)}</td></tr>
              ))}
              <tr className="total"><td>Total</td><td className="num">{money(pkTotals.income)}</td><td className="num">{money(pkTotals.claimed)}</td><td className="num">{money(pkTotals.income - pkTotals.claimed)}</td></tr>
            </tbody>
          </table>
          <button type="button" className="secondary no-print" onClick={() => talk('Look at my P&K Publications royalties against business costs month by month. Is the gap shrinking, which costs are growing fastest, and what would most move the business toward a profit?')}>
            Talk it through
          </button>
        </section>
      ) : null}

      {!loading && tab === 'ads' ? (
        <section className="card">
          <h2>Amazon ads against royalties</h2>
          <p className="muted">Ad charges (Amazon Media Group) by the month the card was billed. Amazon bills when spend reaches a threshold, so single months are lumpy; look at the trend.</p>
          <div className="rp-legend"><span className="rp-key rp-a" /> Royalties <span className="rp-key rp-b" /> Amazon ads</div>
          <Bars rows={ads.filter((r) => r.spend || r.inc).map((r) => ({ label: monthName(r.m), a: r.inc, b: r.spend }))} />
          <table className="tax-table">
            <thead><tr><th>Month</th><th>Amazon ads</th><th>Royalties</th><th>Ad cost per royalty dollar</th></tr></thead>
            <tbody>
              {ads.filter((r) => r.spend || r.inc).map((r) => (
                <tr key={r.m}><td>{monthName(r.m)}</td><td className="num">{money(r.spend)}</td><td className="num">{money(r.inc)}</td><td className="num">{r.ratio == null ? '' : `$${r.ratio.toFixed(2)}`}</td></tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="secondary no-print" onClick={() => talk('Compare my Amazon ad spending with my royalties by month and by year. Are the ads paying for themselves, and what should I change?')}>
            Talk it through
          </button>
        </section>
      ) : null}

      {!loading && tab === 'subs' ? (
        <section className="card">
          <h2>Subscriptions and repeat charges</h2>
          <p className="muted">
            Payees charged in at least 3 different months of the last year at about the same amount. {subs.length} found, about {money(subs.reduce((s, x) => s + x.year, 0))} a year.
            "Stopped?" means no charge in the last 45 days of your data.
          </p>
          <table className="tax-table">
            <thead><tr><th>Payee</th><th>Category</th><th>Typical charge</th><th>Months</th><th>Last 12 months</th><th>Last charge</th></tr></thead>
            <tbody>
              {subs.map((x) => (
                <tr key={x.name}>
                  <td>{x.sample}{x.stopped ? <span className="rp-flag">Stopped?</span> : null}</td>
                  <td>{x.category}</td>
                  <td className="num">{money2(x.typical)}</td>
                  <td>{x.months}</td>
                  <td className="num">{money(x.year)}</td>
                  <td>{x.lastDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="secondary no-print" onClick={() => talk('Go through my subscriptions and repeat charges from the last year. Which look like overlap or things I may have stopped using, and what would cancelling them save?')}>
            Talk it through
          </button>
        </section>
      ) : null}

      {!loading && tab === 'yoy' ? (
        <section className="card">
          <h2>Spending by category, {yoy.years.join(' against ')}</h2>
          <p className="muted">Money out by category, without card payments and transfers. A year only compares fairly when the same cards are loaded for both years:</p>
          <ul className="muted">
            {yoy.coverage.map((c) => (
              <li key={c.y}>{c.y}: {c.accounts.join(', ')}</li>
            ))}
          </ul>
          <table className="tax-table">
            <thead><tr><th>Category</th><th>{yoy.years[0]}</th><th>{yoy.years[1]}</th><th>Change</th></tr></thead>
            <tbody>
              {yoy.list.map((r) => (
                <tr key={r.cat}>
                  <td>{r.cat}</td><td className="num">{money(r.a)}</td><td className="num">{money(r.b)}</td>
                  <td className="num">{r.a ? `${r.b >= r.a ? '+' : ''}${Math.round(((r.b - r.a) / r.a) * 100)}%` : 'new'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="secondary no-print" onClick={() => talk(`Compare my spending by category between ${yoy.years.join(' and ')}. Account for cards that are only loaded for one of the years, and tell me what really changed.`)}>
            Talk it through
          </button>
        </section>
      ) : null}

      {!loading && tab === 'balance' ? (
        <section className="card">
          <h2>Balance sheet</h2>
          <p className="muted">
            What is owned (assets) and owed (liabilities), and the difference (net worth or equity). Statements show spending, not balances, so enter each item with its current value; keep P&amp;K Publications separate from personal items.
          </p>
          <label className="no-print">
            As of{' '}
            <input type="date" value={bs.as_of ?? ''} onChange={(e) => void saveExtra({ balance_sheet: { ...bs, as_of: e.target.value } }, 'Date saved.')} />
          </label>
          {(['P&K Publications', 'Personal'] as const).map((entity) => {
            const t = totals(entity)
            const xs = bs.items.filter((i) => i.entity === entity)
            if (!xs.length) return null
            return (
              <div key={entity} className="rp-bs">
                <h3>{entity}{bs.as_of ? `, as of ${bs.as_of}` : ''}</h3>
                <table className="tax-table">
                  <tbody>
                    <tr className="rp-head"><td colSpan={3}>Assets</td></tr>
                    {xs.filter((i) => i.side === 'asset').map((i) => (
                      <tr key={i.id}><td>{i.name}{i.note ? <p className="muted">{i.note}</p> : null}</td><td className="num">{money(i.value)}</td>
                        <td className="no-print"><button type="button" className="danger-small" onClick={() => void saveExtra({ balance_sheet: { ...bs, items: bs.items.filter((x) => x.id !== i.id) } }, 'Removed.')}>Remove</button></td></tr>
                    ))}
                    <tr className="total"><td>Total assets</td><td className="num">{money(t.a)}</td><td /></tr>
                    <tr className="rp-head"><td colSpan={3}>Liabilities</td></tr>
                    {xs.filter((i) => i.side === 'liability').map((i) => (
                      <tr key={i.id}><td>{i.name}{i.note ? <p className="muted">{i.note}</p> : null}</td><td className="num">{money(i.value)}</td>
                        <td className="no-print"><button type="button" className="danger-small" onClick={() => void saveExtra({ balance_sheet: { ...bs, items: bs.items.filter((x) => x.id !== i.id) } }, 'Removed.')}>Remove</button></td></tr>
                    ))}
                    <tr className="total"><td>Total liabilities</td><td className="num">{money(t.l)}</td><td /></tr>
                    <tr className="total"><td>{entity === 'Personal' ? 'Net worth' : "Owner's equity"}</td><td className="num">{money(t.net)}</td><td /></tr>
                  </tbody>
                </table>
              </div>
            )
          })}
          {!bs.items.length ? <p className="muted">No items yet. Add them below, or press "Talk it through" and build it with the assistant.</p> : null}
          <form
            className="inline-form no-print rp-bs-form"
            onSubmit={(e) => {
              e.preventDefault()
              const value = Number(draft.value.replace(/[$,]/g, ''))
              if (!draft.name.trim() || !Number.isFinite(value)) return
              const item: BalanceItem = { id: String(Date.now()), side: draft.side, entity: draft.entity, name: draft.name.trim(), value, note: draft.note?.trim() || undefined }
              void saveExtra({ balance_sheet: { ...bs, items: [...bs.items, item] } }, `${item.name} added.`)
              setDraft({ ...draft, name: '', value: '', note: '' })
            }}
          >
            <select value={draft.entity} onChange={(e) => setDraft({ ...draft, entity: e.target.value as BalanceItem['entity'] })}>
              <option>P&amp;K Publications</option>
              <option>Personal</option>
            </select>
            <select value={draft.side} onChange={(e) => setDraft({ ...draft, side: e.target.value as BalanceItem['side'] })}>
              <option value="asset">Asset (owned)</option>
              <option value="liability">Liability (owed)</option>
            </select>
            <input placeholder="Item, e.g. Business checking, Card balance" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <input placeholder="Value" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
            <input placeholder="Note (optional)" value={draft.note ?? ''} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
            <button type="submit">Add</button>
          </form>
          <button type="button" className="secondary no-print" onClick={() => talk('Help me build a balance sheet for P&K Publications and a personal one. Ask me for each asset and liability one at a time, and tell me which items my statements suggest I have, such as cards with balances, loans and accounts.')}>
            Talk it through
          </button>
        </section>
      ) : null}

      <AssistantPanel
        userId={userId}
        categories={categories}
        ask={ask}
        context={`The user is on the Reports page, ${tabs.find((t) => t[0] === tab)?.[1]} tab.`}
        onApplied={(text) => {
          setNotice(text)
          setVersion((v) => v + 1)
        }}
      />
    </main>
  )
}
