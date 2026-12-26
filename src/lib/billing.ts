import { supabase } from './supabase'

export type Membership = {
  active: boolean
  reason: 'free' | 'billing_off' | 'trialing' | 'active' | 'none' | 'past_due' | 'canceled'
  plan?: 'monthly' | 'yearly'
  trial_end?: number | null
  current_period_end?: number | null
  cancel_at_period_end?: boolean
  has_customer: boolean
  had_subscription: boolean
}

export type BillingStatus = {
  membership: Membership
  prices: { monthly: number; yearly: number; trial_days: number }
}

async function call(action: string, extra: Record<string, unknown> = {}) {
  if (!supabase) throw new Error('Missing Supabase configuration.')
  const token = (await supabase.auth.getSession()).data.session?.access_token
  if (!token) throw new Error('Please sign in again.')
  const r = await fetch('/api/billing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      action,
      ...extra,
      supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
      supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    }),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? `Billing error ${r.status}`)
  return data
}

let cached: { at: number; value: BillingStatus } | null = null

export async function getBillingStatus(force = false): Promise<BillingStatus> {
  if (!force && cached && Date.now() - cached.at < 60_000) return cached.value
  const value = (await call('status')) as BillingStatus
  cached = { at: Date.now(), value }
  return value
}

export function clearBillingCache() {
  cached = null
}

export async function startCheckout(plan: 'monthly' | 'yearly') {
  const { url } = await call('checkout', { plan })
  window.location.href = url
}

export async function openBillingPortal() {
  const { url } = await call('portal')
  window.location.href = url
}

export function formatDate(unix?: number | null) {
  if (!unix) return ''
  return new Date(unix * 1000).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
}
