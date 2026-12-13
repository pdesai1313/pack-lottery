const { bookUnits } = require('../lib/bookAware')
const { parseTicketBarcode } = require('../lib/barcode')

// Build a 29-digit barcode: game, book, ticket, price, size.
const bc = (game, book, ticket, price, size) => parseTicketBarcode(
  `${game}${String(book).padStart(7, '0')}${String(ticket).padStart(3, '0')}${String(price).padStart(2, '0')}${String(size).padStart(3, '0')}00000000000`,
)
const dummyD = (t = 199) => bc('000', 4, t, 0, 200)
const dummyB = (t = 99) => bc('000', 2, t, 0, 100)

describe('bookUnits — the examples agreed with the user', () => {
  test('A. same book → null (today’s math: start − end)', () => {
    expect(bookUnits({ start: 45, end: 40, prev: bc(519, 11, 45, 10, 100), cur: bc(519, 11, 40, 10, 100), binPrice: 10 })).toBeNull()
  })

  test('B. new book, same size & price → identical to today’s wrap math', () => {
    const r = bookUnits({ start: 3, end: 95, prev: bc(519, 11, 3, 10, 100), cur: bc(519, 12, 95, 10, 100), binPrice: 10 })
    expect(r).toEqual({ units: 8, amount: 80, price: 10, newBook: true })
    expect(r.units).toBe(3 + 100 - 95) // today's formula
  })

  test('C. PACK-068: dummy D (199) then a 150-ticket book at 149 → 0, not 50', () => {
    expect(bookUnits({ start: 199, end: 149, prev: dummyD(), cur: bc(566, 12639, 149, 2, 150), binPrice: 2 }))
      .toEqual({ units: 0, amount: 0, price: 2, newBook: true })
  })

  test('C. the mid-day step: real book at 2 → dummy D → old book sold out = 3', () => {
    expect(bookUnits({ start: 2, end: 199, prev: bc(538, 12470, 2, 2, 200), cur: dummyD(), binPrice: 2 }))
      .toEqual({ units: 3, amount: 6, price: 2, newBook: false })
  })

  test('D. new book at a different price: 3 × $10 + 9 × $5 = $75 (today: error)', () => {
    expect(bookUnits({ start: 2, end: 140, prev: bc(519, 11, 2, 10, 100), cur: bc(520, 77, 140, 5, 150), binPrice: 10 }))
      .toEqual({ units: 12, amount: 75, price: 5, newBook: true })
  })

  test('E. morning book change; full-day whole-day view and afternoon slice add up', () => {
    const oldBook = bc(519, 11, 1, 10, 100)
    const newAt97 = bc(519, 12, 97, 10, 100)
    const newAt90 = bc(519, 12, 90, 10, 100)
    const morning = bookUnits({ start: 1, end: 97, prev: oldBook, cur: newAt97, binPrice: 10 })
    const wholeDay = bookUnits({ start: 1, end: 90, prev: oldBook, cur: newAt90, binPrice: 10 })
    const afternoon = bookUnits({ start: 97, end: 90, prev: newAt97, cur: newAt90, binPrice: 10 }) // same book
    expect(morning.units).toBe(4)
    expect(wholeDay.units).toBe(11)
    expect(afternoon).toBeNull() // today's math: 97 − 90 = 7
    expect(morning.units + (97 - 90)).toBe(wholeDay.units)
  })

  test('F. typed number (no barcode) → null', () => {
    expect(bookUnits({ start: 3, end: 95, prev: bc(519, 11, 3, 10, 100), cur: null, binPrice: 10 })).toBeNull()
  })
})

describe('bookUnits — edge cases fall back to today’s math', () => {
  test('no previous barcode → null', () => {
    expect(bookUnits({ start: 3, end: 95, prev: null, cur: bc(519, 12, 95, 10, 100), binPrice: 10 })).toBeNull()
  })
  test('dummy → dummy → null', () => {
    expect(bookUnits({ start: 99, end: 99, prev: dummyB(), cur: dummyB(), binPrice: 10 })).toBeNull()
  })
  test('barcode ticket ≠ committed end → null', () => {
    expect(bookUnits({ start: 3, end: 94, prev: bc(519, 11, 3, 10, 100), cur: bc(519, 12, 95, 10, 100), binPrice: 10 })).toBeNull()
  })
  test('short barcode without price/size → null', () => {
    expect(bookUnits({ start: 3, end: 95, prev: bc(519, 11, 3, 10, 100), cur: parseTicketBarcode('5190000012095'), binPrice: 10 })).toBeNull()
  })
  test('end above the new book’s top (impossible) → null', () => {
    expect(bookUnits({ start: 199, end: 160, prev: dummyD(), cur: bc(566, 1, 160, 2, 150), binPrice: 2 })).toBeNull()
  })
  test('registered dummy (real-game card) is treated as a dummy', () => {
    const card = bc(480, 92294, 99, 5, 150)
    expect(bookUnits({ start: 99, end: 95, prev: card, cur: bc(570, 3, 95, 10, 100), binPrice: 10, registered: ['4800092294'] }))
      .toEqual({ units: 4, amount: 40, price: 10, newBook: true })
  })
  test('real → dummy with a short previous barcode uses the bin price', () => {
    expect(bookUnits({ start: 4, end: 99, prev: parseTicketBarcode('5190000011004'), cur: dummyB(), binPrice: 10 }))
      .toEqual({ units: 5, amount: 50, price: 10, newBook: false })
  })
})
