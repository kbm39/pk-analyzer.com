import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'
import AssistantPanel from '../components/AssistantPanel'
import { buildReport, mergeSettings, type TaxSettings, type Tx } from '../lib/tax'

const money = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function TaxPage() {
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(String(thisYear))
  const [rows, setRows] = useState<Tx[]>([])
  const [categories, setCategories] = useState<string[]>([])
  const [settings, setSettings] = useState<TaxSettings>(mergeSettings(null))
  const [userId, setUserId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState(0)
  const [ask, setAsk] = useState<{ text: string; n: number } | null>(null)
  const [showRules, setShowRules] = useState(false)
  const [incomeDraft, setIncomeDraft] = useState({ label: '', amount: '' })

  useEffect(() => {
    const load = async () => {
      if (!supabase) return
      setLoading(true)
      setError('')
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
          .gte('tx_date', `${year}-01-01`)
          .lte('tx_date', `${year}-12-31`)
          .order('tx_date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + 999)
        if (e) {
          setError(e.message)
          break
        }
        out.push(
          ...((data ?? []) as any[]).map((r) => ({
            id: Number(r.id),
            date: r.tx_date,
            description: r.description,
            amount: Number(r.amount),
            category: r.category_name ?? '',
            account: r.account ?? '',
            source: r.source_file ?? '',
          })),
        )
        if (!data || data.length < 1000) break
      }
      setRows(out)
      const [{ data: s }, { data: cats }] = await Promise.all([
        supabase.from('tax_settings').select('settings').eq('user_id', user.id).maybeSingle(),
        supabase.from('categories').select('name').eq('user_id', user.id).order('name'),
      ])
      setSettings(mergeSettings((s as any)?.settings))
      setCategories(((cats ?? []) as any[]).map((c) => c.name))
      setLoading(false)
    }
    void load()
  }, [year, version])

  const report = useMemo(() => buildReport(year, rows, settings), [year, rows, settings])

  const saveSettings = async (next: TaxSettings, msg: string) => {
    if (!supabase || !userId) return
    const { error: e } = await supabase.from('tax_settings').upsert({ user_id: userId, settings: next, updated_at: new Date().toISOString() })
    if (e) {
      setError(e.message)
      return
    }
    setSettings(next)
    setNotice(msg)
  }

  const talk = (text: string) => setAsk({ text, n: Date.now() })

  const downloadExcel = () => {
    const wb = XLSX.utils.book_new()
    const summary: (string | number)[][] = [
      [`${year} Tax Report`, '', ''],
      ['Prepared from PK Analyzer. Draft for your accountant; not tax advice.', '', ''],
      [],
      ['Business (Schedule C)', 'Spent', 'Deductible'],
      ...report.business.map((b) => [b.line, b.spent, b.deductible]),
      [`Vehicle: standard mileage (${report.miles.toFixed(1)} miles at $${report.mileageRate}, ${Math.round(settings.firearms_pct * 100)}% business)`, '', report.mileageDeduction],
      ['Total business expenses', report.businessSpent, report.businessDeductible],
      [],
      ['Business income', 'Amount', ''],
      ...report.income.map((i) => [i.label, i.amount, '']),
      ['Net business result', '', report.incomeTotal - report.businessDeductible],
      [],
      ['Medical (Schedule A)', 'Spent', 'Counted'],
      ...report.medical.map((m) => [m.line, m.spent, m.counted]),
      ['Medical total', '', report.medicalCounted],
      [],
      ['Charitable gifts', report.charity, ''],
      ...report.itemized.map((i) => [i.line, i.spent, '']),
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'Summary')
    const q = [['#', 'Question', 'Amount', 'Detail'], ...report.questions.map((x, i) => [i + 1, x.title, x.amount ?? '', x.detail])]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(q), 'Questions')
    const detail = (section: string) => [
      ['Date', 'Payee', 'Amount', 'PK Analyzer category', 'Tax line', 'Include', 'Counted', 'Note', 'Card / account', 'Source file'],
      ...report.items
        .filter((c) => c.section === section)
        .map((c) => [c.date, c.description, c.spent, c.category, c.line, c.include ? 'Yes' : 'No', Math.round(c.deductible * 100) / 100, c.note, c.account, c.source]),
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detail('business')), 'Business Detail')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detail('medical')), 'Medical Detail')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...detail('charity'), [], ...detail('itemized').slice(1)]), 'Charity and Other')
    const miles = [
      ['Date', 'From', 'To', 'Miles', 'Charge'],
      ...report.trips.flatMap((t) => [
        [t.date, 'Home', t.destination.name, t.destination.out, t.why],
        [t.date, t.destination.name, 'Home', t.destination.back, ''],
      ]),
      ['Total', '', '', report.miles, ''],
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(miles), 'Mileage')
    XLSX.writeFile(wb, `${year} Tax Report.xlsx`)
  }

  const years = [String(thisYear), String(thisYear - 1), String(thisYear - 2)]
  const net = report.incomeTotal - report.businessDeductible

  return (
    <main className="page tax-page">
      <header className="page-header">
        <h1>Tax report</h1>
        <nav className="page-nav">
          <Link to="/analyzer">Analyzer</Link>
          <Link to="/reports">Reports</Link>
          <Link to="/dashboard">Dashboard</Link>
        </nav>
      </header>

      <section className="card tax-bar no-print">
        <label>
          Year{' '}
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={downloadExcel} disabled={loading}>Download Excel</button>
        <button type="button" className="secondary" onClick={() => window.print()} disabled={loading}>Print or save as PDF</button>
        <span className="muted">Draft for your accountant. Not tax advice.</span>
      </section>
      {error ? <p className="status error">{error}</p> : null}
      {notice ? <p className="status success no-print">{notice}</p> : null}
      {loading ? <p className="muted">Building your {year} report...</p> : null}

      {!loading ? (
        <>
          <section className="card tax-head">
            <div><span>Business deductions</span><strong>{money(report.businessDeductible)}</strong></div>
            <div><span>Business income</span><strong>{money(report.incomeTotal)}</strong></div>
            <div><span>Net business result</span><strong className={net < 0 ? 'neg' : ''}>{money(net)}</strong></div>
            <div><span>Medical counted</span><strong>{money(report.medicalCounted)}</strong></div>
            <div><span>Charity</span><strong>{money(report.charity)}</strong></div>
          </section>

          <section className="card">
            <h2>Questions for your accountant</h2>
            <p className="muted no-print">Press "Talk it through" to work out any item with the assistant. When you settle it, it proposes a change; the report updates after you press Apply.</p>
            <ol className="tax-questions">
              {report.questions.map((q) => (
                <li key={q.title}>
                  <div>
                    <strong>{q.title}</strong>
                    {q.amount != null ? <span className="tax-amt">{money(q.amount)}</span> : null}
                    <p className="muted">{q.detail}</p>
                  </div>
                  <button type="button" className="secondary no-print" onClick={() => talk(q.ask)}>Talk it through</button>
                </li>
              ))}
            </ol>
          </section>

          <section className="card">
            <h2>Business: P&amp;K Publications (Schedule C)</h2>
            <table className="tax-table">
              <thead>
                <tr><th>Tax line</th><th>Charges</th><th>Spent</th><th>Deductible</th></tr>
              </thead>
              <tbody>
                {report.business.map((b) => (
                  <tr key={b.line}><td>{b.line}</td><td>{b.count}</td><td className="num">{money(b.spent)}</td><td className="num">{money(b.deductible)}</td></tr>
                ))}
                <tr>
                  <td>Vehicle: standard mileage, {report.miles.toFixed(1)} miles at ${report.mileageRate || '?'} a mile, {Math.round(settings.firearms_pct * 100)}% business</td>
                  <td>{report.trips.length} trips</td><td /><td className="num">{money(report.mileageDeduction)}</td>
                </tr>
                <tr className="total"><td>Total</td><td /><td className="num">{money(report.businessSpent)}</td><td className="num">{money(report.businessDeductible)}</td></tr>
              </tbody>
            </table>
            {!report.mileageRate ? <p className="status error">No IRS mileage rate saved for {year} yet. Ask the assistant to look it up and save it.</p> : null}
          </section>

          <section className="card">
            <h2>Business income</h2>
            <table className="tax-table">
              <tbody>
                {report.income.map((i, idx) => (
                  <tr key={idx}>
                    <td>{i.label}<p className="muted">{i.note}</p></td>
                    <td className="num">{money(i.amount)}</td>
                    <td className="no-print">
                      <button
                        type="button"
                        className="danger-small"
                        onClick={() => {
                          const list = (settings.income[year] ?? []).filter((_, j) => j !== idx)
                          void saveSettings({ ...settings, income: { ...settings.income, [year]: list } }, 'Income line removed.')
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <form
              className="inline-form no-print"
              onSubmit={(e) => {
                e.preventDefault()
                const amount = Number(incomeDraft.amount.replace(/[$,]/g, ''))
                if (!incomeDraft.label.trim() || !Number.isFinite(amount)) return
                const list = [...(settings.income[year] ?? []), { label: incomeDraft.label.trim(), amount }]
                void saveSettings({ ...settings, income: { ...settings.income, [year]: list } }, 'Income saved.')
                setIncomeDraft({ label: '', amount: '' })
              }}
            >
              <input placeholder="Income source, e.g. Amazon KDP royalties" value={incomeDraft.label} onChange={(e) => setIncomeDraft({ ...incomeDraft, label: e.target.value })} />
              <input placeholder="Amount" value={incomeDraft.amount} onChange={(e) => setIncomeDraft({ ...incomeDraft, amount: e.target.value })} />
              <button type="submit">Add income</button>
            </form>
          </section>

          <section className="card">
            <h2>Medical (Schedule A, if you itemize)</h2>
            <table className="tax-table">
              <thead><tr><th>Group</th><th>Charges</th><th>Spent</th><th>Counted</th></tr></thead>
              <tbody>
                {report.medical.map((m) => (
                  <tr key={m.line}><td>{m.line}</td><td>{m.count}</td><td className="num">{money(m.spent)}</td><td className="num">{money(m.counted)}</td></tr>
                ))}
                <tr className="total"><td>Total counted</td><td /><td /><td className="num">{money(report.medicalCounted)}</td></tr>
              </tbody>
            </table>
            <p className="muted">Medical costs count only above 7.5% of adjusted gross income, and only if you itemize.</p>
          </section>

          <section className="card">
            <h2>Charity and other itemized items</h2>
            <table className="tax-table">
              <tbody>
                <tr><td>Charitable gifts</td><td className="num">{money(report.charity)}</td></tr>
                {report.itemized.map((i) => (
                  <tr key={i.line}><td>{i.line}</td><td className="num">{money(i.spent)}</td></tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card">
            <h2>Mileage log</h2>
            <p className="muted">
              {report.trips.length} round trips, {report.miles.toFixed(1)} miles, built from range charges. Each trip counts once per day.
            </p>
            <details>
              <summary>Show trips</summary>
              <table className="tax-table">
                <thead><tr><th>Date</th><th>Destination</th><th>Round trip</th><th>Charge</th></tr></thead>
                <tbody>
                  {report.trips.map((t) => (
                    <tr key={t.date + t.destination.name}><td>{t.date}</td><td>{t.destination.name}</td><td className="num">{t.miles.toFixed(1)}</td><td className="muted">{t.why}</td></tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          <section className="card no-print">
            <h2>Your tax rules</h2>
            <p className="muted">
              Range costs count at a {Math.round(settings.firearms_pct * 100)}% business share. {settings.rules.length} rule{settings.rules.length === 1 ? '' : 's'} saved from your
              conversations, checked before the built-in rules.
            </p>
            <label>
              Range business share{' '}
              <select
                value={settings.firearms_pct}
                onChange={(e) => void saveSettings({ ...settings, firearms_pct: Number(e.target.value) }, 'Range business share saved.')}
              >
                {[1, 0.75, 0.5, 0.25, 0].map((v) => (
                  <option key={v} value={v}>{Math.round(v * 100)}%</option>
                ))}
              </select>
            </label>
            {settings.rules.length ? (
              <>
                <button type="button" className="secondary" onClick={() => setShowRules((v) => !v)}>
                  {showRules ? 'Hide saved rules' : `Show saved rules (${settings.rules.length})`}
                </button>
                {showRules ? (
                  <table className="tax-table">
                    <thead><tr><th>Payees matching</th><th>Goes to</th><th>Counted</th><th /></tr></thead>
                    <tbody>
                      {settings.rules.map((r, i) => (
                        <tr key={i}>
                          <td>{r.match || '(any)'}{r.categories?.length ? ` in ${r.categories.join(', ')}` : ''}{r.amounts?.length ? `, $${r.amounts.join(' or $')}` : ''}</td>
                          <td>{r.line}</td>
                          <td>{r.include ? 'Yes' : 'No'}</td>
                          <td>
                            <button
                              type="button"
                              className="danger-small"
                              onClick={() => void saveSettings({ ...settings, rules: settings.rules.filter((_, j) => j !== i) }, 'Rule removed.')}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </>
            ) : null}
          </section>

          <section className="card">
            <h2>Statements included</h2>
            <table className="tax-table">
              <thead><tr><th>Account</th><th>From</th><th>Through</th></tr></thead>
              <tbody>
                {report.coverage.map((c) => (
                  <tr key={c.account}><td>{c.account}</td><td>{c.first}</td><td>{c.last}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}

      <AssistantPanel
        userId={userId}
        categories={categories}
        ask={ask}
        context={`The user is on the Tax report page for ${year}. Current totals: business deductions ${money(report.businessDeductible)}, income ${money(report.incomeTotal)}, medical counted ${money(report.medicalCounted)}. Range business share ${Math.round(settings.firearms_pct * 100)}%.`}
        onApplied={(text) => {
          setNotice(text)
          setVersion((v) => v + 1)
        }}
      />
    </main>
  )
}
