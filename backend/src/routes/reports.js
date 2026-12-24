const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requirePermission } = require('../middleware/auth')
const { gameNames } = require('../lib/currentBook')
const { parseTicketBarcode, isDummy, bookKey } = require('../lib/barcode')
const { lookupGame } = require('../lib/games')
const { settlementsFor, keyOf } = require('../lib/settlements')
const { checkActivations, storeToday, GRACE_DAYS } = require('../lib/portalInventory')

const router = express.Router()
const prisma = new PrismaClient()

/**
 * Convert accumulated machine readings (onlineSale, onlineCash, instantCash)
 * into per-shift deltas for multi-shift days.
 * Shifts must be sorted date ASC, createdAt ASC.
 */
/**
 * Convert accumulated machine/register readings into per-shift deltas
 * for multi-shift days. All five reconciliation fields are entered as
 * day-running totals, so each shift's effective value = raw - previous.
 * Shifts must be sorted date ASC, createdAt ASC.
 */
function applyDayDeltas(shifts) {
  const prev = {}
  return shifts.map((s) => {
    const p = prev[s.date] || {
      onlineSale: null, onlineCash: null, instantCash: null,
      atm: null, actualCashOnHand: null,
    }

    const delta = (raw, prevVal) => {
      if (raw == null) return null
      if (prevVal == null) return raw
      return raw - prevVal
    }

    const effOnlineSale       = delta(s.onlineSale,       p.onlineSale)
    const effOnlineCash       = delta(s.onlineCash,       p.onlineCash)
    const effInstantCash      = delta(s.instantCash,      p.instantCash)
    const effAtm              = delta(s.atm,              p.atm)
    const effActualCashOnHand = delta(s.actualCashOnHand, p.actualCashOnHand)

    prev[s.date] = {
      onlineSale:       s.onlineSale       != null ? s.onlineSale       : p.onlineSale,
      onlineCash:       s.onlineCash       != null ? s.onlineCash       : p.onlineCash,
      instantCash:      s.instantCash      != null ? s.instantCash      : p.instantCash,
      atm:              s.atm              != null ? s.atm              : p.atm,
      actualCashOnHand: s.actualCashOnHand != null ? s.actualCashOnHand : p.actualCashOnHand,
    }

    return {
      ...s,
      onlineSale:       effOnlineSale,
      onlineCash:       effOnlineCash,
      instantCash:      effInstantCash,
      atm:              effAtm,
      actualCashOnHand: effActualCashOnHand,
    }
  })
}

router.get('/', verifyAccessToken, requirePermission('reports.sales', 'reports.activated'), async (req, res) => {
  const schema = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  const result = schema.safeParse(req.query)
  if (!result.success) return res.status(400).json({ error: 'from and to query params required (YYYY-MM-DD)' })

  const { from, to } = result.data

  const shifts = applyDayDeltas(await prisma.shift.findMany({
    where: { date: { gte: from, lte: to }, status: 'CLOSED' },
    include: {
      packSales: { include: { pack: true } },
      bookSales: { include: { pack: true } },
    },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  }))

  // Outstanding sold books are per-shift instant sales (a whole book sold over
  // the counter). Fold them in alongside PackSale so every total below —
  // summary, by day, by shift, by game — includes them the same way.
  for (const s of shifts) {
    s.instantLines = [
      // Locked labels win; sales committed before 2026-12-12 fall back to the bin.
      ...s.packSales.map((sale) => ({ amount: sale.amount, units: sale.unitsSold, gameNumber: sale.gameNumber, pack: {
        ...sale.pack,
        gameName: sale.gameName ?? sale.pack.gameName,
        ticketValue: sale.ticketValue ?? sale.pack.ticketValue,
      } })),
      // Game-number entries have no bin: group them by their own name and price.
      ...s.bookSales.map((b) => ({ amount: b.amount, units: b.packSize, gameNumber: b.gameNumber || null, pack: b.pack || { gameName: b.gameName || `Game ${b.gameNumber}`, ticketValue: b.ticketValue } })),
    ]
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  let instantSale = 0, totalUnits = 0
  let onlineSale = 0, atm = 0, onlineCash = 0, instantCash = 0, actualCOH = 0
  let reconCount = 0

  for (const s of shifts) {
    for (const line of s.instantLines) {
      instantSale += line.amount
      totalUnits  += line.units
    }
    if (s.onlineSale != null)       { onlineSale  += s.onlineSale;       reconCount++ }
    if (s.atm != null)               atm          += s.atm
    if (s.onlineCash != null)        onlineCash   += s.onlineCash
    if (s.instantCash != null)       instantCash  += s.instantCash
    if (s.actualCashOnHand != null)  actualCOH    += s.actualCashOnHand
  }

  const totalSale    = parseFloat((onlineSale + instantSale).toFixed(2))
  const totalCash    = parseFloat((onlineCash + instantCash).toFixed(2))
  const expectedCOH  = parseFloat((totalSale - atm - totalCash).toFixed(2))
  const overallTotal = reconCount > 0 ? parseFloat((actualCOH - expectedCOH).toFixed(2)) : null

  // ── By day ────────────────────────────────────────────────────────────────
  const dayMap = {}
  for (const s of shifts) {
    if (!dayMap[s.date]) dayMap[s.date] = {
      date: s.date, shifts: [],
      instantSale: 0, units: 0,
      onlineSale: 0, atm: 0, onlineCash: 0, instantCash: 0, actualCOH: null, hasRecon: false,
    }
    const d = dayMap[s.date]
    const shiftInstant = s.instantLines.reduce((sum, line) => sum + line.amount, 0)
    const shiftUnits   = s.instantLines.reduce((sum, line) => sum + line.units, 0)
    const shiftOnline   = s.onlineSale     ?? null
    const shiftAtm      = s.atm            ?? null
    const shiftOCash    = s.onlineCash     ?? null
    const shiftICash    = s.instantCash    ?? null
    const shiftTCash    = shiftOCash != null || shiftICash != null
      ? parseFloat(((shiftOCash || 0) + (shiftICash || 0)).toFixed(2)) : null
    const shiftTS       = parseFloat((shiftInstant + (shiftOnline || 0)).toFixed(2))
    const shiftExpCOH   = shiftOnline != null
      ? parseFloat((shiftTS - (shiftAtm || 0) - (shiftTCash || 0)).toFixed(2)) : null
    const shiftActCOH   = s.actualCashOnHand != null ? parseFloat(s.actualCashOnHand.toFixed(2)) : null
    d.shifts.push({
      id: s.id,
      shiftTag: s.shiftTag,
      units: shiftUnits,
      instantSale: parseFloat(shiftInstant.toFixed(2)),
      onlineSale: shiftOnline != null ? parseFloat(shiftOnline.toFixed(2)) : null,
      totalSale: shiftTS,
      atm: shiftAtm != null ? parseFloat(shiftAtm.toFixed(2)) : null,
      onlineCash: shiftOCash != null ? parseFloat(shiftOCash.toFixed(2)) : null,
      instantCash: shiftICash != null ? parseFloat(shiftICash.toFixed(2)) : null,
      totalCash: shiftTCash,
      expectedCOH: shiftExpCOH,
      actualCOH: shiftActCOH,
      overallTotal: shiftActCOH != null && shiftExpCOH != null
        ? parseFloat((shiftActCOH - shiftExpCOH).toFixed(2)) : null,
    })
    d.instantSale += shiftInstant
    d.units       += shiftUnits
    if (s.onlineSale != null)      { d.onlineSale  += s.onlineSale;      d.hasRecon = true }
    if (s.atm != null)               d.atm         += s.atm
    if (s.onlineCash != null)        d.onlineCash  += s.onlineCash
    if (s.instantCash != null)       d.instantCash += s.instantCash
    if (s.actualCashOnHand != null)  d.actualCOH    = (d.actualCOH || 0) + s.actualCashOnHand
  }

  const byDay = Object.values(dayMap).map((d) => {
    const ts   = parseFloat((d.onlineSale + d.instantSale).toFixed(2))
    const tc   = parseFloat((d.onlineCash + d.instantCash).toFixed(2))
    const exp  = parseFloat((ts - d.atm - tc).toFixed(2))
    const overall = d.hasRecon && d.actualCOH != null ? parseFloat((d.actualCOH - exp).toFixed(2)) : null
    return {
      date: d.date,
      shifts: d.shifts,
      units: d.units,
      instantSale: parseFloat(d.instantSale.toFixed(2)),
      onlineSale: parseFloat(d.onlineSale.toFixed(2)),
      totalSale: ts,
      atm: parseFloat(d.atm.toFixed(2)),
      onlineCash: parseFloat(d.onlineCash.toFixed(2)),
      instantCash: parseFloat(d.instantCash.toFixed(2)),
      totalCash: tc,
      expectedCOH: exp,
      actualCOH: d.actualCOH != null ? parseFloat(d.actualCOH.toFixed(2)) : null,
      overallTotal: overall,
    }
  })

  // ── Activated books ───────────────────────────────────────────────────────
  // A real (non-dummy) book is recorded as activated in a committed shift when
  // its end ticket was scanned from a barcode — typed numbers never count —
  // and either:
  //   • the ticket number jumped up (tickets count down, so up = new book), or
  //   • the scanned book differs from the last book scanned in that bin, which
  //     catches a real book replacing an empty-bin dummy without any jump.
  // Dummy scans (game 000 or registered in Settings) are never activations.
  // Read-only: shift math is untouched. Rules agreed 2026-11-28/29.
  const activations = []
  if (shifts.length) {
    const settingsRow = await prisma.appSettings.findUnique({ where: { id: 1 }, select: { dummyBooks: true } })
    let registered = []
    try { registered = JSON.parse(settingsRow?.dummyBooks || '[]').map((d) => d.key) } catch { registered = [] }

    // Every committed barcode scan up to the period end, oldest first, so each
    // scan can be compared with the bin's previous one (which may predate the
    // period). Barcodes are only stored from 2026-11-28, so this stays small.
    const scans = await prisma.packState.findMany({
      where: { rawBarcode: { not: null }, shift: { status: 'CLOSED', date: { lte: to } } },
      select: { shiftId: true, packId: true, rawBarcode: true, shift: { select: { date: true, createdAt: true } } },
    })
    scans.sort((a, b) => a.shift.date.localeCompare(b.shift.date) || (a.shift.createdAt - b.shift.createdAt))
    const prevScan = new Map()   // "shiftId:packId" → previous barcode in that bin
    const lastInBin = new Map()
    const scanAt = new Map()
    for (const sc of scans) {
      const k = `${sc.shiftId}:${sc.packId}`
      prevScan.set(k, lastInBin.get(sc.packId) || null)
      lastInBin.set(sc.packId, sc.rawBarcode)
      scanAt.set(k, sc.rawBarcode)
    }

    for (const s of shifts) {
      for (const sale of s.packSales) {
        const k = `${s.id}:${sale.packId}`
        const bc = parseTicketBarcode(scanAt.get(k))
        if (!bc || bc.ticketNumber !== sale.endTicket) continue  // not scanned, or scan ≠ what was committed
        if (isDummy(bc, registered)) continue
        const prev = parseTicketBarcode(prevScan.get(k))
        const jumped = sale.endTicket > sale.startTicket
        const bookChanged = !!prev && bookKey(prev) !== bookKey(bc)
        if (!jumped && !bookChanged) continue
        const binPrice = sale.ticketValue ?? sale.pack.ticketValue
        const binSize = sale.packSize ?? sale.pack.packSize
        const price = bc.ticketPrice ?? binPrice
        const size = bc.bookSize ?? binSize
        activations.push({
          date: s.date,
          shiftId: s.id,
          shiftTag: s.shiftTag,
          bin: sale.pack.packId,
          binLabel: sale.gameName ?? sale.pack.gameName,
          gameNumber: bc.gameNumber,
          bookNumber: bc.bookNumber,
          ticketPrice: price,
          bookSize: size,
          bookValue: parseFloat((price * size).toFixed(2)),
          binPrice,
          binSize,
          replacedDummy: !!prev && isDummy(prev, registered),
          // null = barcode too short to tell
          matchesBin: bc.ticketPrice == null || bc.bookSize == null ? null
            : bc.ticketPrice === binPrice && bc.bookSize === binSize,
        })
      }
    }

    // Whole books sold over the counter (Outstanding Sold Book) were activated
    // at the terminal too, just never put in a bin — list them as "Sold whole".
    for (const s of shifts) {
      for (const b of s.bookSales) {
        activations.push({
          date: s.date,
          shiftId: s.id,
          shiftTag: s.shiftTag,
          bin: b.pack ? b.pack.packId : null,
          binLabel: b.pack ? b.pack.gameName : null,
          gameNumber: b.gameNumber,
          gameName: b.gameName,
          bookNumber: b.bookNumber,
          ticketPrice: b.ticketValue,
          bookSize: b.packSize,
          bookValue: b.amount,
          soldWhole: true,
          replacedDummy: false,
          matchesBin: null,
        })
      }
    }

    // Game names: stored catalog first; ask the portal (once, then stored) for
    // the few it doesn't know yet. A portal outage just leaves the name blank.
    const nums = [...new Set(activations.map((a) => a.gameNumber).filter(Boolean))]
    if (nums.length) {
      const known = Object.fromEntries((await prisma.lotteryGame.findMany({ where: { gameNumber: { in: nums } } })).map((g) => [g.gameNumber, g]))
      for (const n of nums.filter((n) => !known[n]?.name).slice(0, 15)) {
        try { known[n] = await lookupGame(prisma, n) } catch { /* portal unavailable */ }
      }
      for (const a of activations) if (a.gameNumber && !a.gameName) a.gameName = known[a.gameNumber]?.name || null
    }

    // Settlement status (fetched weekly from the portal, stored once settled).
    const settled = await settlementsFor(prisma, activations)
    for (const a of activations) a.settlement = a.gameNumber && a.bookNumber ? settled[keyOf(a.gameNumber, a.bookNumber)] || null : null

    activations.sort((a, b) => (b.date.localeCompare(a.date)) || (b.shiftId - a.shiftId) || String(a.bin || '~').localeCompare(String(b.bin || '~')))
  }

  // Portal activation check (stored portal inventory; see lib/portalInventory).
  // Never blocks the report: any failure just leaves the check out.
  let portal = null
  try {
    const last = await prisma.portalPack.aggregate({ _max: { lastSeenAt: true } })
    if (last._max.lastSeenAt) {
      const games = [...new Set(activations.map((a) => a.gameNumber).filter(Boolean))]
      const portalPacks = await prisma.portalPack.findMany({
        where: { OR: [{ gameNumber: { in: games } }, { activatedDate: { gte: from, lte: to } }] },
      })
      const keys = activations.filter((a) => a.gameNumber && a.bookNumber)
      const settledKeys = new Set(Object.keys(await settlementsFor(prisma, keys)))
      const { portalOnly } = checkActivations({ activations, portalPacks, settledKeys, range: { from, to }, today: storeToday() })
      portal = { lastSyncAt: last._max.lastSeenAt, graceDays: GRACE_DAYS, portalOnly }
    }
  } catch (e) {
    console.error('portal activation check failed:', e.message)
    for (const a of activations) delete a.portal
  }

  // ── By game ───────────────────────────────────────────────────────────────
  // Sales committed from 2026-12-19 carry the game actually sold and show its
  // real name; earlier sales keep their locked bin label (e.g. "$10 Pack").
  const gameNumbersSeen = [...new Set(shifts.flatMap((s) => s.instantLines.map((l) => l.gameNumber)).filter(Boolean))]
  const realNames = await gameNames(prisma, gameNumbersSeen, { portalLimit: 10 })
  const gameMap = {}
  for (const s of shifts) {
    for (const line of s.instantLines) {
      // Keyed by game (or label) AND price so the page can group rows under
      // their price tier; the same name at two prices stays two rows.
      const price = line.pack.ticketValue
      const key  = line.gameNumber ? `g:${line.gameNumber}|${price}` : `${line.pack.gameName || 'Other'}|${price}`
      if (!gameMap[key]) {
        gameMap[key] = line.gameNumber
          ? { gameName: realNames[line.gameNumber] || `Game ${line.gameNumber}`, gameNumber: line.gameNumber, ticketValue: price, units: 0, amount: 0 }
          : { gameName: line.pack.gameName || 'Other', gameNumber: null, ticketValue: price, units: 0, amount: 0 }
      }
      gameMap[key].units  += line.units
      gameMap[key].amount += line.amount
    }
  }
  const byGame = Object.values(gameMap)
    .map((g) => ({ ...g, amount: parseFloat(g.amount.toFixed(2)) }))
    .sort((a, b) => b.amount - a.amount)

  res.json({
    from, to,
    summary: {
      instantSale: parseFloat(instantSale.toFixed(2)),
      totalUnits,
      onlineSale: parseFloat(onlineSale.toFixed(2)),
      totalSale,
      atm: parseFloat(atm.toFixed(2)),
      onlineCash: parseFloat(onlineCash.toFixed(2)),
      instantCash: parseFloat(instantCash.toFixed(2)),
      totalCash,
      expectedCOH,
      actualCOH: reconCount > 0 ? parseFloat(actualCOH.toFixed(2)) : null,
      overallTotal,
      shiftsCount: shifts.length,
    },
    byDay,
    byGame,
    activations,
    portal,
  })
})

module.exports = router
module.exports.applyDayDeltas = applyDayDeltas
