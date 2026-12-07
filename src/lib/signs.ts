// Makes sure money spent is negative and money received (payments to the
// card, refunds, rebates, deposits) is positive.
//
// Some sources write charges as positive numbers: Amex's spreadsheet download
// does, and the PDF reader sometimes copies a card statement's own convention.
// A file is flipped when most of its ordinary purchases came in as positive
// while its payments / refunds came in as negative (or there are none).

const MONEY_IN = /(payment|thank you|autopay|auto-pmt|rebate|cash reward|refund|credit|return|reversal|adjustment|deposit|payroll|interest paid)/i

export function isMoneyInDescription(description: string): boolean {
  return MONEY_IN.test(description)
}

export function fixSigns<T extends { description: string; amount: number }>(rows: T[]): { rows: T[]; flipped: boolean } {
  const purchases = rows.filter((r) => !isMoneyInDescription(r.description) && r.amount !== 0)
  const moneyIn = rows.filter((r) => isMoneyInDescription(r.description) && r.amount !== 0)
  if (purchases.length < 3) return { rows, flipped: false }

  const purchasesPositive = purchases.filter((r) => r.amount > 0).length / purchases.length
  const moneyInNegative = moneyIn.length === 0 ? 1 : moneyIn.filter((r) => r.amount < 0).length / moneyIn.length

  if (purchasesPositive >= 0.6 && moneyInNegative >= 0.5) {
    return { rows: rows.map((r) => ({ ...r, amount: -r.amount })), flipped: true }
  }
  return { rows, flipped: false }
}
