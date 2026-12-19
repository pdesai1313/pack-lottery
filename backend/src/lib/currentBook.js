// The book currently in each bin — derived, never stored.
//
// A bin (Pack row) is a physical slot; books rotate through it. The bin's own
// name stays as set up (its price/size follow the scanned book at commit, see
// lib/bookAware.js). Which book is in it right now is read from the bin's most
// recent COMMITTED barcode scan, so reopening, recommitting or deleting a
// shift can never leave it stale. Plan agreed with the user 2026-12-19.
//
//   latest scan = real book  → that game/book, "since" = first committed scan
//                              of that same book in this bin
//   latest scan = dummy      → empty since that scan; "was" = last real game
//   no scan since barcodes   → null (callers fall back to the bin's setup)
//
// Typed numbers have no barcode, so they never change the current book.

const { parseTicketBarcode, isDummy, bookKey } = require('./barcode')
const { registeredDummies } = require('./bookAware')

// Books rarely sit in a bin longer than this; keeps the scan query small.
const LOOKBACK_DAYS = 180

function lookbackDate() {
  const d = new Date(Date.now() - LOOKBACK_DAYS * 864e5)
  return d.toISOString().slice(0, 10)
}

async function currentBooks(db, packIds) {
  if (!packIds.length) return new Map()
  const registered = await registeredDummies(db)
  const scans = await db.packState.findMany({
    where: {
      packId: { in: packIds },
      rawBarcode: { not: null },
      shift: { status: 'CLOSED', date: { gte: lookbackDate() } },
    },
    select: { packId: true, rawBarcode: true, endTicket: true, shift: { select: { date: true, createdAt: true } } },
  })
  // Newest first per bin.
  scans.sort((a, b) => b.shift.date.localeCompare(a.shift.date) || (b.shift.createdAt - a.shift.createdAt))
  const byPack = new Map()
  for (const s of scans) {
    const bc = parseTicketBarcode(s.rawBarcode)
    if (!bc || bc.ticketNumber !== s.endTicket) continue
    if (!byPack.has(s.packId)) byPack.set(s.packId, [])
    byPack.get(s.packId).push({ bc, date: s.shift.date })
  }

  const out = new Map()
  for (const [packId, list] of byPack) {
    const latest = list[0]
    if (isDummy(latest.bc, registered)) {
      let since = latest.date
      for (const x of list) { if (!isDummy(x.bc, registered)) break; since = x.date }
      const was = list.find((x) => !isDummy(x.bc, registered))
      out.set(packId, { empty: true, since, lastScan: latest.date, wasGameNumber: was ? was.bc.gameNumber : null })
      continue
    }
    let since = latest.date
    for (const x of list) { if (bookKey(x.bc) !== bookKey(latest.bc)) break; since = x.date }
    out.set(packId, {
      empty: false,
      gameNumber: latest.bc.gameNumber,
      bookNumber: latest.bc.bookNumber,
      ticketPrice: latest.bc.ticketPrice,
      bookSize: latest.bc.bookSize,
      since,
      lastScan: latest.date,
    })
  }
  return out
}

// Game names from the stored catalog; up to `portalLimit` unknown games are
// looked up on the lottery portal (each at most once — lookupGame stores the
// answer). A portal outage just leaves those names null.
async function gameNames(db, numbers, { portalLimit = 10 } = {}) {
  const nums = [...new Set(numbers.filter(Boolean))]
  if (!nums.length) return {}
  const rows = await db.lotteryGame.findMany({ where: { gameNumber: { in: nums } }, select: { gameNumber: true, name: true } })
  const names = Object.fromEntries(rows.map((r) => [r.gameNumber, r.name]))
  const unknown = nums.filter((n) => !names[n]).slice(0, portalLimit)
  if (unknown.length) {
    const { lookupGame } = require('./games')
    for (const n of unknown) {
      try { names[n] = (await lookupGame(db, n)).name || null } catch { /* portal unavailable */ }
    }
  }
  return names
}

module.exports = { currentBooks, gameNames }
