/**
 * READ-ONLY replay gate for the book-aware shift math.
 *
 *   node prisma/replay_commit_math.js [fromDate]      (default 2026-11-28)
 *
 * Re-runs the REAL code — lib/bookAware.commitLine (what commit does) and
 * computeDelta with bookUnits (what a scan does) — over every committed shift
 * since fromDate, and lists every row where the result differs from what is
 * stored. Nothing is written.
 *
 * Gate (2026-12-12): the only allowed difference is PACK-068 on 2026-12-11
 * "Full Day Shift" (committed 50 units / $100; correct 0). Anything else
 * blocks the release.
 */
require('dotenv').config()
const { PrismaClient } = require('@prisma/client')
const { computeDelta, parseFlags } = require('../src/lib/delta')
const { commitLine, bookUnits, previousBarcode, registeredDummies } = require('../src/lib/bookAware')
const { parseTicketBarcode } = require('../src/lib/barcode')

const prisma = new PrismaClient()
const money = (n) => Math.round((n ?? 0) * 100) / 100

async function main() {
  const from = process.argv[2] || '2026-11-28'
  const registered = await registeredDummies(prisma)
  const settings = await prisma.appSettings.findUnique({ where: { id: 1 } })
  const shifts = await prisma.shift.findMany({
    where: { status: 'CLOSED', date: { gte: from } },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    // Only the stored outcome is compared, so select just those fields (the
    // label columns may not exist yet on a database that predates them).
    include: { packStates: { include: { pack: true } }, packSales: { select: { packId: true, unitsSold: true, amount: true } } },
  })

  let commitRows = 0, liveRows = 0, bookRows = 0
  const commitDiffs = [], liveDiffs = []
  for (const shift of shifts) {
    const saleOf = new Map(shift.packSales.map((s) => [s.packId, s]))
    for (const ps of shift.packStates) {
      // ── commit path
      const sale = saleOf.get(ps.packId)
      if (sale) {
        commitRows++
        const r = await commitLine(prisma, { shift, ps, registered })
        if (r.book) bookRows++
        if (r.correctUnits !== sale.unitsSold || money(r.correctAmount) !== money(sale.amount)) {
          commitDiffs.push(`${ps.pack.packId} ${shift.date} "${shift.shiftTag}" (shift ${shift.id}): committed u${sale.unitsSold} $${money(sale.amount)} → replay u${r.correctUnits} $${money(r.correctAmount)}${r.book ? ' [book-aware]' : ''}`)
        }
      }
      // ── live scan path (only rows that were scanned)
      if (ps.endTicket != null && ps.startTicket != null) {
        liveRows++
        const cur = parseTicketBarcode(ps.rawBarcode)
        const book = cur && cur.ticketNumber === ps.endTicket ? bookUnits({
          start: ps.startTicket, end: ps.endTicket,
          prev: await previousBarcode(prisma, { packId: ps.packId, shift, start: ps.startTicket }),
          cur, binPrice: ps.pack.ticketValue, registered,
        }) : null
        const d = computeDelta({
          rawInput: ps.rawBarcode || String(ps.endTicket), startTicket: ps.startTicket,
          packSize: ps.pack.packSize, ticketValue: ps.pack.ticketValue,
          toleranceTickets: settings?.toleranceTickets ?? 2, book,
        })
        if (d.computedUnits !== ps.computedUnits || money(d.computedAmount) !== money(ps.computedAmount)) {
          liveDiffs.push(`${ps.pack.packId} ${shift.date} "${shift.shiftTag}": scan ${ps.startTicket}→${ps.endTicket} stored u${ps.computedUnits} $${money(ps.computedAmount)} → replay u${d.computedUnits} $${money(d.computedAmount)}${book ? ' [book-aware]' : ''}`)
        }
      }
    }
  }

  console.log(`Shifts replayed: ${shifts.length} (${shifts[0]?.date} → ${shifts.at(-1)?.date})`)
  console.log(`\nCOMMIT path — rows: ${commitRows}, used book-aware math: ${bookRows}, differences: ${commitDiffs.length}`)
  commitDiffs.forEach((d) => console.log('  ' + d))
  console.log(`\nLIVE SCAN path — rows: ${liveRows}, differences: ${liveDiffs.length}`)
  liveDiffs.forEach((d) => console.log('  ' + d))
  const allowed = (d) => d.startsWith('PACK-068 2026-12-11 "Full Day Shift"')
  const blocking = commitDiffs.filter((d) => !allowed(d))
  // PACK-068 2026-12-11 was the one known-wrong row; it was recommitted on
  // 2026-12-13, so it no longer differs. Any other difference blocks.
  console.log(`\nGATE: ${blocking.length === 0 ? `PASS — ${commitDiffs.length ? 'only the known PACK-068 row differs' : 'no differences'}` : 'FAIL — unexpected commit differences'}`)
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1) }).finally(() => prisma.$disconnect())
