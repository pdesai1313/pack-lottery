const { parseTicketBarcode } = require('../lib/barcode')
const { extractTicketNumber } = require('../lib/delta')

// The scan page used to cut the barcode down itself before sending it.
function oldFrontendExtract(raw) {
  const t = raw.trim()
  return t.length >= 13 ? t.substring(10, 13).replace(/^0+/, '') || '0' : t
}

describe('parseTicketBarcode', () => {
  test('reads game, book, ticket, price and size', () => {
    expect(parseTicketBarcode('52100773510991010080000000078')).toEqual({
      gameNumber: '521', bookNumber: '0077351', ticketNumber: 99, ticketPrice: 10, bookSize: 100,
    })
    expect(parseTicketBarcode('49001912790205005000000000073')).toMatchObject({ ticketNumber: 20, ticketPrice: 50, bookSize: 50 })
  })
  test('short or non-numeric input is not a barcode', () => {
    expect(parseTicketBarcode('99')).toBeNull()
    expect(parseTicketBarcode('SCAN-81')).toBeNull()
    expect(parseTicketBarcode('')).toBeNull()
  })
  test('13–17 digit barcodes still give game, book and ticket', () => {
    expect(parseTicketBarcode('5210077351099')).toEqual({ gameNumber: '521', bookNumber: '0077351', ticketNumber: 99, ticketPrice: null, bookSize: null })
  })
})

describe('sending the full barcode keeps shift math identical', () => {
  const samples = ['52100773510991010080000000078', '49001912790205005000000000073', '38501233910702010080000000072',
    '5210077351000', '  52100773510051010080000000078  ', '99', '149', '7']
  test.each(samples)('%s → same ticket number', (raw) => {
    const before = extractTicketNumber(oldFrontendExtract(raw)).ticketNumber
    const after = extractTicketNumber(raw).ticketNumber
    expect(after).toBe(before)
  })
  test('barcode is kept only when one was scanned', () => {
    expect(extractTicketNumber('52100773510991010080000000078').rawBarcode).toBe('52100773510991010080000000078')
    expect(extractTicketNumber('99').rawBarcode).toBeNull()
  })
})

describe('empty-bin dummies', () => {
  const { DUMMY_BARCODES, isDummy, bookKey } = require('../lib/barcode')
  test('four printable dummies end at each book size’s top ticket', () => {
    expect(DUMMY_BARCODES.map((d) => [parseTicketBarcode(d.code).ticketNumber, d.code.length])).toEqual([[49, 29], [99, 29], [149, 29], [199, 29]])
  })
  test('game 000 is always a dummy; real games only when registered', () => {
    const real = parseTicketBarcode('52100773510991010080000000078')
    expect(isDummy(parseTicketBarcode(DUMMY_BARCODES[1].code))).toBe(true)
    expect(isDummy(real)).toBe(false)
    expect(isDummy(real, ['5210077351'])).toBe(true)
    expect(bookKey(real)).toBe('5210077351')
  })
  test('a dummy gives the same ticket number to shift math as any barcode', () => {
    expect(extractTicketNumber(DUMMY_BARCODES[0].code).ticketNumber).toBe(49)
    expect(extractTicketNumber(DUMMY_BARCODES[3].code).ticketNumber).toBe(199)
  })
})
