const { checkActivations, mergePortalRow } = require('../lib/portalInventory')

const now = new Date('2026-12-24T12:00:00Z')
const pp = (gameNumber, packNumber, status, statusDate, prev) =>
  mergePortalRow(prev, { gameNumber, packNumber, gameName: 'G', status, statusDate }, now)
const act = (date, gameNumber, bookNumber, extra = {}) => ({ date, gameNumber, bookNumber, ...extra })
const run = (activations, portalPacks, settled = [], today = '2026-12-24', range = { from: '2026-12-01', to: '2026-12-24' }) =>
  checkActivations({ activations, portalPacks, settledKeys: new Set(settled), range, today })

describe('mergePortalRow', () => {
  it('records the activation day while ACTIVATED and keeps it after invoicing', () => {
    const a = pp('541', '0050182', 'ACTIVATED', '2026-12-22')
    expect(a).toMatchObject({ activated: true, activatedDate: '2026-12-22' })
    const b = pp('541', '0050182', 'INVOICED', '2026-12-30', a)
    expect(b).toMatchObject({ activated: true, activatedDate: '2026-12-22', status: 'INVOICED', statusDate: '2026-12-30' })
  })
  it('first seen invoiced counts as activated with an unknown day', () => {
    expect(pp('541', '1', 'INVOICED', '2026-12-10')).toMatchObject({ activated: true, activatedDate: null })
  })
  it('delivered but not activated is not activated', () => {
    expect(pp('541', '1', 'ISSUED-NOTACTIVE', '2026-12-10')).toMatchObject({ activated: false, activatedDate: null })
  })
})

describe('checkActivations', () => {
  it('confirms on game + book even when the dates differ', () => {
    const a = act('2026-12-12', '553', '0093842')
    run([a], [pp('553', '0093842', 'ACTIVATED', '2026-12-11')])
    expect(a.portal).toMatchObject({ state: 'confirmed', portalDate: '2026-12-11', daysOff: -1 })
  })
  it('confirms invoiced and settled books', () => {
    const inv = act('2026-12-02', '458', '0167873')
    const settled = act('2026-12-01', '521', '0185751')
    run([inv, settled], [pp('458', '0167873', 'INVOICED', '2026-12-22')], ['5210185751'])
    expect(inv.portal.state).toBe('confirmed')
    expect(settled.portal).toMatchObject({ state: 'confirmed', settled: true })
  })
  it('waits during the grace period, then flags', () => {
    const fresh = act('2026-12-23', '509', '0056214')
    const old = act('2026-12-18', '509', '0056215')
    run([fresh, old], [])
    expect(fresh.portal.state).toBe('waiting')
    expect(old.portal.state).toBe('missing')
  })
  it('flags a book the portal lists as not activated', () => {
    const a = act('2026-12-15', '540', '0022988')
    run([a], [pp('540', '0022988', 'ISSUED-NOTACTIVE', '2026-12-10')])
    expect(a.portal).toMatchObject({ state: 'not_activated', status: 'ISSUED-NOTACTIVE' })
  })
  it('matches a whole-book sale without a book number by game and nearby day', () => {
    const scanned = act('2026-12-22', '541', '0050183')
    const whole = act('2026-12-22', '541', null, { soldWhole: true })
    const { portalOnly } = run([scanned, whole], [
      pp('541', '0050183', 'ACTIVATED', '2026-12-22'),
      pp('541', '0050182', 'ACTIVATED', '2026-12-21'),
      pp('541', '0050100', 'ACTIVATED', '2026-12-01'),
    ])
    expect(whole.portal).toMatchObject({ state: 'likely', bookNumber: '0050182', daysOff: -1 })
    expect(portalOnly.map((p) => p.bookNumber)).toEqual(['0050100'])
  })
  it('cannot check a sale without a game number', () => {
    const a = act('2026-11-28', null, null, { soldWhole: true })
    run([a], [])
    expect(a.portal.state).toBe('unknown')
  })
  it('lists portal activations we never detected, inside the period and after tracking began', () => {
    const { portalOnly } = run([], [
      pp('410', '0000001', 'ACTIVATED', '2026-12-20'),
      pp('410', '0000002', 'ACTIVATED', '2026-11-20'),     // before tracking
      pp('410', '0000003', 'INVOICED', '2026-12-20'),      // activation day unknown
      pp('410', '0000004', 'ISSUED-NOTACTIVE', '2026-12-20'),
    ], [], '2026-12-24', { from: '2026-11-01', to: '2026-12-24' })
    expect(portalOnly.map((p) => p.bookNumber)).toEqual(['0000001'])
  })
})
