const { syncDuplicateFlags } = require('../lib/bookAware')
const { computeDelta } = require('../lib/delta')

const raw = (game, book, ticket) => `${game}${String(book).padStart(7, '0')}${String(ticket).padStart(3, '0')}10100`
const DUP = 'WARNING_DUPLICATE_SCAN'

// In-memory stand-in for prisma.packState, enough for syncDuplicateFlags.
function fakeDb(rows) {
  const states = rows.map((r, i) => ({ id: i + 1, flags: '[]', ...r }))
  return {
    states,
    flagsOf: (id) => JSON.parse(states.find((s) => s.id === id).flags),
    packState: {
      findMany: async () => states.map((s) => ({ ...s })),
      update: async ({ where, data }) => Object.assign(states.find((s) => s.id === where.id), data),
    },
  }
}

describe('duplicate scan = same physical book in two bins', () => {
  test('two bins ending on the same ticket number are NOT duplicates', async () => {
    const db = fakeDb([{ rawBarcode: raw(519, 11, 15) }, { rawBarcode: raw(521, 40, 15) }])
    await syncDuplicateFlags(db, 1, [])
    expect(db.flagsOf(1)).toEqual([])
    expect(db.flagsOf(2)).toEqual([])
  })

  test('same game + book in two bins flags both, keeping other flags', async () => {
    const db = fakeDb([
      { rawBarcode: raw(519, 11, 15), flags: '["WARNING_NEW_BOOK"]' },
      { rawBarcode: raw(519, 11, 12) },
      { rawBarcode: raw(521, 40, 30) },
    ])
    await syncDuplicateFlags(db, 1, [])
    expect(db.flagsOf(1)).toEqual(['WARNING_NEW_BOOK', DUP])
    expect(db.flagsOf(2)).toEqual([DUP])
    expect(db.flagsOf(3)).toEqual([])
  })

  test('flag clears on both bins once one is rescanned', async () => {
    const db = fakeDb([{ rawBarcode: raw(519, 11, 15) }, { rawBarcode: raw(519, 11, 12) }])
    await syncDuplicateFlags(db, 1, [])
    db.states[1].rawBarcode = raw(530, 77, 12)
    await syncDuplicateFlags(db, 1, [])
    expect(db.flagsOf(1)).toEqual([])
    expect(db.flagsOf(2)).toEqual([])
  })

  test('stale number-based flags are cleared; typed entries never count', async () => {
    const db = fakeDb([{ rawBarcode: null, flags: `["${DUP}"]` }, { rawBarcode: null, flags: `["${DUP}"]` }])
    await syncDuplicateFlags(db, 1, [])
    expect(db.flagsOf(1)).toEqual([])
    expect(db.flagsOf(2)).toEqual([])
  })

  test('empty-bin dummy cards (game 000 or registered) are ignored', async () => {
    const db = fakeDb([
      { rawBarcode: raw('000', 2, 99) }, { rawBarcode: raw('000', 2, 99) },
      { rawBarcode: raw(777, 5, 0) }, { rawBarcode: raw(777, 5, 0) },
    ])
    await syncDuplicateFlags(db, 1, ['7770000005'])
    expect(db.states.every((s) => s.flags === '[]')).toBe(true)
  })

  test('computeDelta itself no longer sets the duplicate flag', () => {
    const r = computeDelta({ rawInput: '15', startTicket: 20, packSize: 30, ticketValue: 10, toleranceTickets: 2 })
    expect(r.flags).not.toContain(DUP)
  })
})
