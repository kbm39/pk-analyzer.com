/*
  Tax report: sorts one year's transactions into Schedule C business lines,
  medical, charity and other itemized items, removes Quicken copies of card
  charges, builds the range mileage log, and lists questions for the
  accountant. Rules are data: the defaults below hold the decisions Kevin made
  for 2026, and rules saved in tax_settings (by the user or the assistant) are
  checked first. This organizes records; it is not tax advice.
*/

export type Tx = { id: number; date: string; description: string; amount: number; category: string; account: string; source: string }

export type Section = 'business' | 'medical' | 'charity' | 'itemized' | 'exclude'

export type TaxRule = {
  match: string // regular expression, matched against the description, case-insensitive
  categories?: string[] // only for transactions in these categories (empty: any)
  amounts?: number[] // only these exact amounts (dollars, positive)
  section: Section
  line: string
  include: boolean
  share?: 'firearms' | number // business share; 'firearms' uses the saved firearms share
  meal?: boolean // business meals: 50% limit
  note?: string
}

export type Destination = { name: string; match: string; out: number; back: number }

export type IncomeItem = { label: string; amount: number; note?: string }

export type TaxSettings = {
  firearms_pct: number
  mileage_rates: Record<string, number>
  destinations: Destination[]
  income: Record<string, IncomeItem[]>
  rules: TaxRule[]
}

export const DEFAULT_SETTINGS: TaxSettings = {
  firearms_pct: 0.5,
  mileage_rates: { '2025': 0.7, '2026': 0.725 },
  destinations: [
    { name: 'Smokin Barrel, Simi Valley', match: "SMOKIN BARREL|CARL'?S JR.*397", out: 35, back: 35 },
    { name: 'Oak Tree Gun Club, Newhall', match: 'OAK TREE GUN', out: 24.1, back: 23.1 },
    { name: 'Angeles Shooting Ranges, Sylmar', match: 'ANGELES SHOOT', out: 25.5, back: 24.8 },
  ],
  income: {
    '2026': [
      { label: 'Amazon KDP royalties, Jan-Dec 2026', amount: 5258.58, note: 'KDP estimate by month of sale; the accountant should use Amazon payments and the 1099' },
    ],
  },
  rules: [],
}

const B = (match: string, line: string, extra: Partial<TaxRule> = {}): TaxRule => ({ match, line, section: 'business', include: true, ...extra })
const BIZ_CATS = ['PK']
const OTHER = ['Other']

// Order matters: the first matching rule wins.
export const DEFAULT_RULES: TaxRule[] = [
  // Not purchases, or not business
  { match: 'BEST BUY AUTO PYMT', categories: BIZ_CATS, section: 'exclude', line: 'Card payment, not a purchase', include: false },
  { match: 'NEWREZ|SHELLPOIN', section: 'exclude', line: 'Mortgage payment (interest comes from Form 1098)', include: false },
  { match: 'UBER EATS', categories: ['Transport'], section: 'exclude', line: 'Food delivery, not transport', include: false },
  { match: '^AMERICAN\\d|CITI FLEX PAY CREDIT', categories: ['Transport'], section: 'exclude', line: 'Family airfare and its credits (personal)', include: false },
  { match: 'CHEVRON|UNION 76|EXXON|SHELL|ARCO|RALPHS FUEL|FUEL|CAR WASH|JLR|FINISH LINE', categories: ['Transport'], section: 'exclude', line: 'Fuel and car costs (standard mileage rate is used)', include: false },
  // Business, flagged
  B('C2 TACTICAL', 'Review: possibly firearms, filed under PK', { include: false, categories: BIZ_CATS, note: 'Move to firearms training if it was for the business' }),
  B('BEST PRICE CLUB', 'Software, AI tools & subscriptions', { categories: [...BIZ_CATS, ...OTHER], note: 'Best Price Club, an app Kevin is developing' }),
  B('SIRIUS', 'Review: possibly personal', { include: false, categories: BIZ_CATS, note: 'Include only if used for the business' }),
  // Firearms research (business share)
  B("CARL'?S JR", 'Business meals (50% deductible)', { categories: ['Guns'], share: 'firearms', meal: true, note: 'Lunch on range trips' }),
  B('USCCA|DELTA DEFENSE', 'Firearms training: memberships & insurance', { categories: ['Guns', ...OTHER], share: 'firearms' }),
  B('', 'Firearms training: range fees, ammo & gear', { categories: ['Guns'], share: 'firearms', note: 'Research for the thrillers and the gun memoir' }),
  // Transport that counts
  B('PARKING|PARKIN|LADOT|METER|TOLL', 'Parking & tolls (business trips)', { categories: ['Transport'] }),
  B('UBER|LYFT|LIMO|TAXI', 'Rideshare & taxi (business trips)', { categories: ['Transport'], note: 'Needs a business purpose for each ride' }),
  { match: '', categories: ['Transport'], section: 'business', line: 'Review: other transport', include: false },
  // P&K lines
  B('AMAZON MEDIA GROUP|PUBBY|CONTENTCREATOR|PAGEONETRAFFIC', 'Advertising & marketing', { categories: BIZ_CATS }),
  B('FIVERR', 'Contract labor (freelancers)', { categories: BIZ_CATS }),
  B('PUBLIC STORAGE', 'Rent: storage unit', { categories: BIZ_CATS }),
  B('CPA|WELDON|CORPNET|LEGALZOOM|DOCDRAFT', 'Legal & professional services', { categories: BIZ_CATS }),
  B('FEDEX|STAPLES|STAMPS\\.COM|AUCTANE|OPEN BOOK|OFFICE DEPOT', 'Office expense, postage & printing', { categories: BIZ_CATS }),
  B('BEST BUY', 'Equipment & electronics', { categories: BIZ_CATS, note: 'Larger items may need to be depreciated' }),
  B('^GUSTO', 'Payroll service fees (Gusto)', { categories: BIZ_CATS }),
  B('ANTHROPIC|CLAUDE|OPENAI|CHATGPT|KLING|MIDJOURNEY|PROWRITINGAID|SUDOWRITE|CLOUDFLARE|SUPABASE|LOVABLE|PERPLEXITY|VIDMUSE|DEEVID|DESCRIPT|ADOBE|CURSOR|VELLUM|PADDLE|INVIDEO|CODEFINITY|AUTHORS AI|ATLASSIAN|TRELLO|CAPCUT|SERPAPI|CANVA|WIX|VERCEL|NOTION|JUMP DESKTOP|SUPERWHISPER|TRIGGER\\.DEV|ELEVENLABS|DROPBOX|RAILWAY|RUNWAY|NAME-CHEAP|NORTON|SIMPLYWISE|DASHVERSE|GOOGLE|GITHUB|HIGGSFIELD|ZAPIER|SUNO|HEYGEN|ZOOM\\.COM',
    'Software, AI tools & subscriptions', { categories: BIZ_CATS }),
  B('SMOKIN|JACOB GREY|TURNER.?S OUTDOOR|ANGELES SHOOT', 'Firearms training: range fees, ammo & gear', { categories: OTHER, share: 'firearms' }),
  B('', 'Other P&K business expenses', { categories: BIZ_CATS, note: 'Check the business purpose' }),
  // Medical (Schedule A)
  { match: 'ONEREP', section: 'medical', line: 'Not medical (misfiled)', include: false, note: 'Privacy service' },
  { match: 'DESIGNS FOR HEALTH', section: 'medical', line: 'Supplements on nutritionist advice (accountant to decide)', include: false, note: 'Recommended by the nutritionist the doctor referred Kevin to; a doctor note would strengthen it' },
  { match: 'OURARING|WITHINGS', section: 'medical', line: 'Probably not deductible', include: false, note: 'Deductible only if prescribed for a condition' },
  { match: 'CLUBCORP|BEACHFRONT POOLS|LESLIES POOL', section: 'medical', line: 'Prescribed exercise (needs doctor letter)', include: true, note: 'Exercise prescribed by a doctor; keep the letter or prescription' },
  { match: '^CHECK', categories: ['Healthcare'], section: 'medical', line: 'Prescribed exercise (needs doctor letter)', include: true, note: 'Personal trainer, prescribed by a doctor' },
  { match: '^CHECK', categories: ['Healthcare', ...OTHER], amounts: [150], section: 'medical', line: 'Prescribed exercise (needs doctor letter)', include: true, note: 'Personal trainer, prescribed by a doctor' },
  { match: '^CASH', categories: ['Healthcare'], amounts: [200], section: 'medical', line: 'Prescribed exercise (needs doctor letter)', include: true, note: 'Cash to the personal trainer' },
  { match: '^CASH', categories: ['Healthcare'], amounts: [100, 150, 300], section: 'medical', line: 'Likely deductible medical', include: true, note: 'Cash paid for health care; keep receipts' },
  { match: 'DEREK ?JOHNSON', section: 'medical', line: 'Likely deductible medical', include: true, note: 'Nutritionist on a doctor referral' },
  { match: 'BASHIR ZYAR', categories: ['Healthcare'], section: 'medical', line: 'Likely deductible medical', include: true, note: 'Driver to medical care when unable to drive' },
  { match: '^CASH|ZELLE', categories: ['Healthcare'], section: 'medical', line: 'Needs a receipt', include: false, note: 'Count only with a receipt' },
  { match: 'BETH LO|VOKSHOOR|FUNCTION HEALTH|MARISA CHANG|FORWARD MOTION', categories: ['Healthcare', ...OTHER], section: 'medical', line: 'Likely deductible medical', include: true },
  { match: 'COHEN HEALTHCARE|CEDARS|PROVID|LENSCRAFTERS|DR MARISA|MORDO|UC REGENTS|UCLA|VENTANA|HEALTHTRACK|RESMED|EXER', categories: ['Healthcare'], section: 'medical', line: 'Likely deductible medical', include: true },
  { match: 'CVS|WALGREENS|PHARMACY', categories: ['Healthcare'], section: 'medical', line: 'Likely deductible medical', include: true, note: 'Count prescriptions and medical items only' },
  { match: '', categories: ['Healthcare'], section: 'medical', line: 'Needs review', include: false, note: 'Unclear whether medical' },
  // Charity and other itemized
  { match: '', categories: ['charity', 'Charity'], section: 'charity', line: 'Charitable gifts', include: true, note: 'Keep the acknowledgment for any gift of $250 or more' },
  { match: 'STATE OF CALIF DMV', section: 'itemized', line: 'DMV registration (value-based part only)', include: true, note: 'Only the part based on the car value counts, as personal property tax' },
]

export const BUSINESS_LINES = [
  'Advertising & marketing', 'Contract labor (freelancers)', 'Rent: storage unit', 'Legal & professional services',
  'Office expense, postage & printing', 'Equipment & electronics', 'Software, AI tools & subscriptions', 'Payroll service fees (Gusto)',
  'Other P&K business expenses', 'Firearms training: range fees, ammo & gear', 'Firearms training: memberships & insurance',
  'Business meals (50% deductible)', 'Parking & tolls (business trips)', 'Rideshare & taxi (business trips)',
]

export type Classified = Tx & {
  section: Section | null
  line: string
  include: boolean
  spent: number // positive = money out
  deductible: number
  note: string
  duplicateOf?: Tx
  fromRule: 'saved' | 'default' | null
}

const cache = new Map<string, RegExp>()
const re = (s: string) => {
  if (!cache.has(s)) {
    try {
      cache.set(s, new RegExp(s, 'i'))
    } catch {
      cache.set(s, /$^/)
    }
  }
  return cache.get(s)!
}

function ruleMatches(r: TaxRule, t: Tx) {
  if (r.categories?.length && !r.categories.some((c) => c.toLowerCase() === t.category.toLowerCase())) return false
  if (r.amounts?.length && !r.amounts.some((a) => Math.abs(Math.abs(t.amount) - a) < 0.005)) return false
  return !r.match || re(r.match).test(t.description)
}

const days = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000)

/** Quicken ledger lines that repeat a card charge: same amount, dates within 3 days. */
export function findQuickenCopies(rows: Tx[]): Map<number, Tx> {
  const byAmount = new Map<number, Tx[]>()
  for (const t of rows) {
    if (t.account === 'Quicken ledger') continue
    const k = Math.round(t.amount * 100)
    byAmount.set(k, [...(byAmount.get(k) ?? []), t])
  }
  const used = new Set<number>()
  const out = new Map<number, Tx>()
  for (const q of rows.filter((t) => t.account === 'Quicken ledger').sort((a, b) => a.date.localeCompare(b.date))) {
    const cands = (byAmount.get(Math.round(q.amount * 100)) ?? []).filter((c) => !used.has(c.id) && days(c.date, q.date) <= 3)
    if (!cands.length) continue
    const best = cands.reduce((a, b) => (days(a.date, q.date) <= days(b.date, q.date) ? a : b))
    used.add(best.id)
    out.set(q.id, best)
  }
  return out
}

export function classify(rows: Tx[], settings: TaxSettings): Classified[] {
  const copies = findQuickenCopies(rows)
  const saved = settings.rules ?? []
  return rows.map((t) => {
    let rule: TaxRule | undefined = saved.find((r) => ruleMatches(r, t))
    const fromRule = rule ? 'saved' : null
    rule = rule ?? DEFAULT_RULES.find((r) => ruleMatches(r, t))
    const spent = -t.amount
    if (!rule) return { ...t, section: null, line: '', include: false, spent, deductible: 0, note: '', fromRule: null }
    const dup = copies.get(t.id)
    if (dup && rule.section !== 'exclude') {
      return { ...t, section: rule.section, line: rule.line, include: false, spent, deductible: 0, note: `Same charge is on ${dup.account} (${dup.date}); counted there`, duplicateOf: dup, fromRule: fromRule ?? 'default' }
    }
    const share = rule.share === 'firearms' ? settings.firearms_pct : typeof rule.share === 'number' ? rule.share : 1
    const deductible = rule.include ? spent * share * (rule.meal ? 0.5 : 1) : 0
    return { ...t, section: rule.section, line: rule.line, include: rule.include, spent, deductible, note: rule.note ?? '', fromRule: fromRule ?? 'default' }
  })
}

export type Trip = { date: string; destination: Destination; miles: number; why: string }

export function mileageTrips(items: Classified[], settings: TaxSettings): Trip[] {
  const trips = new Map<string, Trip>()
  for (const t of items) {
    if (t.duplicateOf || !t.line.startsWith('Firearms') && !t.line.startsWith('Business meals')) continue
    const d = settings.destinations.find((x) => re(x.match).test(t.description))
    if (!d) continue
    const key = `${t.date}|${d.name}`
    if (!trips.has(key)) trips.set(key, { date: t.date, destination: d, miles: d.out + d.back, why: t.description })
  }
  return [...trips.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export type Report = {
  year: string
  items: Classified[]
  business: { line: string; spent: number; deductible: number; count: number }[]
  businessSpent: number
  businessDeductible: number
  trips: Trip[]
  miles: number
  mileageRate: number
  mileageDeduction: number
  income: IncomeItem[]
  incomeTotal: number
  medical: { line: string; spent: number; counted: number; count: number }[]
  medicalCounted: number
  charity: number
  itemized: { line: string; spent: number; count: number }[]
  questions: Question[]
  coverage: { account: string; first: string; last: string }[]
}

export type Question = { title: string; amount: number | null; detail: string; ask: string }

const r2 = (n: number) => Math.round(n * 100) / 100

export function buildReport(year: string, rows: Tx[], settings: TaxSettings): Report {
  const items = classify(rows, settings)
  const sum = (xs: Classified[], f: (c: Classified) => number) => r2(xs.reduce((s, c) => s + f(c), 0))
  const biz = items.filter((c) => c.section === 'business' && c.include)
  const business = BUSINESS_LINES.map((line) => {
    const xs = biz.filter((c) => c.line === line)
    return { line, spent: sum(xs, (c) => c.spent), deductible: sum(xs, (c) => c.deductible), count: xs.length }
  }).filter((b) => b.count)
  for (const extra of new Set(biz.map((c) => c.line).filter((l) => !BUSINESS_LINES.includes(l)))) {
    const xs = biz.filter((c) => c.line === extra)
    business.push({ line: extra, spent: sum(xs, (c) => c.spent), deductible: sum(xs, (c) => c.deductible), count: xs.length })
  }
  const trips = mileageTrips(items, settings)
  const miles = r2(trips.reduce((s, t) => s + t.miles, 0))
  const mileageRate = settings.mileage_rates[year] ?? 0
  const mileageDeduction = r2(miles * mileageRate * settings.firearms_pct)
  const income = settings.income[year] ?? []
  const incomeTotal = r2(income.reduce((s, i) => s + i.amount, 0))
  const medItems = items.filter((c) => c.section === 'medical' && !c.duplicateOf)
  const medical = [...new Set(medItems.map((c) => c.line))].map((line) => {
    const xs = medItems.filter((c) => c.line === line)
    return { line, spent: sum(xs, (c) => c.spent), counted: sum(xs, (c) => c.deductible), count: xs.length }
  }).sort((a, b) => b.counted - a.counted || b.spent - a.spent)
  const charity = sum(items.filter((c) => c.section === 'charity' && !c.duplicateOf), (c) => c.spent)
  const itemizedItems = items.filter((c) => c.section === 'itemized' && !c.duplicateOf)
  const itemized = [...new Set(itemizedItems.map((c) => c.line))].map((line) => {
    const xs = itemizedItems.filter((c) => c.line === line)
    return { line, spent: sum(xs, (c) => c.spent), count: xs.length }
  })

  const questions: Question[] = []
  const flagged = items.filter((c) => (c.section === 'business' || c.section === 'medical') && !c.include && !c.duplicateOf && c.spent > 0)
  for (const line of [...new Set(flagged.map((c) => c.line))]) {
    const xs = flagged.filter((c) => c.line === line)
    const top = xs.slice().sort((a, b) => b.spent - a.spent).slice(0, 4).map((c) => `${c.description} $${c.spent.toFixed(2)} on ${c.date}`)
    questions.push({
      title: line,
      amount: sum(xs, (c) => c.spent),
      detail: `${xs.length} charge${xs.length === 1 ? '' : 's'}, for example ${top.join('; ')}.`,
      ask: `In my ${year} tax report, "${line}" has ${xs.length} charges totaling $${sum(xs, (c) => c.spent).toFixed(2)}, for example ${top.join('; ')}. Help me decide how these should be treated, ask me what you need to know, and propose any changes.`,
    })
  }
  if (settings.firearms_pct > 0) {
    const fx = items.filter((c) => c.line.startsWith('Firearms') && c.include && !c.duplicateOf)
    questions.push({
      title: `Range costs claimed at a ${Math.round(settings.firearms_pct * 100)}% business share`,
      amount: sum(fx, (c) => c.spent),
      detail: 'Research for the thrillers and the gun memoir; the rest is treated as personal enjoyment. Keep a note of which book each trip supported.',
      ask: `My ${year} tax report claims range costs at a ${Math.round(settings.firearms_pct * 100)}% business share. Is that still the right share, and what records should I keep?`,
    })
  }
  const dups = items.filter((c) => c.duplicateOf && c.section)
  if (dups.length) questions.push({ title: 'Quicken lines that repeat a card charge', amount: sum(dups, (c) => c.spent), detail: `${dups.length} lines are counted once, from the card statement.`, ask: `My ${year} tax report found ${dups.length} Quicken lines that repeat card charges. Show me a few and confirm they really are copies.` })
  const other = items.filter((c) => c.section === null && c.category === 'Other' && c.amount < 0)
  if (other.length) {
    questions.push({
      title: '"Other" category: not in this report',
      amount: sum(other, (c) => c.spent),
      detail: 'Includes card payments and transfers. Some charges may still be business, medical or charity.',
      ask: `In ${year}, what spending in my Other category looks like it could be a business, medical or charity expense? Leave out card payments and transfers, and propose changes for anything I confirm.`,
    })
  }
  if (!income.length) questions.push({ title: 'Business income', amount: null, detail: 'Add royalties and sales (for example from KDP reports).', ask: 'How should I record my business income for this tax report?' })

  const cov = new Map<string, { first: string; last: string }>()
  for (const t of rows) {
    const c = cov.get(t.account) ?? { first: t.date, last: t.date }
    if (t.date < c.first) c.first = t.date
    if (t.date > c.last) c.last = t.date
    cov.set(t.account, c)
  }

  return {
    year, items, business,
    businessSpent: sum(biz, (c) => c.spent),
    businessDeductible: r2(sum(biz, (c) => c.deductible) + mileageDeduction),
    trips, miles, mileageRate, mileageDeduction, income, incomeTotal,
    medical, medicalCounted: r2(medical.reduce((s, m) => s + m.counted, 0)),
    charity, itemized, questions,
    coverage: [...cov.entries()].map(([account, c]) => ({ account, ...c })).sort((a, b) => a.account.localeCompare(b.account)),
  }
}

export function mergeSettings(saved: Partial<TaxSettings> | null | undefined): TaxSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(saved ?? {}),
    mileage_rates: { ...DEFAULT_SETTINGS.mileage_rates, ...(saved?.mileage_rates ?? {}) },
    income: { ...DEFAULT_SETTINGS.income, ...(saved?.income ?? {}) },
    destinations: saved?.destinations?.length ? saved.destinations : DEFAULT_SETTINGS.destinations,
    rules: saved?.rules ?? [],
  }
}
