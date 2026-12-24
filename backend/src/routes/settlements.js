const express = require('express')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requirePermission } = require('../middleware/auth')
const { effectivePermissions } = require('../lib/permissions')
const { syncSettlements, locateBooks } = require('../lib/settlements')
const { LotteryError } = require('../lib/lottery')
const { syncPortalInventory } = require('../lib/portalInventory')

const router = express.Router()
const prisma = new PrismaClient()

// POST /api/settlements/sync — pages call this quietly on load (throttled);
// { force: true } is the Fetch latest button (Admin/Reviewer).
router.post('/sync', verifyAccessToken, async (req, res) => {
  const force = req.body?.force === true
  if (force) {
    const me = await prisma.user.findUnique({ where: { id: req.user.id } })
    if (!effectivePermissions(me).includes('reports.settlement')) return res.status(403).json({ error: 'You don’t have access to fetch settlements' })
  }
  try {
    res.json(await syncSettlements(prisma, { force }))
  } catch (e) {
    if (e instanceof LotteryError) return res.status(502).json({ error: e.message })
    throw e
  }
})

// POST /api/settlements/inventory-sync — Activated Books calls this quietly
// on load (throttled) to pick up the portal's current activation status;
// { force: true } is its Check portal button.
router.post('/inventory-sync', verifyAccessToken, async (req, res) => {
  const force = req.body?.force === true
  if (force) {
    const me = await prisma.user.findUnique({ where: { id: req.user.id } })
    if (!effectivePermissions(me).includes('reports.activated')) return res.status(403).json({ error: 'You don’t have access to check the portal' })
  }
  try {
    res.json(await syncPortalInventory(prisma, { force }))
  } catch (e) {
    if (e instanceof LotteryError) return res.status(502).json({ error: e.message })
    throw e
  }
})

// GET /api/settlements?weekEnd=YYYY-MM-DD|all — the Instant Settlement tab.
router.get('/', verifyAccessToken, requirePermission('reports.settlement'), async (req, res) => {
  const weeks = await prisma.settlementWeek.findMany({ orderBy: { weekEnd: 'desc' } })
  const wanted = req.query.weekEnd === 'all' ? null : (req.query.weekEnd || weeks.find((w) => w.count > 0)?.weekEnd || weeks[0]?.weekEnd)
  const settled = await prisma.settledPack.findMany({
    where: wanted ? { weekEnd: wanted } : {},
    orderBy: [{ settleDate: 'desc' }, { gameNumber: 'asc' }, { packNumber: 'asc' }],
  })
  const books = await locateBooks(prisma, settled)
  const lastFetchedAt = weeks.reduce((m, w) => (!m || w.fetchedAt > m ? w.fetchedAt : m), null)
  res.json({ weekEnd: wanted || 'all', weeks, lastFetchedAt, books })
})

module.exports = router
