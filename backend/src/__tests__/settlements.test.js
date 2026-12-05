const { fetchSettledPacks } = require('../lib/lottery')

const row = (i) => ({ settleDate: '2026-11-28', gameNumber: 500 + (i % 7), gameName: `GAME ${i}   `, packNumber: 1000 + i, pricePoint: 10, packValue: 1000, commission: 50, reason: '85% cashed Gleps' })
const session = { cookie: 'CSRF-Token=abc; jwt=x', locationId: '401387' }

function mockPortal(total, { shortBy = 0 } = {}) {
  const seen = []
  global.fetch = async (url, opts) => {
    const q = new URL(url).searchParams
    seen.push({ page: +q.get('page'), size: +q.get('pageSize'), key: opts.headers['GEM-OBJECT-KEY'], loc: q.get('locationId'), week: q.get('weekEndDate') })
    const page = +q.get('page'), size = +q.get('pageSize')
    const available = total - shortBy
    const rows = Array.from({ length: Math.max(0, Math.min(size, available - page * size)) }, (_, i) => row(page * size + i))
    return new Response(JSON.stringify({ httpResponse: { httpStatusCode: 200 }, count: total, rows }), { status: 200 })
  }
  return seen
}

describe('fetchSettledPacks', () => {
  afterEach(() => { delete global.fetch })

  test('walks every page until all books are collected', async () => {
    const seen = mockPortal(63)
    const books = await fetchSettledPacks(session, '2026-11-28')
    expect(books).toHaveLength(63)
    expect(new Set(books.map((b) => b.gameNumber + b.packNumber)).size).toBe(63)
    expect(seen.map((s) => s.page)).toEqual([0, 1])
    expect(seen.every((s) => s.size === 50 && s.key === 'instant.settledPacks' && s.loc === '401387' && s.week === '2026-11-28')).toBe(true)
  })

  test('normalises numbers to the barcode layout and trims names', async () => {
    mockPortal(1)
    const [b] = await fetchSettledPacks(session, '2026-11-28')
    expect(b).toEqual({ gameNumber: '500', packNumber: '0001000', settleDate: '2026-11-28', gameName: 'GAME 0', pricePoint: 10, packValue: 1000, commission: 50, reason: '85% cashed Gleps' })
  })

  test('an empty week is fine', async () => {
    mockPortal(0)
    expect(await fetchSettledPacks(session, '2026-11-28')).toEqual([])
  })

  test('refuses a partial week rather than silently dropping books', async () => {
    mockPortal(63, { shortBy: 5 })
    await expect(fetchSettledPacks(session, '2026-11-28')).rejects.toThrow(/reported 63 books but only 58/)
  })
})
