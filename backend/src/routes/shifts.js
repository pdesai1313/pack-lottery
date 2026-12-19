const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { stringify } = require('csv-stringify/sync')
const { verifyAccessToken, requireRole, requirePermission } = require('../middleware/auth')
const { computeDelta, resolveStartTicket, getEffectiveStartTicket, parseFlags, serializeFlags, isErrorFlag, FLAGS } = require('../lib/delta')
const { audit } = require('../lib/audit')
const { shiftReconciliation } = require('../lib/reconcile')
const { lookupGame, rememberManual, normaliseGameNumber, isDummy, parseTicketBarcode } = require('../lib/games')
const { settlementsFor, keyOf } = require('../lib/settlements')
const { bookUnits, previousBarcode, registeredDummies, freezePackSales, commitLine, syncDuplicateFlags } = require('../lib/bookAware')
const { currentBooks, gameNames } = require('../lib/currentBook')

const router = express.Router()
const prisma = new PrismaClient()

// ── Helpers ──────────────────────────────────────────────────────────────────

function formatShift(shift) {
  return {
    ...shift,
    packStates: shift.packStates?.map((ps) => ({
      ...ps,
      flags: parseFlags(ps.flags),
    })),
    packSales: shift.packSales?.map((ps) => ({
      ...ps,
      flags: parseFlags(ps.flags),
    })),
  }
}

async function getSettings() {
  return prisma.appSettings.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, toleranceTickets: 2 },
  })
}

// ── List shifts ───────────────────────────────────────────────────────────────

// Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD limits the list to that date range;
// open shifts are always included so in-progress work never drops off.
const isoDay = /^\d{4}-\d{2}-\d{2}$/
router.get('/', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const { from, to } = req.query
  if ((from && !isoDay.test(from)) || (to && !isoDay.test(to))) return res.status(400).json({ error: 'from/to must be YYYY-MM-DD' })
  const where = from || to
    ? { OR: [{ date: { ...(from && { gte: from }), ...(to && { lte: to }) } }, { status: 'OPEN' }] }
    : {}
  const shifts = await prisma.shift.findMany({
    where,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    include: {
      createdBy: { select: { name: true } },
      _count: { select: { packStates: true } },
      packSales:  { select: { amount: true, unitsSold: true } },
      packStates: { select: { computedAmount: true, computedUnits: true } },
      bookSales:  { select: { amount: true } },
    },
  })
  // A later shift's cash and scans cover the whole day so far, so its
  // short/over is a running day figure. Flag shifts that aren't the first of
  // their day (same date-then-creation order as Reports and the commit chain).
  const firstOfDay = {}
  const dates = [...new Set(shifts.map((s) => s.date))]
  for (const d of await prisma.shift.findMany({
    where: { date: { in: dates } },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, date: true },
  })) if (!(d.date in firstOfDay)) firstOfDay[d.date] = d.id

  res.json(shifts.map((s) => {
    const { packSales, packStates, bookSales, ...rest } = s
    const bookAmount = bookSales.reduce((sum, b) => sum + b.amount, 0)
    const totalAmount = bookAmount + (s.status === 'CLOSED'
      ? packSales.reduce((sum, ps) => sum + (ps.amount || 0), 0)
      : packStates.reduce((sum, ps) => sum + (ps.computedAmount || 0), 0))
    const totalUnits = s.status === 'CLOSED'
      ? packSales.reduce((sum, ps) => sum + (ps.unitsSold || 0), 0)
      : packStates.reduce((sum, ps) => sum + (ps.computedUnits || 0), 0)
    // Same figure the shift's scan page shows (lib/reconcile.js).
    const scanned = packStates.reduce((sum, ps) => sum + (ps.computedAmount || 0), 0)
    const { overShort, status: overShortStatus } = shiftReconciliation(s, scanned + bookAmount)
    return { ...rest, totalAmount, totalUnits, overShort, overShortStatus, dayRunning: firstOfDay[s.date] !== s.id }
  }))
})

// Every shift, without totals — for pickers and checks that need full history
// (start-ticket source, reopen warnings). Cheap: no pack rows are read.
router.get('/index', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  res.json(await prisma.shift.findMany({
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, date: true, shiftTag: true, status: true, createdAt: true },
  }))
})

// ── Create shift ──────────────────────────────────────────────────────────────

router.post('/', verifyAccessToken, requirePermission('shift.create'), async (req, res) => {
  const schema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    shiftName: z.string().min(1).max(100),
    startSource: z.enum(['previous_day', 'today_last', 'manual']).default('previous_day'),
    manualShiftId: z.number().int().optional().nullable(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const { date, shiftName } = result.data
  let { startSource, manualShiftId } = result.data
  // The New Shift form always names the shift to start from. If none is given,
  // use the latest committed shift (newest date, then newest that day).
  if (startSource === 'manual' && !manualShiftId) {
    const latest = await prisma.shift.findFirst({ where: { status: 'CLOSED' }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], select: { id: true } })
    if (latest) manualShiftId = latest.id
    else startSource = 'previous_day'
  }
  if (startSource === 'manual') {
    const src = await prisma.shift.findUnique({ where: { id: manualShiftId }, select: { status: true } })
    if (!src || src.status !== 'CLOSED') return res.status(400).json({ error: 'Start tickets must come from a committed shift' })
  }

  const packs = await prisma.pack.findMany({ where: { active: true }, orderBy: { packId: 'asc' } })

  const shift = await prisma.$transaction(async (tx) => {
    const created = await tx.shift.create({
      data: { date, shiftTag: shiftName, isAuthoritative: true, status: 'OPEN', createdById: req.user.id },
    })

    for (const pack of packs) {
      const startTicket = await resolveStartTicket({
        startSource,
        manualShiftId: manualShiftId ?? null,
        packId: pack.id,
        packSize: pack.packSize,
        date,
        prisma: tx,
      })
      await tx.packState.create({
        data: { packId: pack.id, shiftId: created.id, startTicket: startTicket ?? null },
      })
    }

    return tx.shift.findUnique({
      where: { id: created.id },
      include: { packStates: { include: { pack: true } } },
    })
  })

  await audit(prisma, req.user.id, 'CREATE', 'SHIFT', shift.id, `Created shift ${shift.date} — ${shift.shiftTag}`)
  res.status(201).json(formatShift(shift))
})

// ── Get shift packstates (auto-syncs new active packs for OPEN shifts) ────────

router.get('/:id/packstates', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const id = parseInt(req.params.id, 10)

  const fetchShift = () => prisma.shift.findUnique({
    where: { id },
    include: {
      packStates: { include: { pack: { include: { scannerState: true } } }, orderBy: { pack: { packId: 'asc' } } },
      bookSales: { include: { pack: true }, orderBy: { createdAt: 'asc' } },
      createdBy: { select: { name: true, email: true } },
    },
  })

  let shift = await fetchShift()
  if (!shift) return res.status(404).json({ error: 'Shift not found' })

  if (shift.status === 'OPEN') {
    const existingPackIds = new Set(shift.packStates.map((ps) => ps.packId))
    const allActive = await prisma.pack.findMany({ where: { active: true }, orderBy: { packId: 'asc' } })
    const missing = allActive.filter((p) => !existingPackIds.has(p.id))

    if (missing.length > 0) {
      for (const pack of missing) {
        const startTicket = await resolveStartTicket({
          startSource: 'previous_day',
          manualShiftId: null,
          packId: pack.id,
          packSize: pack.packSize,
          date: shift.date,
          prisma,
        })
        await prisma.packState.create({
          data: { packId: pack.id, shiftId: shift.id, startTicket: startTicket ?? null },
        })
      }
      shift = await fetchShift()
    }
  }

  // Settlement status of the book scanned in each bin (stored once fetched).
  const out = formatShift(shift)
  const scanned = out.packStates.map((ps) => parseTicketBarcode(ps.rawBarcode))
  const settled = await settlementsFor(prisma, scanned.filter(Boolean))
  out.packStates = out.packStates.map((ps, i) => ({
    ...ps,
    settlement: scanned[i] ? settled[keyOf(scanned[i].gameNumber, scanned[i].bookNumber)] || null : null,
  }))
  // Which book each row is on: this shift's own scan if it has one, else the
  // bin's current book from its last committed scan (lib/currentBook.js).
  const current = await currentBooks(prisma, out.packStates.map((ps) => ps.packId))
  const names = await gameNames(prisma, [
    ...scanned.filter((b) => b && b.gameNumber !== '000').map((b) => b.gameNumber),
    ...[...current.values()].map((c) => c.gameNumber || c.wasGameNumber),
  ], { portalLimit: 5 })
  out.packStates = out.packStates.map((ps, i) => {
    const own = scanned[i] && scanned[i].ticketNumber === ps.endTicket && scanned[i].gameNumber !== '000' ? scanned[i] : null
    const cb = current.get(ps.packId) || null
    const book = own
      ? { gameNumber: own.gameNumber, bookNumber: own.bookNumber, source: 'scan' }
      : cb && !cb.empty ? { gameNumber: cb.gameNumber, bookNumber: cb.bookNumber, since: cb.since, source: 'last' }
      : cb ? { empty: true, since: cb.since, wasGameNumber: cb.wasGameNumber, source: 'last' } : null
    if (book?.gameNumber) book.name = names[book.gameNumber] || null
    if (book?.wasGameNumber) book.wasName = names[book.wasGameNumber] || null
    return { ...ps, book }
  })
  const instantSale = shift.packStates.reduce((sum, ps) => sum + (ps.computedAmount || 0), 0)
    + shift.bookSales.reduce((sum, b) => sum + b.amount, 0)
  out.reconciliation = shiftReconciliation(shift, instantSale)
  res.json(out)
})

// ── Scan endpoint ─────────────────────────────────────────────────────────────

router.post('/:id/packs/:packId/scan', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const packId = parseInt(req.params.packId, 10)

  const schema = z.object({ scannedTicket: z.string().min(1) })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const [shift, pack, packState, settings] = await Promise.all([
    prisma.shift.findUnique({ where: { id: shiftId } }),
    prisma.pack.findUnique({ where: { id: packId } }),
    prisma.packState.findUnique({ where: { packId_shiftId: { packId, shiftId } } }),
    getSettings(),
  ])

  if (!shift) return res.status(404).json({ error: 'Shift not found' })
  if (shift.status === 'CLOSED') return res.status(409).json({ error: 'Shift is already closed' })
  if (!pack) return res.status(404).json({ error: 'Pack not found' })
  if (!packState) return res.status(404).json({ error: 'PackState not found' })

  // If the scanned book differs from the bin's previous one, count from the
  // books themselves (lib/bookAware.js); otherwise today's math is unchanged.
  const registered = await registeredDummies(prisma)
  const cur = parseTicketBarcode(result.data.scannedTicket)
  const book = cur ? bookUnits({
    start: packState.startTicket,
    end: cur.ticketNumber,
    prev: await previousBarcode(prisma, { packId, shift, start: packState.startTicket }),
    cur,
    binPrice: pack.ticketValue,
    registered,
  }) : null

  const { endTicket, computedUnits, computedAmount, flags, rawBarcode } = computeDelta({
    rawInput: result.data.scannedTicket,
    startTicket: packState.startTicket,
    packSize: pack.packSize,
    ticketValue: pack.ticketValue,
    toleranceTickets: settings.toleranceTickets,
    book,
  })

  await prisma.packState.update({
    where: { id: packState.id },
    data: { endTicket, computedUnits, computedAmount, flags: serializeFlags(flags), rawBarcode },
  })
  await syncDuplicateFlags(prisma, shiftId, registered)

  const updated = await prisma.packState.findUnique({ where: { id: packState.id } })
  res.json({ packState: { ...updated, flags: parseFlags(updated.flags) } })
})

// ── Set start ticket manually ─────────────────────────────────────────────────

router.put('/:id/packs/:packId/start', verifyAccessToken, requireRole('ADMIN'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const packId = parseInt(req.params.packId, 10)

  const schema = z.object({ startTicket: z.number().int().min(0) })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const [pack, packState, settings, shift] = await Promise.all([
    prisma.pack.findUnique({ where: { id: packId } }),
    prisma.packState.findUnique({ where: { packId_shiftId: { packId, shiftId } } }),
    getSettings(),
    prisma.shift.findUnique({ where: { id: shiftId } }),
  ])
  if (!packState) return res.status(404).json({ error: 'PackState not found' })
  // Start tickets can only change while a shift is open — a committed shift
  // must be reopened first, so Reports only change through a recommit.
  if (shift?.status === 'CLOSED') return res.status(409).json({ error: 'This shift is committed — reopen it before changing a start ticket' })

  let updateData = { startTicket: result.data.startTicket }

  if (packState.endTicket != null) {
    const cur = parseTicketBarcode(packState.rawBarcode)
    const book = cur && cur.ticketNumber === packState.endTicket ? bookUnits({
      start: result.data.startTicket,
      end: packState.endTicket,
      prev: await previousBarcode(prisma, { packId, shift, start: result.data.startTicket }),
      cur,
      binPrice: pack.ticketValue,
      registered: await registeredDummies(prisma),
    }) : null
    const { computedUnits, computedAmount, flags } = computeDelta({
      rawInput: String(packState.endTicket),
      startTicket: result.data.startTicket,
      packSize: pack.packSize,
      ticketValue: pack.ticketValue,
      toleranceTickets: settings.toleranceTickets,
      book,
    })
    updateData = { ...updateData, computedUnits, computedAmount, flags: serializeFlags(flags) }
  }

  await prisma.packState.update({ where: { id: packState.id }, data: updateData })
  if (updateData.flags) await syncDuplicateFlags(prisma, shiftId, await registeredDummies(prisma))
  const updated = await prisma.packState.findUnique({ where: { id: packState.id } })
  if (packState.startTicket !== updated.startTicket) {
    await audit(prisma, req.user.id, 'UPDATE', 'SHIFT', shiftId,
      `Start ticket ${pack.packId}: ${packState.startTicket ?? '—'} → ${updated.startTicket} on shift ${shift.date} — ${shift.shiftTag}`)
  }
  res.json({ ...updated, flags: parseFlags(updated.flags) })
})

// ── Rename ────────────────────────────────────────────────────────────────────
// The name is only a label (ordering uses date + creation time), so it can be
// changed while the shift is open. Committed shifts keep their name so Reports
// stay stable — reopen first to rename.

router.put('/:id/name', verifyAccessToken, requirePermission('shift.create'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const result = z.object({ shiftName: z.string().trim().min(1, 'Name is required').max(100) }).safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })

  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })
  if (shift.status === 'CLOSED') return res.status(409).json({ error: 'This shift is committed — reopen it before renaming' })

  const name = result.data.shiftName
  if (name === shift.shiftTag) return res.json({ id: shift.id, shiftTag: shift.shiftTag })
  const updated = await prisma.shift.update({ where: { id: shiftId }, data: { shiftTag: name } })
  await audit(prisma, req.user.id, 'UPDATE', 'SHIFT', shiftId, `Renamed shift ${shift.date}: ${shift.shiftTag} → ${name}`)
  res.json({ id: updated.id, shiftTag: updated.shiftTag })
})

// ── Reconciliation (draft save) ───────────────────────────────────────────────

router.put('/:id/reconciliation', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)

  const schema = z.object({
    onlineSale:       z.number().nullable().optional(),
    onlineCash:       z.number().nullable().optional(),
    instantCash:      z.number().nullable().optional(),
    actualCashOnHand: z.number().nullable().optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })

  const updated = await prisma.shift.update({
    where: { id: shiftId },
    data: result.data,
  })
  await audit(prisma, req.user.id, 'UPDATE', 'SHIFT', shiftId, `Updated reconciliation for shift ${shift.date} — ${shift.shiftTag}`)
  res.json(updated)
})

// ── Outstanding sold books ────────────────────────────────────────────────────
// A whole book sold over the counter. Amount = book size × ticket price, added
// to the shift's Instant Sale. Does not touch the slot's scan or ticket chain.

// Recorded by game number — typed, or read from a scanned ticket of the book
// (which also gives the book number). Price and book size come from the
// barcode, the game catalog, or — for a never-seen game — the clerk, once.
router.post('/:id/book-sales', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const result = z.object({
    barcode: z.string().trim().regex(/^\d{13,}$/).optional(),
    gameNumber: z.string().trim().regex(/^\d{1,3}$/).optional(),
    ticketPrice: z.number().positive().max(100).optional(),
    bookSize: z.number().int().positive().max(1000).optional(),
  }).refine((b) => b.barcode || b.gameNumber, { message: 'Scan a ticket or enter a game number' }).safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })
  if (shift.status === 'CLOSED') return res.status(409).json({ error: 'Shift is already closed' })

  const body = result.data
  const bc = body.barcode ? parseTicketBarcode(body.barcode) : null
  if (bc && isDummy(bc)) return res.status(400).json({ error: 'That is an empty-bin card, not a real book' })
  const gameNumber = bc ? bc.gameNumber : normaliseGameNumber(body.gameNumber)
  if (gameNumber === '000') return res.status(400).json({ error: 'Game 000 is the empty-bin card, not a real game' })

  const game = await lookupGame(prisma, gameNumber)
  const ticketPrice = bc?.ticketPrice || game.ticketPrice || body.ticketPrice
  const bookSize = bc?.bookSize || game.bookSize || body.bookSize
  if (!ticketPrice || !bookSize) {
    return res.status(422).json({ error: `Game ${gameNumber} is new to the app — enter its ticket price and tickets per book`, needsDetails: true, gameNumber })
  }
  if (!game.ticketPrice || !game.bookSize) await rememberManual(prisma, gameNumber, ticketPrice, bookSize)

  const amount = parseFloat((bookSize * ticketPrice).toFixed(2))
  const sale = await prisma.shiftBookSale.create({
    data: { shiftId, gameNumber, gameName: game.name, bookNumber: bc?.bookNumber ?? null, packSize: bookSize, ticketValue: ticketPrice, amount },
    include: { pack: true },
  })
  await audit(prisma, req.user.id, 'CREATE', 'SHIFT', shiftId,
    `Outstanding sold book game ${gameNumber}${game.name ? ` (${game.name})` : ''}${bc ? ` book ${bc.bookNumber}` : ''} $${amount.toFixed(2)} on shift ${shift.date} — ${shift.shiftTag}`)
  res.status(201).json(sale)
})

router.delete('/:id/book-sales/:saleId', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const saleId = parseInt(req.params.saleId, 10)

  const sale = await prisma.shiftBookSale.findUnique({ where: { id: saleId }, include: { shift: true, pack: true } })
  if (!sale || sale.shiftId !== shiftId) return res.status(404).json({ error: 'Book sale not found' })
  if (sale.shift.status === 'CLOSED') return res.status(409).json({ error: 'Shift is already closed' })

  await prisma.shiftBookSale.delete({ where: { id: saleId } })
  await audit(prisma, req.user.id, 'DELETE', 'SHIFT', shiftId,
    `Removed outstanding sold book ${sale.pack ? sale.pack.packId : `game ${sale.gameNumber}`} $${sale.amount.toFixed(2)} from shift ${sale.shift.date} — ${sale.shift.shiftTag}`)
  res.json({ status: 'ok' })
})

// ── Exceptions list ───────────────────────────────────────────────────────────

router.get('/:id/exceptions', verifyAccessToken, requirePermission('shift.commit'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const packStates = await prisma.packState.findMany({
    where: { shiftId },
    include: { pack: true },
  })
  const exceptions = packStates
    .map((ps) => ({ ...ps, flags: parseFlags(ps.flags) }))
    .filter((ps) => ps.flags.length > 0)
  res.json(exceptions)
})

// ── Commit shift ──────────────────────────────────────────────────────────────

router.post('/:id/commit', verifyAccessToken, requirePermission('shift.commit'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)

  const commitSchema = z.object({
    packCommits: z.array(z.object({
      packStateId: z.number().int(),
      overrideReason: z.string().optional().nullable(),
    })),
  })
  const result = commitSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  // Clear any duplicate-scan flags left from the old ticket-number rule
  // before they're copied into history. Warning only — never blocks a commit.
  const pre = await prisma.shift.findUnique({ where: { id: shiftId }, select: { status: true } })
  if (pre?.status === 'OPEN') await syncDuplicateFlags(prisma, shiftId, await registeredDummies(prisma))

  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    include: { packStates: { include: { pack: true } } },
  })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })
  if (shift.status === 'CLOSED') return res.status(409).json({ error: 'Shift already committed' })

  const overrideMap = {}
  for (const c of result.data.packCommits) overrideMap[c.packStateId] = c.overrideReason || null

  for (const ps of shift.packStates) {
    const flags = parseFlags(ps.flags)
    const hasErrors = flags.some(isErrorFlag)
    const override = overrideMap[ps.id]
    if (hasErrors && !override) {
      return res.status(422).json({
        error: `Pack ${ps.pack.packId} has unresolved error flags: ${flags.filter(isErrorFlag).join(', ')}. Provide overrideReason.`,
      })
    }
  }

  const registered = await registeredDummies(prisma)
  const binChanges = []

  const committed = await prisma.$transaction(async (tx) => {
    const sales = []
    for (const ps of shift.packStates) {
      const override = overrideMap[ps.id] || null
      const flags = parseFlags(ps.flags)

      // Units, amount and labels for this bin's slice — shared with the
      // replay check (prisma/replay_commit_math.js) so both run the same code.
      const { effectiveStart, correctStart, correctUnits, correctAmount, book, scannedBook, gameNumber } =
        await commitLine(tx, { shift, ps, registered })

      if (
        effectiveStart != null &&
        ps.startTicket != null &&
        ps.startTicket !== effectiveStart &&
        !flags.includes(FLAGS.WARNING_CHAIN_DRIFT)
      ) {
        flags.push(FLAGS.WARNING_CHAIN_DRIFT)
      }

      const saleData = {
        packId: ps.packId,
        shiftId,
        startTicket: correctStart,
        endTicket:   ps.endTicket ?? correctStart,
        unitsSold:   correctUnits,
        amount:      correctAmount,
        flags: serializeFlags(flags),
        overrideReason: override,
        // Labels locked at commit so Reports never shift unless recommitted.
        ticketValue: book ? book.price : ps.pack.ticketValue,
        packSize: book && scannedBook && !isDummy(scannedBook, registered) ? scannedBook.bookSize : ps.pack.packSize,
        gameName: ps.pack.gameName,
        gameNumber,
      }
      const sale = await tx.packSale.upsert({
        where: { packId_shiftId: { packId: ps.packId, shiftId } },
        update: { ...saleData, committedAt: new Date() },
        create: saleData,
      })
      sales.push(sale)

      await tx.packState.update({
        where: { id: ps.id },
        data: { status: 'CLOSED', overrideReason: override },
      })

      if (ps.endTicket != null) {
        await tx.scannerState.upsert({
          where: { packId: ps.packId },
          update: { lastCommittedTicket: ps.endTicket, lastCommittedAt: new Date() },
          create: { packId: ps.packId, lastCommittedTicket: ps.endTicket, lastCommittedAt: new Date() },
        })
      }

      // The bin now holds the scanned book: adopt its price and size so later
      // scans and typed entries use them. Past sales' labels are locked first.
      if (
        scannedBook && !isDummy(scannedBook, registered) &&
        scannedBook.ticketPrice > 0 && scannedBook.bookSize > 0 &&
        (scannedBook.ticketPrice !== ps.pack.ticketValue || scannedBook.bookSize !== ps.pack.packSize)
      ) {
        await freezePackSales(tx, ps.pack)
        await tx.pack.update({ where: { id: ps.packId }, data: { ticketValue: scannedBook.ticketPrice, packSize: scannedBook.bookSize } })
        binChanges.push({
          id: ps.packId,
          text: `${ps.pack.packId} now holds game ${scannedBook.gameNumber} · $${scannedBook.ticketPrice} × ${scannedBook.bookSize} (was $${ps.pack.ticketValue} × ${ps.pack.packSize}) — from shift ${shift.date} ${shift.shiftTag}`,
        })
      }
    }

    await tx.shift.update({ where: { id: shiftId }, data: { status: 'CLOSED' } })
    return sales
  }, { timeout: 60000 })

  const bookTotal = (await prisma.shiftBookSale.aggregate({ where: { shiftId }, _sum: { amount: true } }))._sum.amount || 0
  const totalAmount = committed.reduce((sum, s) => sum + s.amount, 0) + bookTotal
  await audit(prisma, req.user.id, 'COMMIT', 'SHIFT', shiftId, `Committed shift ${shift.date} — ${shift.shiftTag} (${committed.length} packs, $${totalAmount.toFixed(2)})`)
  for (const c of binChanges) await audit(prisma, req.user.id, 'UPDATE', 'PACK', c.id, c.text)
  res.json({ status: 'ok', committedAt: new Date().toISOString(), salesCount: committed.length })
})

// ── CSV export ────────────────────────────────────────────────────────────────

router.get('/:id/export', verifyAccessToken, requirePermission('shifts'), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)
  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })

  const sales = await prisma.packSale.findMany({
    where: { shiftId },
    include: { pack: true },
    orderBy: { pack: { packId: 'asc' } },
  })

  const rows = sales.map((s) => ({
    date: shift.date,
    shift_tag: shift.shiftTag,
    pack_id: s.pack.packId,
    game_name: s.gameName ?? s.pack.gameName ?? '',
    scanner_number: s.pack.scannerNumber,
    start_ticket: s.startTicket,
    end_ticket: s.endTicket,
    units_sold: s.unitsSold,
    ticket_value: s.ticketValue ?? s.pack.ticketValue,
    amount: s.amount,
    flags: parseFlags(s.flags).join(';'),
    override_reason: s.overrideReason || '',
    committed_at: s.committedAt,
  }))

  const csv = stringify(rows, { header: true })
  res.setHeader('Content-Type', 'text/csv')
  res.setHeader('Content-Disposition', `attachment; filename="shift-${shiftId}-${shift.date}-${shift.shiftTag}.csv"`)
  res.send(csv)
})

// ── Reopen shift (ADMIN only) ─────────────────────────────────────────────────

router.post('/:id/reopen', verifyAccessToken, requireRole(['ADMIN']), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)

  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })
  if (shift.status !== 'CLOSED') return res.status(409).json({ error: 'Shift is not closed' })

  // Optional date correction
  const { newDate } = req.body || {}
  if (newDate && !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
    return res.status(400).json({ error: 'Invalid date format — use YYYY-MM-DD' })
  }
  const targetDate = newDate || shift.date
  const dateChanged = targetDate !== shift.date

  // Closed shifts on the OLD date (other than this one) — their chain may break
  const oldDateOtherCount = await prisma.shift.count({
    where: { date: shift.date, status: 'CLOSED', id: { not: shiftId } },
  })

  // Closed shifts already on the NEW date — their chain may be affected
  const newDateOtherCount = dateChanged
    ? await prisma.shift.count({ where: { date: targetDate, status: 'CLOSED' } })
    : 0

  await prisma.$transaction(async (tx) => {
    await tx.shift.update({
      where: { id: shiftId },
      data: { status: 'OPEN', date: targetDate },
    })
    await tx.packState.updateMany({
      where: { shiftId },
      data: {
        status: 'OPEN',
        overrideReason: null,
        // Clear stored start tickets when date changes — they are date-dependent and will
        // be recomputed correctly by getEffectiveStartTicket at commit time.
        // End tickets (actual scanned barcodes) are preserved.
        ...(dateChanged ? { startTicket: null } : {}),
      },
    })
  })

  const warnings = []
  if (oldDateOtherCount > 0) {
    warnings.push(
      `${oldDateOtherCount} committed shift(s) on ${shift.date} may now have incorrect start tickets — consider reopening and re-committing them too.`
    )
  }
  if (dateChanged && newDateOtherCount > 0) {
    warnings.push(
      `${newDateOtherCount} committed shift(s) already exist on ${targetDate} — their start ticket chain may be affected after you re-commit.`
    )
  }

  await audit(
    prisma, req.user.id, 'UPDATE', 'SHIFT', shiftId,
    `Reopened shift ${shift.date}${dateChanged ? ` → ${targetDate}` : ''} — ${shift.shiftTag} for re-commit`
  )

  res.json({ status: 'ok', warning: warnings.length > 0 ? warnings.join(' ') : null })
})

// ── Delete shift ──────────────────────────────────────────────────────────────

router.delete('/:id', verifyAccessToken, requireRole(['ADMIN']), async (req, res) => {
  const shiftId = parseInt(req.params.id, 10)

  const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
  if (!shift) return res.status(404).json({ error: 'Shift not found' })

  await prisma.$transaction(async (tx) => {
    await tx.packState.deleteMany({ where: { shiftId } })
    await tx.packSale.deleteMany({ where: { shiftId } })
    await tx.shiftBookSale.deleteMany({ where: { shiftId } })
    await tx.shift.delete({ where: { id: shiftId } })
  })
  await audit(prisma, req.user.id, 'DELETE', 'SHIFT', shiftId, `Deleted shift ${shift.date} — ${shift.shiftTag}`)
  res.json({ status: 'ok' })
})

module.exports = router
