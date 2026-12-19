const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requirePermission } = require('../middleware/auth')
const { applyDayDeltas } = require('./reports')
const { audit } = require('../lib/audit')

// Bank deposits (Reports → Bank Deposits). Rules agreed 2026-11-29:
//   • Weeks run Sunday–Saturday; deposits are scheduled on Saturday and made
//     the following week.
//   • Grocery deposit = POS cash on hand, Sunday–Saturday.
//   • Lottery deposit = lottery Actual COH, Sunday–Saturday (the Sales &
//     Reconciliation tab's figure, same math) − ATM money set aside that week.
//   • ATM money belongs to the week containing the date the admin picks.
//   • Admin only. Deposits are marked by hand with the date deposited.

const router = express.Router()
const prisma = new PrismaClient()
const admin = [verifyAccessToken, requirePermission('reports.deposits')]

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const FIRST_WEEK = '2026-11-08' // first Sunday shown (week Nov 8–14)

function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
const weekStartOf = (date) => shiftDate(date, -new Date(`${date}T00:00:00Z`).getUTCDay())
const r2 = (n) => Math.round(n * 100) / 100

async function weekFigures(weekStart) {
  const weekEnd = shiftDate(weekStart, 6)

  // Grocery: POS cash on hand is stored in cents.
  const pos = await prisma.posImport.findMany({ where: { date: { gte: weekStart, lte: weekEnd } }, select: { date: true, cashOnHand: true } })
  const groceryCOH = r2(pos.reduce((t, p) => t + p.cashOnHand, 0) / 100)

  // Lottery: committed shifts, day deltas applied exactly as Reports does.
  const shifts = applyDayDeltas(await prisma.shift.findMany({
    where: { date: { gte: weekStart, lte: weekEnd }, status: 'CLOSED' },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, date: true, createdAt: true, onlineSale: true, onlineCash: true, instantCash: true, atm: true, actualCashOnHand: true },
  }))
  const lotteryCOH = r2(shifts.reduce((t, s) => t + (s.actualCashOnHand ?? 0), 0))
  const lotteryDays = new Set(shifts.filter((s) => s.actualCashOnHand != null).map((s) => s.date)).size

  const atm = await prisma.atmFeed.findMany({ where: { weekStart }, orderBy: [{ date: 'asc' }, { id: 'asc' }] })
  const atmTotal = r2(atm.reduce((t, a) => t + a.amount, 0))

  return {
    weekStart, weekEnd,
    grocery: { amount: groceryCOH, daysWithData: pos.length },
    lottery: { amount: r2(lotteryCOH - atmTotal), cashOnHand: lotteryCOH, atmTotal, daysWithData: lotteryDays },
    atm,
  }
}

// GET /api/deposits?today=YYYY-MM-DD → weeks from FIRST_WEEK to the week
// containing `today` (the store's local date), newest first.
router.get('/', ...admin, async (req, res) => {
  const today = DATE.safeParse(req.query.today).success ? req.query.today : new Date().toISOString().slice(0, 10)
  const current = weekStartOf(today)
  const starts = []
  for (let w = current; w >= FIRST_WEEK; w = shiftDate(w, -7)) starts.push(w)

  const marks = await prisma.bankDeposit.findMany({ where: { weekStart: { in: starts } } })
  const weeks = []
  for (const w of starts) {
    const f = await weekFigures(w)
    const mark = (kind) => marks.find((m) => m.weekStart === w && m.kind === kind) || null
    weeks.push({
      ...f,
      complete: today >= f.weekEnd, // Saturday reached — deposit can be scheduled
      grocery: { ...f.grocery, deposit: mark('GROCERY') },
      lottery: { ...f.lottery, deposit: mark('LOTTERY') },
    })
  }
  res.json({ today, weeks })
})

// ── ATM money ────────────────────────────────────────────────────────────────

router.post('/atm', ...admin, async (req, res) => {
  const r = z.object({ date: DATE, amount: z.number().positive().max(100000) }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  const feed = await prisma.atmFeed.create({
    data: { date: r.data.date, weekStart: weekStartOf(r.data.date), amount: r2(r.data.amount), createdById: req.user.id },
  })
  await audit(prisma, req.user.id, 'CREATE', 'DEPOSIT', feed.id, `ATM money $${feed.amount.toFixed(2)} set aside ${feed.date} (week of ${feed.weekStart})`)
  res.status(201).json(feed)
})

router.put('/atm/:id', ...admin, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const r = z.object({ fedDate: DATE.nullable().optional(), amount: z.number().positive().max(100000).optional(), date: DATE.optional() }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  const data = { ...r.data }
  if (data.date) data.weekStart = weekStartOf(data.date)
  if (data.amount) data.amount = r2(data.amount)
  const feed = await prisma.atmFeed.update({ where: { id }, data }).catch(() => null)
  if (!feed) return res.status(404).json({ error: 'ATM entry not found' })
  const what = r.data.fedDate ? `marked fed ${r.data.fedDate}` : r.data.fedDate === null ? 'fed date cleared' : 'updated'
  await audit(prisma, req.user.id, 'UPDATE', 'DEPOSIT', id, `ATM money $${feed.amount.toFixed(2)} (${feed.date}) ${what}`)
  res.json(feed)
})

router.delete('/atm/:id', ...admin, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const feed = await prisma.atmFeed.delete({ where: { id } }).catch(() => null)
  if (!feed) return res.status(404).json({ error: 'ATM entry not found' })
  await audit(prisma, req.user.id, 'DELETE', 'DEPOSIT', id, `Removed ATM money $${feed.amount.toFixed(2)} (${feed.date})`)
  res.json({ status: 'ok' })
})

// ── Deposit marks ────────────────────────────────────────────────────────────

router.post('/mark', ...admin, async (req, res) => {
  const r = z.object({ weekStart: DATE, kind: z.enum(['GROCERY', 'LOTTERY']), depositedOn: DATE }).safeParse(req.body)
  if (!r.success) return res.status(400).json({ error: r.error.flatten() })
  const { weekStart, kind, depositedOn } = r.data
  if (weekStartOf(weekStart) !== weekStart) return res.status(400).json({ error: 'weekStart must be a Sunday' })
  const f = await weekFigures(weekStart)
  const amountAtMark = kind === 'GROCERY' ? f.grocery.amount : f.lottery.amount
  const mark = await prisma.bankDeposit.upsert({
    where: { weekStart_kind: { weekStart, kind } },
    update: { depositedOn, amountAtMark, markedById: req.user.id },
    create: { weekStart, kind, depositedOn, amountAtMark, markedById: req.user.id },
  })
  await audit(prisma, req.user.id, 'UPDATE', 'DEPOSIT', mark.id,
    `${kind === 'GROCERY' ? 'Grocery' : 'Lottery'} deposit for week of ${weekStart} marked deposited ${depositedOn} ($${amountAtMark.toFixed(2)})`)
  res.json(mark)
})

router.delete('/mark/:id', ...admin, async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const mark = await prisma.bankDeposit.delete({ where: { id } }).catch(() => null)
  if (!mark) return res.status(404).json({ error: 'Deposit mark not found' })
  await audit(prisma, req.user.id, 'UPDATE', 'DEPOSIT', id, `Undid ${mark.kind.toLowerCase()} deposit mark for week of ${mark.weekStart}`)
  res.json({ status: 'ok' })
})

module.exports = router
module.exports.weekStartOf = weekStartOf
