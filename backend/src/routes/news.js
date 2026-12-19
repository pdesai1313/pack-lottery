const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken } = require('../middleware/auth')
const { audit } = require('../lib/audit')

// Newspaper sales & returns. Storage only — every money figure is derived on
// the page from units, cost and price (frontend/src/lib/news.js), so the
// table, KPI cards and return slip share one set of formulas.

const router = express.Router()
const prisma = new PrismaClient()

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const STARTER_LIST = [
  'Boston Globe', 'New York Times', 'New York Post', 'Eagle-Tribune',
  'USA Today', 'Daily News', 'Boston Herald',
]

// Weekday / Saturday / Sunday by the calendar date itself, independent of the
// server's timezone.
function dayType(date) {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay()
  return dow === 0 ? 'sun' : dow === 6 ? 'sat' : 'weekday'
}

const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay()

// What the standing schedule says arrives on this date: { units, weekend },
// or null when the paper isn't delivered that day. A paper whose week hasn't
// been set up yet (days null) shows every day with 0 copies, so nothing
// silently disappears from the sheet. Mirrors scheduledSlot in
// frontend/src/lib/news.js.
function scheduledSlot(pub, date) {
  if (!Array.isArray(pub.days)) return { units: 0, weekend: false }
  const d = pub.days[dow(date)]
  return d && d.units > 0 ? { units: d.units, weekend: !!d.weekend } : null
}

function templateLine(pub, slot) {
  return {
    id: null,
    publicationId: pub.id,
    publication: pub,
    distributor: pub.distributor,
    unitsReceived: slot.units,
    weekend: slot.weekend,
    costPerUnit: slot.weekend ? pub.weekendCost : pub.dailyCost,
    salePrice: slot.weekend ? pub.weekendPrice : pub.dailyPrice,
    returnCount: null,
    missingCount: 0,
    posUnitsSold: null,
  }
}

const byOrder = (a, b) => (a.publication.sortOrder - b.publication.sortOrder) || a.publication.name.localeCompare(b.publication.name)

// Distributors are referenced by name; make sure every name in use has a row
// (with a Monday–Sunday week until someone sets it).
async function ensureDistributors() {
  const [pubs, rows] = await Promise.all([
    prisma.newsPublication.findMany({ select: { distributor: true } }),
    prisma.newsDistributor.findMany({ select: { name: true } }),
  ])
  const have = new Set(rows.map((r) => r.name))
  const missing = [...new Set(pubs.map((p) => p.distributor.trim()).filter((n) => n && !have.has(n)))]
  if (missing.length) await prisma.newsDistributor.createMany({ data: missing.map((name) => ({ name })), skipDuplicates: true })
}

// ── Publications (standing schedule) ─────────────────────────────────────────

const money = z.number().min(0)
const units = z.number().int().min(0)
const daySlot = z.object({ units: units, weekend: z.boolean() })
const pubSchema = z.object({
  name: z.string().trim().min(1).max(100),
  distributor: z.string().trim().max(100).optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  weekdayUnits: units.optional(), weekdayCost: money.optional(), weekdayPrice: money.optional(),
  satUnits: units.optional(),     satCost: money.optional(),     satPrice: money.optional(),
  sunUnits: units.optional(),     sunCost: money.optional(),     sunPrice: money.optional(),
  days: z.array(daySlot).length(7).nullable().optional(),
  dailyCost: money.optional(),   dailyPrice: money.optional(),
  weekendCost: money.optional(), weekendPrice: money.optional(),
})

router.get('/publications', verifyAccessToken, async (req, res) => {
  const pubs = await prisma.newsPublication.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] })
  res.json(pubs)
})

router.post('/publications', verifyAccessToken, async (req, res) => {
  const result = pubSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  const exists = await prisma.newsPublication.findUnique({ where: { name: result.data.name } })
  if (exists) return res.status(409).json({ error: `${result.data.name} is already on the schedule` })

  const max = await prisma.newsPublication.aggregate({ _max: { sortOrder: true } })
  const pub = await prisma.newsPublication.create({
    data: { sortOrder: (max._max.sortOrder ?? 0) + 1, ...result.data },
  })
  await audit(prisma, req.user.id, 'CREATE', 'NEWS', pub.id, `Added publication ${pub.name}`)
  res.status(201).json(pub)
})

// Adds whichever starter titles are not on the schedule yet.
router.post('/publications/starter', verifyAccessToken, async (req, res) => {
  const existing = new Set((await prisma.newsPublication.findMany({ select: { name: true } })).map((p) => p.name))
  const max = (await prisma.newsPublication.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? 0
  const missing = STARTER_LIST.filter((n) => !existing.has(n))
  await prisma.newsPublication.createMany({
    data: missing.map((name, i) => ({ name, sortOrder: max + i + 1 })),
  })
  if (missing.length) await audit(prisma, req.user.id, 'CREATE', 'NEWS', 0, `Added starter publications: ${missing.join(', ')}`)
  res.status(201).json({ added: missing })
})

// Schedule price fields → the line field they pre-fill, by edition.
const PRICE_FIELDS = {
  dailyCost:   [false, 'costPerUnit'], dailyPrice:   [false, 'salePrice'],
  weekendCost: [true, 'costPerUnit'],  weekendPrice: [true, 'salePrice'],
}

router.put('/publications/:id', verifyAccessToken, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const result = pubSchema.partial().safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  // The client's local "today": price changes apply from this date forward.
  const fromDate = DATE.safeParse(req.body.fromDate).success ? req.body.fromDate : new Date().toISOString().slice(0, 10)
  const before = await prisma.newsPublication.findUnique({ where: { id } })
  if (!before) return res.status(404).json({ error: 'Publication not found' })
  if (result.data.name && result.data.name !== before.name) {
    const clash = await prisma.newsPublication.findUnique({ where: { name: result.data.name } })
    if (clash) return res.status(409).json({ error: `${result.data.name} is already on the schedule` })
  }

  // Cost/price changes carry forward to sheets already saved for today or
  // later, on the matching edition — but only lines still at the old schedule
  // value. A price typed by hand for one day is left alone, and days before
  // fromDate are never touched (agreed 2026-11-28).
  const changes = Object.entries(PRICE_FIELDS)
    .filter(([field]) => result.data[field] !== undefined && result.data[field] !== before[field])
    .map(([field, [weekend, lineField]]) => ({ weekend, lineField, from: before[field], to: result.data[field] }))

  const { pub, carried } = await prisma.$transaction(async (tx) => {
    const pub = await tx.newsPublication.update({ where: { id }, data: result.data })
    let carried = 0
    if (changes.length) {
      const lines = await tx.newsLine.findMany({
        where: { publicationId: id, day: { date: { gte: fromDate } } },
        include: { day: { select: { date: true } } },
      })
      for (const line of lines) {
        const data = {}
        for (const c of changes) {
          if (line.weekend === c.weekend && line[c.lineField] === c.from) data[c.lineField] = c.to
        }
        if (Object.keys(data).length) { await tx.newsLine.update({ where: { id: line.id }, data }); carried += 1 }
      }
    }
    return { pub, carried }
  })

  const what = result.data.active === false ? 'Deactivated' : result.data.active === true ? 'Reactivated' : 'Updated'
  const note = carried ? ` (price applied to ${carried} saved line${carried !== 1 ? 's' : ''} from ${fromDate})` : ''
  await audit(prisma, req.user.id, 'UPDATE', 'NEWS', id, `${what} publication ${pub.name}${note}`)
  res.json({ ...pub, carried })
})

// ── Daily sheet ──────────────────────────────────────────────────────────────

// Returns the saved sheet merged with every active publication scheduled for
// that weekday and not on it yet, pre-filled from the schedule. `others` are
// active papers not due that day, offered as "add a paper" on the sheet.
// Nothing is written until a save.
router.get('/days/:date', verifyAccessToken, async (req, res) => {
  const date = DATE.safeParse(req.params.date)
  if (!date.success) return res.status(400).json({ error: 'Date must be YYYY-MM-DD' })
  const type = dayType(date.data)

  const [day, pubs] = await Promise.all([
    prisma.newsDay.findUnique({ where: { date: date.data }, include: { lines: { include: { publication: true } } } }),
    prisma.newsPublication.findMany({ where: { active: true } }),
  ])

  const saved = day?.lines || []
  const onSheet = new Set(saved.map((l) => l.publicationId))
  const lines = [...saved], others = []
  for (const p of pubs) {
    if (onSheet.has(p.id)) continue
    const slot = scheduledSlot(p, date.data)
    if (slot) lines.push(templateLine(p, slot))
    else others.push(templateLine(p, { units: 0, weekend: false }))
  }
  lines.sort(byOrder)
  others.sort(byOrder)

  res.json({ date: date.data, dayType: type, mode: day?.mode || 'EASY', saved: !!day, updatedAt: day?.updatedAt || null, lines, others })
})

const lineSchema = z.object({
  publicationId: z.number().int(),
  unitsReceived: units,
  costPerUnit: money,
  salePrice: money,
  returnCount: units.nullable(),
  missingCount: units.nullable().optional(),
  weekend: z.boolean().optional(),
  posUnitsSold: units.nullable().optional(), // legacy; ignored on write
}).refine((l) => (l.returnCount ?? 0) + (l.missingCount ?? 0) <= l.unitsReceived, { message: 'Returns plus missing cannot exceed units received' })

router.put('/days/:date', verifyAccessToken, async (req, res) => {
  const date = DATE.safeParse(req.params.date)
  if (!date.success) return res.status(400).json({ error: 'Date must be YYYY-MM-DD' })
  const result = z.object({ mode: z.enum(['EASY', 'AUDIT']), lines: z.array(lineSchema) }).safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  const { mode, lines } = result.data

  const pubs = await prisma.newsPublication.findMany({ where: { id: { in: lines.map((l) => l.publicationId) } } })
  const pubById = Object.fromEntries(pubs.map((p) => [p.id, p]))
  if (pubs.length !== new Set(lines.map((l) => l.publicationId)).size) return res.status(400).json({ error: 'Unknown publication' })

  const existed = await prisma.newsDay.findUnique({ where: { date: date.data }, select: { id: true } })

  const day = await prisma.$transaction(async (tx) => {
    const d = await tx.newsDay.upsert({
      where: { date: date.data },
      update: { mode },
      create: { date: date.data, mode, createdById: req.user.id },
    })
    for (const l of lines) {
      const prior = await tx.newsLine.findUnique({ where: { dayId_publicationId: { dayId: d.id, publicationId: l.publicationId } } })
      const data = {
        unitsReceived: l.unitsReceived, costPerUnit: l.costPerUnit, salePrice: l.salePrice,
        returnCount: l.returnCount, missingCount: l.missingCount ?? 0,
        ...(l.weekend !== undefined ? { weekend: l.weekend } : {}),
      }
      if (prior) {
        // A blank snapshot (distributor set after the line was first saved)
        // is filled in; a real one is never overwritten.
        const fill = !prior.distributor && pubById[l.publicationId].distributor ? { distributor: pubById[l.publicationId].distributor } : {}
        await tx.newsLine.update({ where: { id: prior.id }, data: { ...data, ...fill } })
      } else {
        // Distributor is captured when the line is first saved.
        await tx.newsLine.create({ data: { ...data, dayId: d.id, publicationId: l.publicationId, distributor: pubById[l.publicationId].distributor } })
      }
    }
    return d
  })

  if (!existed) await audit(prisma, req.user.id, 'CREATE', 'NEWS', day.id, `Started newspaper sheet for ${date.data}`)
  res.json({ status: 'ok', updatedAt: day.updatedAt })
})

// ── Range (KPI cards, return slip) ───────────────────────────────────────────

router.get('/range', verifyAccessToken, async (req, res) => {
  const q = z.object({ from: DATE, to: DATE }).safeParse(req.query)
  if (!q.success) return res.status(400).json({ error: 'from and to required (YYYY-MM-DD)' })
  const days = await prisma.newsDay.findMany({
    where: { date: { gte: q.data.from, lte: q.data.to } },
    include: { lines: { include: { publication: true } } },
    orderBy: { date: 'asc' },
  })
  res.json(days.map((d) => ({ ...d, lines: d.lines.sort(byOrder) })))
})

// ── Distributors (billing week) ──────────────────────────────────────────────

const weekday = z.number().int().min(0).max(6)
const distSchema = z.object({
  name: z.string().trim().min(1).max(100),
  weekStart: weekday.optional(),
  payDay: weekday.nullable().optional(),
})

router.get('/distributors', verifyAccessToken, async (req, res) => {
  await ensureDistributors()
  res.json(await prisma.newsDistributor.findMany({ orderBy: { name: 'asc' } }))
})

router.post('/distributors', verifyAccessToken, async (req, res) => {
  const result = distSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  const exists = await prisma.newsDistributor.findUnique({ where: { name: result.data.name } })
  if (exists) return res.status(409).json({ error: `${result.data.name} already exists` })
  const d = await prisma.newsDistributor.create({ data: result.data })
  await audit(prisma, req.user.id, 'CREATE', 'NEWS', d.id, `Added distributor ${d.name}`)
  res.status(201).json(d)
})

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// A rename follows through to publications, saved lines and payments, which
// all refer to the distributor by name.
router.put('/distributors/:id', verifyAccessToken, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const result = distSchema.partial().safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  const before = await prisma.newsDistributor.findUnique({ where: { id } })
  if (!before) return res.status(404).json({ error: 'Distributor not found' })
  const rename = result.data.name && result.data.name !== before.name ? result.data.name : null
  if (rename && await prisma.newsDistributor.findUnique({ where: { name: rename } })) {
    return res.status(409).json({ error: `${rename} already exists` })
  }
  const d = await prisma.$transaction(async (tx) => {
    const d = await tx.newsDistributor.update({ where: { id }, data: result.data })
    if (rename) {
      await tx.newsPublication.updateMany({ where: { distributor: before.name }, data: { distributor: rename } })
      await tx.newsLine.updateMany({ where: { distributor: before.name }, data: { distributor: rename } })
      await tx.newsPayment.updateMany({ where: { distributor: before.name }, data: { distributor: rename } })
    }
    return d
  })
  const end = (d.weekStart + 6) % 7
  await audit(prisma, req.user.id, 'UPDATE', 'NEWS', id,
    `Distributor ${rename ? `${before.name} → ${rename}` : d.name}: week ${DAY_NAMES[d.weekStart]}–${DAY_NAMES[end]}, paid ${d.payDay == null ? 'day after' : DAY_NAMES[d.payDay]}`)
  res.json(d)
})

// ── Distributor payments ─────────────────────────────────────────────────────

router.get('/payments', verifyAccessToken, async (req, res) => {
  const q = z.object({ from: DATE, to: DATE }).safeParse(req.query)
  if (!q.success) return res.status(400).json({ error: 'from and to required (YYYY-MM-DD)' })
  const rows = await prisma.newsPayment.findMany({
    where: { periodStart: { gte: q.data.from, lte: q.data.to } },
    orderBy: { periodStart: 'desc' },
  })
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.paidById))] } }, select: { id: true, name: true } })
  const nameOf = Object.fromEntries(users.map((u) => [u.id, u.name]))
  res.json(rows.map((r) => ({ ...r, paidByName: nameOf[r.paidById] || '' })))
})

const paymentSchema = z.object({
  distributor: z.string().trim().min(1),
  periodStart: DATE,
  periodEnd: DATE,
  amountDue: z.number(),
  amountPaid: z.number().min(0),
  billAmount: z.number().min(0).nullable().optional(),
  note: z.string().max(300).optional(),
})

router.post('/payments', verifyAccessToken, async (req, res) => {
  const result = paymentSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })
  const p = result.data
  const data = { ...p, billAmount: p.billAmount ?? null, note: p.note || '', paidById: req.user.id, paidAt: new Date() }
  const row = await prisma.newsPayment.upsert({
    where: { distributor_periodStart: { distributor: p.distributor, periodStart: p.periodStart } },
    update: data, create: data,
  })
  await audit(prisma, req.user.id, 'UPDATE', 'NEWS', row.id,
    `Paid ${p.distributor} for ${p.periodStart}–${p.periodEnd}: $${p.amountPaid.toFixed(2)} (app $${p.amountDue.toFixed(2)}${p.billAmount != null ? `, bill $${p.billAmount.toFixed(2)}` : ''})`)
  res.status(201).json(row)
})

router.delete('/payments/:id', verifyAccessToken, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const row = await prisma.newsPayment.findUnique({ where: { id } })
  if (!row) return res.status(404).json({ error: 'Payment not found' })
  await prisma.newsPayment.delete({ where: { id } })
  await audit(prisma, req.user.id, 'DELETE', 'NEWS', id, `Undid payment to ${row.distributor} for ${row.periodStart}–${row.periodEnd} ($${row.amountPaid.toFixed(2)})`)
  res.json({ status: 'ok' })
})

module.exports = router
module.exports.scheduledSlot = scheduledSlot
module.exports.dayType = dayType
