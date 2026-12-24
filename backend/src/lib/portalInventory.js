const { getSession, fetchInventory, LotteryError } = require('./lottery')

// Portal activation check for Reports → Activated Books, built 2026-12-24.
//
// We detect activations from barcode scans at shift close; the portal records
// the terminal activation. The portal's Inventory Detail is a snapshot of the
// books at the store with their CURRENT status, so every sync stores what it
// sees and a book, once seen activated, stays confirmed after it is invoiced
// and drops off the list. A settled book was activated too.
//
// Rules (per activated book, matched on game + book number — never on date):
//   confirmed     portal shows it ACTIVATED/INVOICED (now or before), or it settled
//   likely        a whole-book sale with no book number: the portal activated a
//                 book of that game within LIKELY_DAYS of our date that no other
//                 activation in view claims
//   waiting       not activated in the portal yet, within GRACE_DAYS of our date
//                 (the portal can lag the terminal)
//   not_activated portal lists the book as delivered but not activated — after grace
//   missing       portal has never shown the book — after grace
//   unknown       recorded without a game number, so it can't be checked
// Dates can differ by a day or so (scanned at shift close vs activated at the
// terminal); the difference is reported, never used to reject a match.

const GRACE_DAYS = 3
const LIKELY_DAYS = 3
const AUTO_GAP_MS = 30 * 60 * 1000
// Barcodes (and so activation detection) start 2026-11-28; portal-only books
// before that can't be compared.
const TRACKING_START = '2026-11-28'
const CONFIRMED = new Set(['ACTIVATED', 'INVOICED', 'SETTLED'])

let running = null
let lastAuto = 0

const keyOf = (game, pack) => `${game}${pack}`
// Today in the store's timezone (Massachusetts), as YYYY-MM-DD.
const storeToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000)

// Merge one portal row into what we stored before. Pure.
function mergePortalRow(prev, row, now) {
  const seenActivated = CONFIRMED.has(row.status)
  return {
    gameNumber: row.gameNumber,
    packNumber: row.packNumber,
    gameName: row.gameName || prev?.gameName || '',
    status: row.status,
    statusDate: row.statusDate,
    activatedDate: row.status === 'ACTIVATED' ? row.statusDate : (prev?.activatedDate ?? null),
    activated: !!prev?.activated || seenActivated,
    lastSeenAt: now,
  }
}

async function storeInventory(prisma, rows) {
  const now = new Date()
  const existing = await prisma.portalPack.findMany()
  const byKey = new Map(existing.map((p) => [keyOf(p.gameNumber, p.packNumber), p]))
  let changed = 0
  await prisma.$transaction(async (tx) => {
    for (const r of rows) {
      const prev = byKey.get(keyOf(r.gameNumber, r.packNumber))
      const next = mergePortalRow(prev, r, now)
      if (prev && prev.status !== next.status) changed++
      if (!prev) changed++
      await tx.portalPack.upsert({
        where: { gameNumber_packNumber: { gameNumber: r.gameNumber, packNumber: r.packNumber } },
        update: next,
        create: next,
      })
    }
  }, { timeout: 60000 })
  return changed
}

async function withSession(prisma, fn) {
  let session = await getSession(prisma)
  try {
    return await fn(session)
  } catch (e) {
    if (!(e instanceof LotteryError) || e.status !== 401) throw e
    session = await getSession(prisma, { forceRefresh: true })
    return fn(session)
  }
}

// Automatic calls are throttled; concurrent calls share one run.
async function syncPortalInventory(prisma, { force = false } = {}) {
  if (running) return running
  if (!force && Date.now() - lastAuto < AUTO_GAP_MS) return { skipped: true }
  lastAuto = Date.now()
  running = (async () => {
    const rows = await withSession(prisma, (session) => fetchInventory(session))
    const changed = await storeInventory(prisma, rows)
    return { books: rows.length, changed }
  })().finally(() => { running = null })
  return running
}

// Attach `portal` to each activation and list portal activations we never
// detected. Pure: inputs are plain rows.
//   activations: report rows { date, gameNumber, bookNumber, soldWhole, … }
//   portalPacks: stored PortalPack rows
//   settledKeys: Set of "GGGBBBBBBB" that settled
//   range:       { from, to } of the report
//   today:       store-local YYYY-MM-DD
function checkActivations({ activations, portalPacks, settledKeys, range, today }) {
  const portal = new Map(portalPacks.map((p) => [keyOf(p.gameNumber, p.packNumber), p]))
  const claimed = new Set()

  for (const a of activations) {
    if (!a.gameNumber || !a.bookNumber) continue
    const k = keyOf(a.gameNumber, a.bookNumber)
    claimed.add(k)
    const p = portal.get(k)
    const age = dayDiff(today, a.date)
    const base = { status: p?.status || null, portalDate: p?.activatedDate || null }
    if (p?.activated || settledKeys.has(k)) {
      a.portal = {
        ...base,
        state: 'confirmed',
        settled: !p?.activated,
        daysOff: p?.activatedDate ? dayDiff(p.activatedDate, a.date) : null,
      }
    } else if (age < GRACE_DAYS) {
      a.portal = { ...base, state: 'waiting', statusDate: p?.statusDate || null }
    } else {
      a.portal = { ...base, state: p ? 'not_activated' : 'missing', statusDate: p?.statusDate || null }
    }
  }

  // Whole books sold without a book number: best match by game and date.
  for (const a of activations) {
    if (a.portal) continue
    if (!a.gameNumber) { a.portal = { state: 'unknown', status: null, portalDate: null }; continue }
    const candidates = portalPacks
      .filter((p) => p.gameNumber === a.gameNumber && p.activated && p.activatedDate
        && Math.abs(dayDiff(p.activatedDate, a.date)) <= LIKELY_DAYS
        && !claimed.has(keyOf(p.gameNumber, p.packNumber)))
      .sort((x, y) => Math.abs(dayDiff(x.activatedDate, a.date)) - Math.abs(dayDiff(y.activatedDate, a.date)))
    const best = candidates[0]
    if (best) {
      claimed.add(keyOf(best.gameNumber, best.packNumber))
      a.portal = {
        state: 'likely', status: best.status, portalDate: best.activatedDate,
        bookNumber: best.packNumber, daysOff: dayDiff(best.activatedDate, a.date),
      }
    } else {
      a.portal = { state: dayDiff(today, a.date) < GRACE_DAYS ? 'waiting' : 'missing', status: null, portalDate: null, noBookNumber: true }
    }
  }

  // Activated at the terminal but never seen in our scans (typed ticket
  // numbers, or a book not yet put in a bin). Only books with a known
  // activation day inside the report period and after tracking began.
  const from = range.from > TRACKING_START ? range.from : TRACKING_START
  const portalOnly = portalPacks
    .filter((p) => p.activatedDate && p.activatedDate >= from && p.activatedDate <= range.to
      && !claimed.has(keyOf(p.gameNumber, p.packNumber)))
    .map((p) => ({ gameNumber: p.gameNumber, bookNumber: p.packNumber, gameName: p.gameName, status: p.status, activatedDate: p.activatedDate }))
    .sort((x, y) => y.activatedDate.localeCompare(x.activatedDate) || x.gameNumber.localeCompare(y.gameNumber))

  return { portalOnly }
}

module.exports = { syncPortalInventory, storeToday, checkActivations, mergePortalRow, GRACE_DAYS, LIKELY_DAYS, TRACKING_START }
