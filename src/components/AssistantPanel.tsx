import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

type Sample = { date: string; description: string; amount: number; category: string }
type TaxRuleIn = {
  match: string
  categories?: string[]
  amounts?: number[]
  section: string
  line: string
  include: boolean
  share?: 'firearms' | number
  meal?: boolean
  note?: string
}
type Change = {
  kind: 'recategorize' | 'set_account' | 'payee_rule' | 'tax_rule' | 'tax_setting' | 'balance_item'
  item?: { side: 'asset' | 'liability'; entity: string; name: string; value: number; note?: string }
  rule?: TaxRuleIn
  setting?: 'firearms_pct' | 'mileage_rate'
  value?: number
  year?: string
  transaction_ids?: number[]
  to_category?: string
  to_account?: string
  pattern?: string
  reason?: string
  count?: number
  samples?: Sample[]
}
type Proposal = { summary: string; changes: Change[]; status?: 'applied' | 'dismissed' | 'applying'; result?: string }
type Message = { role: 'user' | 'assistant'; content: string; proposals?: Proposal[] }

const STARTERS = [
  'How much did I spend on business software this year?',
  'What is still in Other that might be a business expense?',
  'Which charges might be deductible as medical?',
]

const fmt = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function AssistantPanel({
  userId,
  categories,
  onApplied,
  ask: askRequest,
  context,
}: {
  userId: string | null
  categories: string[]
  onApplied: (message: string) => void
  ask?: { text: string; n: number } | null
  context?: string
}) {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy])

  useEffect(() => {
    if (askRequest?.text) {
      setOpen(true)
      void ask(askRequest.text)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askRequest?.n])

  const ask = async (text: string) => {
    const question = text.trim()
    if (!question || busy || !supabase) return
    setError('')
    const next: Message[] = [...messages, { role: 'user', content: question }]
    setMessages(next)
    setDraft('')
    setBusy(true)
    try {
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token
      if (!token) throw new Error('Please sign in again.')
      const r = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          messages: next.map((m) => ({
            role: m.role,
            content:
              m.content +
              (m.proposals?.length
                ? '\n\n[Proposals shown to the user: ' +
                  m.proposals.map((p) => `${p.summary} (${p.status ?? 'waiting'})`).join('; ') +
                  ']'
                : ''),
          })),
          context,
          supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
          supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        }),
      })
      const out = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(out.error || 'The assistant is unavailable right now.')
      setMessages([...next, { role: 'assistant', content: out.reply || '', proposals: out.proposals ?? [] }])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const setProposal = (mi: number, pi: number, patch: Partial<Proposal>) =>
    setMessages((prev) =>
      prev.map((m, i) =>
        i !== mi ? m : { ...m, proposals: m.proposals?.map((p, j) => (j === pi ? { ...p, ...patch } : p)) },
      ),
    )

  const apply = async (mi: number, pi: number, proposal: Proposal) => {
    if (!supabase || !userId) return
    setProposal(mi, pi, { status: 'applying' })
    let moved = 0
    let rules = 0
    try {
      for (const c of proposal.changes) {
        if (c.kind === 'recategorize' && c.to_category && c.transaction_ids?.length) {
          if (!categories.includes(c.to_category)) {
            await supabase.from('categories').insert({ user_id: userId, name: c.to_category })
          }
          for (let i = 0; i < c.transaction_ids.length; i += 500) {
            const { error: e } = await supabase
              .from('transactions')
              .update({ category_name: c.to_category })
              .eq('user_id', userId)
              .in('id', c.transaction_ids.slice(i, i + 500))
            if (e) throw e
          }
          moved += c.transaction_ids.length
        }
        if (c.kind === 'set_account' && c.to_account && c.transaction_ids?.length) {
          for (let i = 0; i < c.transaction_ids.length; i += 500) {
            const { error: e } = await supabase
              .from('transactions')
              .update({ account: c.to_account })
              .eq('user_id', userId)
              .in('id', c.transaction_ids.slice(i, i + 500))
            if (e) throw e
          }
          moved += c.transaction_ids.length
        }
        if ((c.kind === 'tax_rule' && c.rule) || (c.kind === 'tax_setting' && c.setting) || (c.kind === 'balance_item' && c.item)) {
          const { data: row } = await supabase.from('tax_settings').select('settings').eq('user_id', userId).maybeSingle()
          const current = ((row as { settings?: Record<string, any> } | null)?.settings ?? {}) as Record<string, any>
          const next: Record<string, any> = { ...current }
          if (c.kind === 'tax_rule' && c.rule) next.rules = [c.rule, ...((current.rules as unknown[]) ?? [])]
          if (c.kind === 'tax_setting' && c.setting === 'firearms_pct' && typeof c.value === 'number') next.firearms_pct = c.value
          if (c.kind === 'tax_setting' && c.setting === 'mileage_rate' && typeof c.value === 'number' && c.year) {
            next.mileage_rates = { ...(current.mileage_rates ?? {}), [c.year]: c.value }
          }
          if (c.kind === 'balance_item' && c.item) {
            const bs = (current.balance_sheet as { as_of?: string; items?: unknown[] } | undefined) ?? {}
            next.balance_sheet = { ...bs, items: [...(bs.items ?? []), { id: String(Date.now()) + Math.random().toString(36).slice(2, 6), ...c.item }] }
          }
          const { error: e } = await supabase.from('tax_settings').upsert({ user_id: userId, settings: next, updated_at: new Date().toISOString() })
          if (e) throw e
          rules += 1
        }
        if (c.kind === 'payee_rule' && c.pattern && c.to_category) {
          const { data: existing } = await supabase
            .from('payee_rules')
            .select('id')
            .eq('user_id', userId)
            .eq('payee_pattern', c.pattern)
            .limit(1)
          if (existing && existing.length) {
            const { error: e } = await supabase.from('payee_rules').update({ category_name: c.to_category }).eq('id', existing[0].id)
            if (e) throw e
          } else {
            const { error: e } = await supabase
              .from('payee_rules')
              .insert({ user_id: userId, payee_pattern: c.pattern, category_name: c.to_category })
            if (e) throw e
          }
          rules += 1
        }
      }
      const result = [moved ? `${moved} transaction${moved === 1 ? '' : 's'} updated` : '', rules ? `${rules} rule${rules === 1 ? '' : 's'} saved` : '']
        .filter(Boolean)
        .join(', ')
      setProposal(mi, pi, { status: 'applied', result })
      onApplied(`Assistant changes applied: ${result}.`)
    } catch (e) {
      setProposal(mi, pi, { status: undefined })
      setError(e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e))
    }
  }

  if (!open) {
    return (
      <button type="button" className="ai-launch" onClick={() => setOpen(true)}>
        Ask about your money
      </button>
    )
  }

  return (
    <aside className="ai-panel" aria-label="Assistant">
      <header className="ai-head">
        <strong>Assistant</strong>
        <span className="muted">Changes happen only when you press Apply</span>
        <button type="button" className="ai-close" onClick={() => setOpen(false)} aria-label="Close">
          ×
        </button>
      </header>
      <div className="ai-body">
        {!messages.length ? (
          <div className="ai-empty">
            <p>Ask about your spending, how something should be filed, or what may matter at tax time. I can also propose category changes for you to approve.</p>
            {STARTERS.map((s) => (
              <button key={s} type="button" className="ai-starter" onClick={() => ask(s)}>
                {s}
              </button>
            ))}
          </div>
        ) : null}
        {messages.map((m, mi) => (
          <div key={mi} className={`ai-msg ai-${m.role}`}>
            {m.content ? <div className="ai-text">{m.content}</div> : null}
            {m.proposals?.map((p, pi) => (
              <div key={pi} className="ai-prop">
                <p className="ai-prop-sum">{p.summary}</p>
                {p.changes.map((c, ci) => (
                  <div key={ci} className="ai-change">
                    {c.kind === 'recategorize' ? (
                      <p><b>Move {c.count} transaction{c.count === 1 ? '' : 's'}</b> to <b>{c.to_category}</b></p>
                    ) : c.kind === 'set_account' ? (
                      <p><b>Relabel {c.count} transaction{c.count === 1 ? '' : 's'}</b> as <b>{c.to_account}</b></p>
                    ) : c.kind === 'tax_rule' && c.rule ? (
                      <p>
                        <b>Tax rule:</b> charges matching "{c.rule.match || 'any'}"{c.rule.categories?.length ? ` in ${c.rule.categories.join(', ')}` : ''}
                        {c.rule.amounts?.length ? ` for $${c.rule.amounts.join(' or $')}` : ''} go to <b>{c.rule.line}</b> ({c.rule.include ? 'counted' : 'not counted'}
                        {typeof c.rule.share === 'number' ? `, ${Math.round(c.rule.share * 100)}% business` : c.rule.share === 'firearms' ? ', at the range share' : ''})
                      </p>
                    ) : c.kind === 'balance_item' && c.item ? (
                      <p>
                        <b>Balance sheet:</b> add {c.item.side === 'asset' ? 'asset' : 'liability'} "{c.item.name}" ({c.item.entity}) at <b>{fmt(c.item.value)}</b>
                      </p>
                    ) : c.kind === 'tax_setting' ? (
                      <p>
                        <b>Tax setting:</b>{' '}
                        {c.setting === 'firearms_pct' ? `range costs at a ${Math.round((c.value ?? 0) * 100)}% business share` : `IRS mileage rate for ${c.year}: $${c.value} a mile`}
                      </p>
                    ) : (
                      <p><b>New rule:</b> file payees containing "{c.pattern}" under <b>{c.to_category}</b></p>
                    )}
                    {c.samples?.length ? (
                      <ul>
                        {c.samples.map((s, si) => (
                          <li key={si}>
                            {s.date} {s.description} {fmt(s.amount)} <span className="muted">({s.category})</span>
                          </li>
                        ))}
                        {(c.count ?? 0) > c.samples.length ? <li className="muted">and {(c.count ?? 0) - c.samples.length} more</li> : null}
                      </ul>
                    ) : null}
                  </div>
                ))}
                {p.status === 'applied' ? (
                  <p className="status success">Applied: {p.result}</p>
                ) : p.status === 'dismissed' ? (
                  <p className="muted">Dismissed</p>
                ) : (
                  <div className="ai-prop-act">
                    <button type="button" disabled={p.status === 'applying'} onClick={() => apply(mi, pi, p)}>
                      {p.status === 'applying' ? 'Applying...' : 'Apply'}
                    </button>
                    <button type="button" className="secondary" onClick={() => setProposal(mi, pi, { status: 'dismissed' })}>
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
        {busy ? <div className="ai-msg ai-assistant ai-thinking">Looking through your transactions...</div> : null}
        {error ? <p className="status error">{error}</p> : null}
        <div ref={endRef} />
      </div>
      <form
        className="ai-input"
        onSubmit={(e) => {
          e.preventDefault()
          ask(draft)
        }}
      >
        <textarea
          value={draft}
          placeholder="Ask a question..."
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              ask(draft)
            }
          }}
        />
        <button type="submit" disabled={busy || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  )
}
