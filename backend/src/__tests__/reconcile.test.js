const { shiftReconciliation } = require('../lib/reconcile')

describe('shiftReconciliation', () => {
  test('pending until Actual COH is entered', () => {
    const r = shiftReconciliation({ onlineSale: 50, onlineCash: 10, instantCash: 20, actualCashOnHand: null }, 170)
    expect(r).toEqual({ instantSale: 170, totalSale: 220, totalCash: 30, expectedCOH: 190, overShort: null, status: null })
  })
  test('short, over, balanced', () => {
    const base = { onlineSale: 50, onlineCash: 10, instantCash: 20 }
    expect(shiftReconciliation({ ...base, actualCashOnHand: 167 }, 170)).toMatchObject({ overShort: -23, status: 'SHORT' })
    expect(shiftReconciliation({ ...base, actualCashOnHand: 190.5 }, 170)).toMatchObject({ overShort: 0.5, status: 'OVER' })
    expect(shiftReconciliation({ ...base, actualCashOnHand: 190 }, 170)).toMatchObject({ overShort: 0, status: 'BALANCED' })
  })
  test('blank fields count as 0; float noise rounds to cents', () => {
    expect(shiftReconciliation({ actualCashOnHand: 0.3 }, 0.1 + 0.2)).toMatchObject({ overShort: 0, status: 'BALANCED' })
  })
})
