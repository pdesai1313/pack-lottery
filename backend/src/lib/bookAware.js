// Book-aware units: what sold in a bin when the BOOK in it changed.
//
// Shift math normally uses the bin's setup (price × book size). That is right
// while the same book sits in the bin, but wrong the moment a book of another
// size or price replaces it — e.g. PACK-068 on 2026-12-11: a 200-ticket bin
// held empty-bin dummy D (ticket 199), then a 150-ticket book (top 149) went
// in, and 199 → 149 was committed as 50 phantom sales ($100).
//
// Every scanned barcode carries the book's own price and size (verified 23/23
// against the lottery portal). So when the scanned book differs from the
// bin's previous scanned book, units come from the books themselves:
//
//   previous → current     units                         amount
//   same book              (null: today's math, unchanged)
//   dummy → dummy          (null: today's math, unchanged)
//   real  → dummy          old book sold out: start + 1   × old book price
//   dummy → real           new book only: top − end       × new book price
//   real  → other real     (start + 1) + (top − end)      each part at its book's price
//
// "top" = the new book's size − 1 (tickets count down). Anything unknown —
// no barcode, no previous barcode, a short barcode, a negative result —
// returns null and the caller keeps today's math. Rules agreed 2026-12-12;
// a replay over all 2,184 committed bin-shifts since 2026-11-28 differs from
// what was committed only on PACK-068 2026-12-11.

const { parseTicketBarcode, isDummy, bookKey } = require('./barcode')

const r2 = (n) => Math.round(n * 100) / 100

async function registeredDummies(db) {
  const row = await db.appSettings.findUnique({ where: { id: 1 }, select: { dummyBooks: true } })
  try { return JSON.parse(row?.dummyBooks || '[]').map((d) => d.key).filter(Boolean) } catch { return [] }
}

// The barcode of the bin's most recent scan BEFORE `shift` (by date, then
// creation order — the same ordering the commit chain uses) whose end ticket
// equals `start`. Returns null when that scan was typed, its barcode doesn't
// match its own end ticket, or there is no such scan.
async function previousBarcode(db, { packId, shift, start }) {
  if (start == null) return null
  const row = await db.packState.findFirst({
    where: {
      packId,
      endTicket: start,
      shiftId: { not: shift.id },
      shift: { OR: [{ date: { lt: shift.date } }, { date: shift.date, createdAt: { lt: shift.createdAt } }] },
    },
    orderBy: [{ shift: { date: 'desc' } }, { shift: { createdAt: 'desc' } }],
    select: { rawBarcode: true },
  })
  const bc = parseTicketBarcode(row?.rawBarcode)
  return bc && bc.ticketNumber === start ? bc : null
}

// Pure rule. Returns { units, amount, price, newBook } or null (= today's math).
function bookUnits({ start, end, prev, cur, binPrice, registered = [] }) {
  if (start == null || end == null || !prev || !cur || cur.ticketNumber !== end) return null
  const prevDummy = isDummy(prev, registered)
  const curDummy = isDummy(cur, registered)
  if (bookKey(prev) === bookKey(cur)) return null
  if (prevDummy && curDummy) return null

  const priceOf = (b) => (b.ticketPrice != null && b.ticketPrice > 0 ? b.ticketPrice : null)

  if (curDummy) {
    // The old book sold out (start … 0); the dummy itself sells nothing.
    const price = priceOf(prev) ?? binPrice
    const units = start + 1
    return { units, amount: r2(units * price), price, newBook: false }
  }

  if (cur.bookSize == null || priceOf(cur) == null) return null
  const newUnits = cur.bookSize - 1 - end
  if (newUnits < 0) return null
  const price = priceOf(cur)

  if (prevDummy) return { units: newUnits, amount: r2(newUnits * price), price, newBook: true }

  const oldPrice = priceOf(prev) ?? binPrice
  return {
    units: start + 1 + newUnits,
    amount: r2((start + 1) * oldPrice + newUnits * price),
    price,
    newBook: true,
  }
}

// Lock the labels of a bin's committed sales to the bin's CURRENT price, size
// and name before the bin is changed, so Reports never shift unless a shift
// is recommitted. Only fills sales that aren't locked yet.
async function freezePackSales(db, pack) {
  return db.packSale.updateMany({
    where: { packId: pack.id, ticketValue: null },
    data: { ticketValue: pack.ticketValue, packSize: pack.packSize, gameName: pack.gameName },
  })
}


// One bin's committed slice — the commit route's per-bin calculation,
// exported so prisma/replay_commit_math.js can replay history through the
// exact same code.
//
// Chain-derive units from the previous shift's committed endTicket so each
// shift's PackSale is a per-shift SLICE (never cumulative). Reports sums
// PackSale amounts naively across same-day shifts, so a cumulative row would
// double-count earlier shifts on the day.
//
// Guard: if the operator didn't actually scan this pack this shift
// (ps.endTicket is null, or exactly equals ps.startTicket), record 0 units.
// This blocks the "small glitch" where the wraparound branch invented a full
// book of ghost sales for untouched packs when ps.startTicket drifted.
async function commitLine(db, { shift, ps, registered }) {
  const { getEffectiveStartTicket } = require('./delta')
  const effectiveStart = await getEffectiveStartTicket(db, shift.id, ps.packId)
  const correctStart = effectiveStart ?? ps.startTicket ?? 0

  let correctUnits = 0
  let correctAmount = 0
  let book = null
  let prev = null
  const cur = parseTicketBarcode(ps.rawBarcode)
  const scannedBook = cur && cur.ticketNumber === ps.endTicket ? cur : null
  const operatorScanned = ps.endTicket != null && ps.endTicket !== ps.startTicket
  if (operatorScanned && effectiveStart != null) {
    // A book change since the slice's start is counted from the books' own
    // size and price. Otherwise: today's math.
    prev = scannedBook ? await previousBarcode(db, { packId: ps.packId, shift, start: effectiveStart }) : null
    book = scannedBook ? bookUnits({
      start: effectiveStart,
      end: ps.endTicket,
      prev,
      cur: scannedBook,
      binPrice: ps.pack.ticketValue,
      registered,
    }) : null
    const rawUnits = book ? book.units : ps.endTicket > effectiveStart
      ? effectiveStart + ps.pack.packSize - ps.endTicket
      : effectiveStart - ps.endTicket
    if (rawUnits >= 0) {
      correctUnits = rawUnits
      correctAmount = book ? book.amount : parseFloat((rawUnits * ps.pack.ticketValue).toFixed(2))
    } else {
      correctUnits = ps.computedUnits ?? 0
      correctAmount = ps.computedAmount ?? 0
    }
  } else if (operatorScanned) {
    correctUnits = ps.computedUnits ?? 0
    correctAmount = ps.computedAmount ?? 0
  }
  const gameNumber = await soldGameNumber(db, { shift, ps, scannedBook, prev, registered })
  return { effectiveStart, correctStart, correctUnits, correctAmount, book, scannedBook, gameNumber }
}

// Which game a committed slice sold, for its locked label (agreed 2026-12-19:
// Reports show real game names for sales committed from then on).
//   scanned real book          → that book's game (a book change counts under the new game)
//   scanned dummy after a book → the book that sold out
//   typed number / no scan     → the last real book scanned in this bin before this shift
// Null when the bin has never been scanned with a barcode.
async function soldGameNumber(db, { shift, ps, scannedBook, prev, registered }) {
  if (scannedBook && !isDummy(scannedBook, registered)) return scannedBook.gameNumber
  if (prev && !isDummy(prev, registered)) return prev.gameNumber
  const recent = await db.packState.findMany({
    where: {
      packId: ps.packId,
      rawBarcode: { not: null },
      shiftId: { not: shift.id },
      shift: { OR: [{ date: { lt: shift.date } }, { date: shift.date, createdAt: { lt: shift.createdAt } }] },
    },
    orderBy: [{ shift: { date: 'desc' } }, { shift: { createdAt: 'desc' } }],
    take: 10,
    select: { rawBarcode: true },
  })
  for (const r of recent) {
    const bc = parseTicketBarcode(r.rawBarcode)
    if (bc && !isDummy(bc, registered)) return bc.gameNumber
  }
  return null
}

// Duplicate scan = the same physical book (game + book number from the
// barcode) scanned into more than one bin of a shift. Both bins are flagged,
// and the flag clears as soon as either is rescanned. Typed numbers and
// empty-bin dummy cards never count. Two bins merely ending on the same
// ticket number is normal and is not a duplicate.
async function syncDuplicateFlags(db, shiftId, registered) {
  const states = await db.packState.findMany({
    where: { shiftId },
    select: { id: true, rawBarcode: true, flags: true },
  })
  const keyFor = (s) => {
    const bc = parseTicketBarcode(s.rawBarcode)
    return bc && !isDummy(bc, registered) ? bookKey(bc) : null
  }
  const counts = {}
  for (const s of states) { const k = keyFor(s); if (k) counts[k] = (counts[k] || 0) + 1 }
  for (const s of states) {
    const k = keyFor(s)
    const want = !!k && counts[k] > 1
    const flags = JSON.parse(s.flags || '[]')
    const has = flags.includes('WARNING_DUPLICATE_SCAN')
    if (want === has) continue
    const next = want ? [...flags, 'WARNING_DUPLICATE_SCAN'] : flags.filter((f) => f !== 'WARNING_DUPLICATE_SCAN')
    await db.packState.update({ where: { id: s.id }, data: { flags: JSON.stringify(next) } })
  }
}

module.exports = { bookUnits, previousBarcode, registeredDummies, freezePackSales, commitLine, soldGameNumber, syncDuplicateFlags }
