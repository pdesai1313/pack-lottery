const express = require('express')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requireRole } = require('../middleware/auth')
const { lookupGame } = require('../lib/games')
const { getSession, fetchInstantGames, parseGameList } = require('../lib/lottery')

const router = express.Router()
const prisma = new PrismaClient()

// GET /api/games/521 → { gameNumber, name, ticketPrice, bookSize }
router.get('/:number', verifyAccessToken, async (req, res) => {
  if (!/^\d{1,3}$/.test(req.params.number)) return res.status(400).json({ error: 'Game number is up to 3 digits' })
  if (/^0+$/.test(req.params.number)) return res.status(400).json({ error: 'Game 000 is the empty-bin card, not a real game' })
  res.json(await lookupGame(prisma, req.params.number))
})

// Admin check of the raw portal reply — confirms the field names the parser
// reads (GET /api/games/559/portal). Read-only.
router.get('/:number/portal', verifyAccessToken, requireRole('ADMIN'), async (req, res) => {
  try {
    const session = await getSession(prisma)
    const raw = await fetchInstantGames(session, String(parseInt(req.params.number, 10)), { activeOnly: false })
    const text = JSON.stringify(raw)
    res.json({ parsed: parseGameList(raw), raw: text.length > 8000 ? `${text.slice(0, 8000)}…` : raw })
  } catch (e) {
    res.status(502).json({ error: e.message, detail: e.detail })
  }
})

module.exports = router
