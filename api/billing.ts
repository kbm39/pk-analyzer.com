import type { VercelRequest, VercelResponse } from '@vercel/node'
import { PLAN_KEYS, TRIAL_DAYS, billingEnabled, findCustomer, membershipFor, stripe, userFromRequest } from './_billing.js'

/*
  One endpoint for membership:
  - action "status": is this user's membership active, and on which plan
  - action "checkout": start Stripe's hosted checkout for the monthly or yearly plan
  - action "portal": open Stripe's page where members update their card or cancel
*/

function originOf(req: VercelRequest) {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? 'www.pk-analyzer.com')
  const proto = String(req.headers['x-forwarded-proto'] ?? 'https')
  return `${proto}://${host}`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const body = (req.body ?? {}) as Record<string, unknown>
  const who = await userFromRequest(req.headers.authorization, body)
  if ('error' in who) return res.status(who.status).json({ error: who.error })
  const { user } = who
  const action = String(body.action ?? 'status')

  try {
    if (action === 'status') {
      return res.json({ membership: await membershipFor(user), prices: { monthly: 14.99, yearly: 149, trial_days: TRIAL_DAYS } })
    }

    if (!billingEnabled()) return res.status(400).json({ error: 'Billing is not set up yet.' })
    const origin = originOf(req)

    if (action === 'checkout') {
      const plan = body.plan === 'yearly' ? 'yearly' : 'monthly'
      const current = await membershipFor(user)
      if (current.active) return res.status(400).json({ error: 'Your membership is already active.' })

      const prices = await stripe('GET', 'prices', { 'lookup_keys[]': PLAN_KEYS[plan], active: true })
      const price = prices.data?.[0]
      if (!price) return res.status(500).json({ error: `The ${plan} price is missing in Stripe.` })

      let customer = await findCustomer(user)
      if (!customer) {
        customer = await stripe('POST', 'customers', {
          email: user.email,
          'metadata[supabase_user_id]': user.id,
        })
      }

      const session = await stripe('POST', 'checkout/sessions', {
        mode: 'subscription',
        customer: customer.id,
        client_reference_id: user.id,
        'line_items[0][price]': price.id,
        'line_items[0][quantity]': 1,
        // One free trial per person: no trial if they have subscribed before.
        'subscription_data[trial_period_days]': current.had_subscription ? undefined : TRIAL_DAYS,
        'subscription_data[metadata][supabase_user_id]': user.id,
        allow_promotion_codes: true,
        success_url: `${origin}/dashboard?welcome=1`,
        cancel_url: `${origin}/subscribe`,
      })
      return res.json({ url: session.url })
    }

    if (action === 'portal') {
      const customer = await findCustomer(user)
      if (!customer) return res.status(400).json({ error: 'No membership found for this account.' })
      const session = await stripe('POST', 'billing_portal/sessions', {
        customer: customer.id,
        return_url: `${origin}/dashboard`,
      })
      return res.json({ url: session.url })
    }

    return res.status(400).json({ error: 'Unknown action' })
  } catch (e) {
    console.error('billing error', e)
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Billing error' })
  }
}
