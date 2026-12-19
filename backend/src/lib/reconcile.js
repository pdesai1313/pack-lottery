// The one place a shift's cash reconciliation is calculated. The scan page's
// Reconciliation panel and the Shifts list both show these values as-is.
//
//   Total Sale   = Online Sale + Instant Sale
//   Total Cash   = Online Cash + Instant Cash
//   Expected COH = Total Sale − Total Cash
//   Short/Over   = Actual COH − Expected COH   (null until Actual COH is entered)
//
// Values are used as entered on the shift. Instant Sale = scanned pack
// amounts + outstanding sold books.

const cents = (n) => Math.round(n * 100) / 100

function shiftReconciliation(shift, instantSale) {
  const n = (v) => (v == null ? 0 : v)
  const totalSale = cents(n(shift.onlineSale) + instantSale)
  const totalCash = cents(n(shift.onlineCash) + n(shift.instantCash))
  const expectedCOH = cents(totalSale - totalCash)
  const overShort = shift.actualCashOnHand == null ? null : cents(shift.actualCashOnHand - expectedCOH)
  const status = overShort == null ? null : overShort === 0 ? 'BALANCED' : overShort > 0 ? 'OVER' : 'SHORT'
  return { instantSale: cents(instantSale), totalSale, totalCash, expectedCOH, overShort, status }
}

module.exports = { shiftReconciliation }
