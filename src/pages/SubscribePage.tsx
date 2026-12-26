import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { type BillingStatus, getBillingStatus, openBillingPortal, startCheckout } from '../lib/billing'

export default function SubscribePage() {
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'monthly' | 'yearly' | 'portal'>('')

  useEffect(() => {
    getBillingStatus(true).then(setStatus).catch((e) => setError(String(e.message ?? e)))
  }, [])

  if (status?.membership.active) return <Navigate to="/dashboard" replace />

  const m = status?.membership
  const p = status?.prices ?? { monthly: 14.99, yearly: 149, trial_days: 14 }
  const trial = !m?.had_subscription
  const yearlySaving = Math.round(p.monthly * 12 - p.yearly)

  const go = async (plan: 'monthly' | 'yearly') => {
    setError('')
    setBusy(plan)
    try {
      await startCheckout(plan)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy('')
    }
  }

  const portal = async () => {
    setError('')
    setBusy('portal')
    try {
      await openBillingPortal()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy('')
    }
  }

  return (
    <main className="page">
      <header className="page-header">
        <h1>Choose your plan</h1>
        <nav className="page-nav">
          <Link to="/welcome">What PK Analyzer does</Link>
          <button type="button" className="secondary" onClick={() => supabase?.auth.signOut()}>
            Sign Out
          </button>
        </nav>
      </header>

      {m?.reason === 'past_due' && (
        <section className="card sub-alert">
          <p>
            Your last payment did not go through, so your membership is paused. Update your card to pick up where you
            left off.
          </p>
          <button type="button" onClick={portal} disabled={busy !== ''}>
            {busy === 'portal' ? 'Opening...' : 'Update card'}
          </button>
        </section>
      )}
      {m?.reason === 'canceled' && (
        <section className="card sub-alert">
          <p>Your membership has ended. Your transactions, categories and rules are still saved. Subscribe again to use them.</p>
        </section>
      )}

      <p className="muted sub-intro">
        {trial
          ? `Try everything free for ${p.trial_days} days. You will not be charged until the trial ends, and you can cancel any time before then.`
          : 'Pick a plan to continue. You can cancel any time.'}
      </p>

      <div className="sub-plans">
        <section className="card sub-plan">
          <h2>Monthly</h2>
          <p className="sub-price">
            ${p.monthly.toFixed(2)}
            <span> a month</span>
          </p>
          <ul>
            <li>Unlimited statements and Quicken files</li>
            <li>Duplicate finder and payee rules</li>
            <li>Tax report and all reports</li>
            <li>The money assistant</li>
          </ul>
          <button type="button" onClick={() => go('monthly')} disabled={busy !== '' || !status}>
            {busy === 'monthly' ? 'Opening checkout...' : trial ? `Start ${p.trial_days}-day free trial` : 'Subscribe monthly'}
          </button>
        </section>

        <section className="card sub-plan sub-best">
          <div className="sub-tag">Best value</div>
          <h2>Yearly</h2>
          <p className="sub-price">
            ${p.yearly}
            <span> a year</span>
          </p>
          <p className="sub-save">Saves ${yearlySaving} compared with paying monthly</p>
          <ul>
            <li>Everything in Monthly</li>
            <li>One payment a year</li>
          </ul>
          <button type="button" onClick={() => go('yearly')} disabled={busy !== '' || !status}>
            {busy === 'yearly' ? 'Opening checkout...' : trial ? `Start ${p.trial_days}-day free trial` : 'Subscribe yearly'}
          </button>
        </section>
      </div>

      {error && <p className="error">{error}</p>}

      <p className="muted sub-fine">
        Payments are handled by Stripe. Your card number goes to Stripe, never to PK Analyzer.
        {m?.has_customer && (
          <>
            {' '}
            <button type="button" className="link-button" onClick={portal} disabled={busy !== ''}>
              Manage billing
            </button>
          </>
        )}
      </p>
    </main>
  )
}
