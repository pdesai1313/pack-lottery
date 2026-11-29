const express = require('express')
const { z } = require('zod')
const { PrismaClient } = require('@prisma/client')
const { verifyAccessToken, requireRole } = require('../middleware/auth')
const { DUMMY_BARCODES } = require('../lib/barcode')

const router = express.Router()
const prisma = new PrismaClient()

router.get('/', verifyAccessToken, async (req, res) => {
  const settings = await prisma.appSettings.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, toleranceTickets: 2, posApiToken: '', posStoreId: '' },
  })
  res.json(publicSettings(settings, req.user.role))
})

// Every role can read settings, so secrets are stripped here. The Mass
// Lottery password and session token never leave the server through this
// route (the Commission module has its own endpoints); POS credentials go to
// Admins only, who edit them on the Settings page.
function publicSettings(s, role) {
  const { lotteryPasswordEnc, lotteryToken, lotteryTokenExpiresAt, posApiToken, posStoreId, ...rest } = s
  return role === 'ADMIN' ? { ...rest, posApiToken, posStoreId } : rest
}

// Empty-bin dummies: the four printable game-000 cards plus any registered in
// Settings. Readable by every role — Live Scan tags dummy scans with it.
router.get('/dummies', verifyAccessToken, async (req, res) => {
  const row = await prisma.appSettings.findUnique({ where: { id: 1 }, select: { dummyBooks: true } })
  let registered = []
  try { registered = JSON.parse(row?.dummyBooks || '[]') } catch { registered = [] }
  res.json({ builtIn: DUMMY_BARCODES, registered })
})

router.put('/', verifyAccessToken, requireRole('ADMIN'), async (req, res) => {
  const schema = z.object({
    toleranceTickets: z.number().int().min(0).max(100).optional(),
    posApiToken: z.string().optional(),
    posStoreId: z.string().optional(),
    dummyBooks: z.array(z.object({
      key: z.string().regex(/^\d{10}$/),
      label: z.string().trim().max(60).optional().default(''),
    })).max(50).optional(),
  })
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.flatten() })

  const data = { ...result.data }
  if (data.dummyBooks) data.dummyBooks = JSON.stringify(data.dummyBooks)
  const settings = await prisma.appSettings.upsert({
    where: { id: 1 },
    update: data,
    create: { id: 1, toleranceTickets: 2, posApiToken: '', posStoreId: '', ...data },
  })
  res.json(publicSettings(settings, req.user.role))
})

module.exports = router
module.exports.publicSettings = publicSettings
