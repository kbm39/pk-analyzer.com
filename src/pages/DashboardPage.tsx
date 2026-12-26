import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { type Membership, formatDate, getBillingStatus, openBillingPortal } from '../lib/billing'
import { supabase } from '../lib/supabase'

export default function DashboardPage() {
  const [membership, setMembership] = useState<Membership | null>(null)
  const [billingError, setBillingError] = useState('')
  const welcome = new URLSearchParams(window.location.search).has('welcome')

  useEffect(() => {
    getBillingStatus().then((s) => setMembership(s.membership)).catch(() => {})
  }, [])

  const manage = async () => {
    setBillingError('')
    try {
      await openBillingPortal()
    } catch (e) {
      setBillingError(e instanceof Error ? e.message : String(e))
    }
  }

  const planLine = (() => {
    const m = membership
    if (!m) return ''
    if (m.reason === 'free') return 'Your account is free. No subscription needed.'
    if (m.reason === 'billing_off') return ''
    const plan = m.plan === 'yearly' ? 'Yearly plan ($149 a year)' : 'Monthly plan ($14.99 a month)'
    if (m.reason === 'trialing') return `${plan}. Free trial until ${formatDate(m.trial_end)}${m.cancel_at_period_end ? ', then it ends.' : ', then billing starts.'}`
    if (m.cancel_at_period_end) return `${plan}. Ends on ${formatDate(m.current_period_end)}.`
    return `${plan}. Renews on ${formatDate(m.current_period_end)}.`
  })()

  const handleSignOut = async () => {
    if (!supabase) {
      return
    }

    await supabase.auth.signOut()
  }

  return (
    <main className="page">
      <header className="page-header">
        <h1>Dashboard</h1>
        <nav className="page-nav">
          <Link to="/analyzer">Go to Analyzer</Link>
          <Link to="/reports">Reports</Link>
          <Link to="/tax">Tax report</Link>
          <button type="button" className="secondary" onClick={handleSignOut}>
            Sign Out
          </button>
        </nav>
      </header>
      {welcome && (
        <section className="card sub-alert">
          <p>Welcome to PK Analyzer. Your membership is set up. Start in the Analyzer by dropping in a statement.</p>
        </section>
      )}
      {planLine && (
        <section className="card">
          <h2>Membership</h2>
          <p className="muted">{planLine}</p>
          {membership?.has_customer && (
            <button type="button" className="secondary" onClick={manage}>
              Manage subscription
            </button>
          )}
          {billingError && <p className="error">{billingError}</p>}
        </section>
      )}
      <section className="card">
        <h2>Overview</h2>
        <p className="muted">
          Upload statements in the Analyzer, extract transactions, and refine category mappings.
        </p>
      </section>
    </main>
  )
}
