const { parseTicketBarcode, isDummy } = require('./barcode')
const { getSession, fetchInstantGames, parseGameList, LotteryError } = require('./lottery')

// Price and book size belong to the game, not the bin: game 521 is always
// $10 × 100. So any barcode the app has ever seen for a game — a shift scan
// or a bin's setup barcode — tells us both, even if that bin now holds
// something else.

const normalise = (n) => String(n || '').trim().replace(/\D/g, '').padStart(3, '0').slice(-3)

async function learnFromBarcodes(prisma, gameNumber) {
  const scan = await prisma.packState.findFirst({
    where: { rawBarcode: { startsWith: gameNumber } },
    orderBy: { id: 'desc' },
    select: { rawBarcode: true },
  })
  const candidates = [scan?.rawBarcode]
  if (!scan) {
    const packs = await prisma.pack.findMany({ where: { scannerNumber: { startsWith: gameNumber } }, select: { scannerNumber: true } })
    candidates.push(...packs.map((p) => p.scannerNumber))
  }
  for (const raw of candidates) {
    const bc = parseTicketBarcode(raw)
    if (bc && bc.gameNumber === gameNumber && bc.ticketPrice && bc.bookSize) return { ticketPrice: bc.ticketPrice, bookSize: bc.bookSize }
  }
  return null
}

// Ask the Mass Lottery portal (same login as Commission). Active games first,
// then all games for older ones. Returns the matching game or null.
async function portalLookup(prisma, gameNumber) {
  let session = await getSession(prisma)
  const search = String(parseInt(gameNumber, 10))
  const run = async (activeOnly) => {
    try {
      return parseGameList(await fetchInstantGames(session, search, { activeOnly }))
    } catch (e) {
      if (!(e instanceof LotteryError) || e.status !== 401) throw e
      session = await getSession(prisma, { forceRefresh: true })
      return parseGameList(await fetchInstantGames(session, search, { activeOnly }))
    }
  }
  const match = (list) => list.find((g) => g.gameNumber === gameNumber) || null
  return match(await run(true)) || match(await run(false))
}

// A game the portal didn't know is asked about again after this long.
const RECHECK_MS = 12 * 60 * 60 * 1000

// Returns { gameNumber, name, ticketPrice, bookSize, portalError? }.
// Sources, in order: stored catalog → portal → barcodes seen → (caller may
// fall back to the clerk). Everything learned is stored, so each game costs
// at most one portal call.
async function lookupGame(prisma, rawNumber, { usePortal = true } = {}) {
  const gameNumber = normalise(rawNumber)
  let row = await prisma.lotteryGame.findUnique({ where: { gameNumber } })
  let portalError = null

  const incomplete = !row || !row.name || row.ticketPrice == null || row.bookSize == null
  const due = !row?.nameCheckedAt || Date.now() - new Date(row.nameCheckedAt).getTime() > RECHECK_MS
  if (usePortal && incomplete && due) {
    try {
      const g = await portalLookup(prisma, gameNumber)
      const update = { nameCheckedAt: new Date() }
      if (g?.name) update.name = g.name
      // Barcode-learned price/size win; the portal only fills gaps.
      if (g?.ticketPrice && row?.ticketPrice == null) update.ticketPrice = g.ticketPrice
      if (g?.bookSize && row?.bookSize == null) update.bookSize = Math.trunc(g.bookSize)
      row = await prisma.lotteryGame.upsert({
        where: { gameNumber },
        update,
        create: { gameNumber, source: g ? 'portal' : 'barcode', ...update },
      })
    } catch (e) {
      portalError = e.message || 'Lottery portal unavailable'
    }
  }

  if (!row || row.ticketPrice == null || row.bookSize == null) {
    const learned = await learnFromBarcodes(prisma, gameNumber)
    if (learned) {
      row = await prisma.lotteryGame.upsert({
        where: { gameNumber },
        update: learned,
        create: { gameNumber, ...learned, source: 'barcode' },
      })
    }
  }
  return {
    gameNumber,
    name: row?.name ?? null,
    ticketPrice: row?.ticketPrice ?? null,
    bookSize: row?.bookSize ?? null,
    ...(portalError ? { portalError } : {}),
  }
}

// Store price/size a clerk typed for a never-seen game. Barcode-learned
// values are never overwritten by typing.
async function rememberManual(prisma, gameNumber, ticketPrice, bookSize) {
  const row = await prisma.lotteryGame.findUnique({ where: { gameNumber } })
  if (row?.ticketPrice != null && row?.bookSize != null) return
  await prisma.lotteryGame.upsert({
    where: { gameNumber },
    update: { ticketPrice, bookSize, source: 'manual' },
    create: { gameNumber, ticketPrice, bookSize, source: 'manual' },
  })
}

module.exports = { lookupGame, portalLookup, rememberManual, normaliseGameNumber: normalise, isDummy, parseTicketBarcode }
