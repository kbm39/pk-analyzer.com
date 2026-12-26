import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'

/*
  Shared membership check for the server functions.
  Stripe is called with plain HTTPS requests; card details never reach this site.
  Billing is switched on only when STRIPE_SECRET_KEY is set in Vercel. Until then everyone
  who can sign in keeps full access, exactly as before.
*/

// Accounts that never pay. FREE_EMAILS in Vercel can add more, separated by commas.
const ALWAYS_FREE = ['kbm3973@me.com', 'kevin.martin@fora.travel']

export const PLAN_KEYS = { monthly: 'pk_monthly', yearly: 'pk_yearly' } as const
export const TRIAL_DAYS = 14

export function billingEnabled() {
  return Boolean(process.env.STRIPE_SECRET_KEY)
}

export function supabaseFor(token: string, body: Record<string, unknown> = {}): SupabaseClient | null {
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

export async function userFromRequest(
  authHeader: unknown,
  body: Record<string, unknown> = {},
): Promise<{ user: User; db: SupabaseClient } | { error: string; status: number }> {
  const token = String(authHeader ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return { error: 'Please sign in again.', status: 401 }
  const db = supabaseFor(token, body)
  if (!db) return { error: 'Server missing Supabase settings', status: 500 }
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) return { error: 'Please sign in again.', status: 401 }
  return { user: data.user, db }
}

export function isFree(email: string | undefined) {
  const list = [...ALWAYS_FREE, ...(process.env.FREE_EMAILS ?? '').split(',')]
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  return Boolean(email && list.includes(email.toLowerCase()))
}

function form(params: Record<string, string | number | boolean | undefined>) {
  const f = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) f.append(k, String(v))
  return f
}

export async function stripe(method: 'GET' | 'POST', path: string, params: Record<string, string | number | boolean | undefined> = {}) {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('Billing is not set up yet.')
  const qs = form(params).toString()
  const r = await fetch(`https://api.stripe.com/v1/${path}${method === 'GET' && qs ? `?${qs}` : ''}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' ? qs : undefined,
  })
  const data = (await r.json().catch(() => ({}))) as any
  if (!r.ok) throw new Error(data?.error?.message ?? `Stripe error ${r.status}`)
  return data
}

// The Stripe customer that belongs to this user: same email and tagged with this user's id.
export async function findCustomer(user: User): Promise<any | null> {
  if (!user.email) return null
  const list = await stripe('GET', 'customers', { email: user.email, limit: 20 })
  return (list.data ?? []).find((c: any) => c?.metadata?.supabase_user_id === user.id) ?? null
}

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

export async function membershipFor(user: User): Promise<Membership> {
  if (isFree(user.email)) return { active: true, reason: 'free', has_customer: false, had_subscription: false }
  if (!billingEnabled()) return { active: true, reason: 'billing_off', has_customer: false, had_subscription: false }
  const customer = await findCustomer(user)
  if (!customer) return { active: false, reason: 'none', has_customer: false, had_subscription: false }
  const subs = await stripe('GET', 'subscriptions', { customer: customer.id, status: 'all', limit: 20 })
  const all: any[] = subs.data ?? []
  const live = all.find((s) => s.status === 'active' || s.status === 'trialing')
  const base = { has_customer: true, had_subscription: all.length > 0 }
  if (live) {
    const interval = live.items?.data?.[0]?.price?.recurring?.interval
    return {
      ...base,
      active: true,
      reason: live.status,
      plan: interval === 'year' ? 'yearly' : 'monthly',
      trial_end: live.trial_end ?? null,
      current_period_end: live.items?.data?.[0]?.current_period_end ?? live.current_period_end ?? null,
      cancel_at_period_end: Boolean(live.cancel_at_period_end),
    }
  }
  const pastDue = all.find((s) => s.status === 'past_due' || s.status === 'unpaid')
  return { ...base, active: false, reason: pastDue ? 'past_due' : all.length ? 'canceled' : 'none' }
}
