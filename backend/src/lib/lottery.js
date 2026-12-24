const crypto = require('crypto')
const { decrypt } = require('./crypto')

const BASE = 'https://gemr.masslottery.com'
const AUTH_URL = `${BASE}/rs/user/authenticate`
const INVOICE_URL = `${BASE}/rs/invoice`

// Origin/Referer/User-Agent are sent because masslottery.com sits behind
// Imperva, which rejects requests that do not look browser-originated.
const BROWSER_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:158.0) Gecko/20100101 Firefox/158.0',
}

// Imperva's cookies (visid_incap_*, incap_ses_*) are kept alongside the
// application's own. A browser collects them when it loads the page and
// replays them on every API call; omitting them makes the request look
// automated, and the portal then rejects it with "Invalid or missing CSRF
// token" from datacenter IPs even though the same call succeeds elsewhere.

class LotteryError extends Error {
  constructor(message, status, detail) {
    super(message)
    this.name = 'LotteryError'
    this.status = status
    this.detail = detail
  }
}

function readSetCookies(res) {
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean)
  return raw.map((c) => String(c).split(';')[0]).filter(Boolean)
}

// Later values win, so a refreshed cookie replaces the one it supersedes.
function mergeCookies(jar, setCookies) {
  const map = new Map()
  for (const pair of String(jar || '').split('; ').filter(Boolean)) {
    const i = pair.indexOf('=')
    if (i > 0) map.set(pair.slice(0, i).trim(), pair.slice(i + 1))
  }
  for (const pair of setCookies) {
    const i = pair.indexOf('=')
    if (i > 0) map.set(pair.slice(0, i).trim(), pair.slice(i + 1))
  }
  return [...map].map(([k, v]) => `${k}=${v}`).join('; ')
}

// Loads the login page the way a browser would, to pick up the bot-protection
// cookies that later API calls are expected to carry, and mints the CSRF
// token alongside them.
//
// The portal never issues a CSRF token itself — no response sets one, and the
// value the browser sends is only 8 hex characters. Its single-page app
// generates the token client-side and submits it twice, as both the
// CSRF-Token cookie and the X-XSRF-TOKEN header; the server just checks that
// the two agree. Generating one here is what the real client does.
async function primeCookies() {
  const csrfToken = crypto.randomBytes(4).toString('hex')
  let jar = `CSRF-Token=${csrfToken}`
  try {
    const res = await fetch(`${BASE}/app/login`, {
      headers: {
        ...BROWSER_HEADERS,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Cookie': jar,
      },
      signal: AbortSignal.timeout(20000),
    })
    await res.arrayBuffer()
    jar = mergeCookies(jar, readSetCookies(res))
  } catch {
    // Priming is best-effort; the login attempt still reports the real failure.
  }
  return jar
}

function cookieValue(cookieString, name) {
  const match = String(cookieString).match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))
  return match ? match[1] : null
}

// The portal's JWT carries the retailer's location id in `sub` and the session
// deadline in `exp`, so neither has to be configured separately.
function decodeJwt(token) {
  try {
    const payload = token.split('.')[1]
    return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))
  } catch {
    return null
  }
}

async function readJson(res, context) {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    const blocked = /incapsula|imperva|request unsuccessful/i.test(text)
    throw new LotteryError(
      blocked
        ? 'The lottery portal blocked this request (bot protection). It may not allow access from the server.'
        : `${context}: portal returned a non-JSON response (HTTP ${res.status})`,
      502,
      text.slice(0, 300)
    )
  }
}

async function login(username, password) {
  if (!username || !password) throw new LotteryError('Lottery username and password are not configured', 400)

  const primed = await primeCookies()
  const csrf = cookieValue(primed, 'CSRF-Token')

  let res
  try {
    res = await fetch(AUTH_URL, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        'Content-Type': 'application/json',
        'Origin': BASE,
        'Referer': `${BASE}/app/login`,
        ...(primed ? { 'Cookie': primed } : {}),
        ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}),
      },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(30000),
    })
  } catch (e) {
    throw new LotteryError(`Could not reach the lottery portal: ${e.message}`, 502)
  }

  const body = await readJson(res, 'Login')

  // The portal signals bad credentials with HTTP 404 and a description string.
  if (!body?.userData) {
    throw new LotteryError(body?.httpResponse?.description || `Lottery login failed (HTTP ${res.status})`, 401)
  }

  const cookie = mergeCookies(primed, readSetCookies(res))
  const jwt = cookieValue(cookie, 'jwt')
  if (!jwt) {
    throw new LotteryError('Logged in, but the portal did not return a session cookie.', 502, `cookies: ${cookie || '(none)'}`)
  }

  const claims = decodeJwt(jwt)
  if (!claims?.sub) throw new LotteryError('Session cookie did not contain a location id.', 502)

  return {
    cookie,
    locationId: String(claims.sub),
    // `exp` is in seconds.
    expiresAt: claims.exp ? new Date(claims.exp * 1000) : null,
  }
}

// Returns a usable session, reusing the cached cookie until it is close to
// expiring. The portal's JWT is short-lived (~45 min), so a margin avoids
// handing back a cookie that dies mid-request.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000

async function getSession(prisma, { forceRefresh = false } = {}) {
  const settings = await prisma.appSettings.findUnique({ where: { id: 1 } })

  if (!forceRefresh && settings?.lotteryToken && settings.lotteryTokenExpiresAt) {
    if (new Date(settings.lotteryTokenExpiresAt).getTime() - Date.now() > EXPIRY_MARGIN_MS) {
      const jwt = cookieValue(settings.lotteryToken, 'jwt')
      const claims = jwt ? decodeJwt(jwt) : null
      if (claims?.sub) {
        return { cookie: settings.lotteryToken, locationId: String(claims.sub), expiresAt: settings.lotteryTokenExpiresAt }
      }
    }
  }

  const username = settings?.lotteryUsername || ''
  const password = settings?.lotteryPasswordEnc ? decrypt(settings.lotteryPasswordEnc) : ''
  const session = await login(username, password)

  await prisma.appSettings.update({
    where: { id: 1 },
    data: { lotteryToken: session.cookie, lotteryTokenExpiresAt: session.expiresAt },
  })
  return session
}

async function portalGet(session, url, objectKey, referer) {
  const csrf = cookieValue(session.cookie, 'CSRF-Token')
  const res = await fetch(url, {
    headers: {
      ...BROWSER_HEADERS,
      'Cookie': session.cookie,
      'GEM-OBJECT-KEY': objectKey,
      'Referer': referer,
      // Double-submit CSRF: the header must echo the CSRF-Token cookie.
      ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}),
    },
    signal: AbortSignal.timeout(30000),
  })
  return res
}

// ── Invoice / commission ─────────────────────────────────────────────────────

// The invoice endpoint always returns exactly four weekly columns. Verified
// against the live portal: index 3 is the week ending on `endDate`, and
// indices 2..0 are the three preceding weeks. Weeks end on Saturday.
const WEEK_COLUMNS = 4

function camel(label) {
  return label
    .replace(/[^A-Za-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join('')
}

function isoDate(d) {
  return d.toISOString().slice(0, 10)
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return isoDate(d)
}

// Most recent Saturday on or before the given date (portal weeks end Saturday).
function weekEndingOnOrBefore(iso) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7))
  return isoDate(d)
}

// Most recent Saturday on or before today.
function latestWeekEnding(today = new Date()) {
  return weekEndingOnOrBefore(isoDate(
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
  ))
}

// Every week-ending date inside [startDate, endDate], newest first.
//
// Weeks that have not closed yet are excluded: the portal has no data for
// them, and asking would cache a row of zeros that never gets corrected.
function weekEndingsInRange(startDate, endDate, today = new Date()) {
  const cap = latestWeekEnding(today)
  let cursor = weekEndingOnOrBefore(endDate)
  if (cursor > cap) cursor = cap

  const out = []
  while (cursor >= startDate) {
    out.push(cursor)
    cursor = addDays(cursor, -7)
  }
  return out
}

// Transposes the portal's "row per line item, four week columns" payload into
// one record per week, grouped under the Online/Instant headers.
function parseInvoice(payload, endDate) {
  const rows = Array.isArray(payload?.table) ? payload.table : []
  const weeks = []

  for (let i = 0; i < WEEK_COLUMNS; i++) {
    const weekEnding = addDays(endDate, -7 * (WEEK_COLUMNS - 1 - i))
    const week = { weekEnding, online: {}, instant: {}, totalDue: 0 }
    let group = null

    for (const row of rows) {
      const value = Number(row?.weekEndValues?.[i] ?? 0)
      const label = String(row?.label ?? '')

      if (row?.isGroupHeader) {
        group = camel(label)
        continue
      }
      if (label === 'Total Due') {
        week.totalDue = value
        continue
      }
      // "Online Due" / "Instant Due" are the group subtotals.
      const key = row?.isGroupTotal ? 'due' : camel(label)
      if (group && week[group]) week[group][key] = value
    }
    weeks.push(week)
  }
  return weeks
}

function looksBlocked(text) {
  return /incapsula|imperva|request unsuccessful|<html/i.test(text)
}

async function fetchInvoiceWeeks(session, endDate) {
  const url = `${INVOICE_URL}?endDate=${encodeURIComponent(endDate)}&locationId=${encodeURIComponent(session.locationId)}`
  const res = await portalGet(session, url, 'accounting.invoice', `${BASE}/app/accounting/invoice`)
  const text = await res.text()

  // Check the payload before the status code: Imperva answers with an HTML
  // challenge page, often under a 403, which must not be mistaken for an
  // expired session (a refresh would never fix it).
  if (looksBlocked(text)) {
    throw new LotteryError(
      `The lottery portal blocked this request (HTTP ${res.status}, bot protection). It may not allow access from the server's IP.`,
      502,
      text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
    )
  }

  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new LotteryError(`Invoice: portal returned a non-JSON response (HTTP ${res.status})`, 502, text.slice(0, 200))
  }

  // Only a JSON 401/403 is a genuine session problem worth retrying.
  if (res.status === 401 || res.status === 403) {
    throw new LotteryError(body?.httpResponse?.description || `Lottery session rejected (HTTP ${res.status})`, 401)
  }
  if (!res.ok) {
    throw new LotteryError(body?.httpResponse?.description || `Invoice request failed (HTTP ${res.status})`, 502)
  }
  return parseInvoice(body, endDate)
}

// ── Instant game catalog ─────────────────────────────────────────────────────
// GET /rs/instant/game/list?search=559 — the portal's Instant Games page.
// Same session, CSRF and object-key pattern as the invoice call.
const GAME_LIST_URL = `${BASE}/rs/instant/game/list`

async function fetchInstantGames(session, search, { activeOnly = true } = {}) {
  const q = new URLSearchParams({ search: String(search), orderBy: 'gameName', sort: 'asc', page: '0', pageSize: '20' })
  if (activeOnly) q.set('gameStatusType', '1')
  const res = await portalGet(session, `${GAME_LIST_URL}?${q}`, 'instant.instantGames', `${BASE}/app/instant/instant-games`)
  const text = await res.text()
  if (looksBlocked(text)) {
    throw new LotteryError(`The lottery portal blocked the game lookup (HTTP ${res.status}, bot protection).`, 502, text.slice(0, 200))
  }
  let body
  try { body = JSON.parse(text) } catch {
    throw new LotteryError(`Game list: portal returned a non-JSON response (HTTP ${res.status})`, 502, text.slice(0, 200))
  }
  if (res.status === 401 || res.status === 403) {
    throw new LotteryError(body?.httpResponse?.description || `Lottery session rejected (HTTP ${res.status})`, 401)
  }
  if (!res.ok) throw new LotteryError(body?.httpResponse?.description || `Game list request failed (HTTP ${res.status})`, 502)
  return body
}

// The response shape was not available when this was written, so the parser
// looks for the first array of game-like objects and reads each field from
// the common names the portal uses. Confirm with GET /api/games/:n/portal.
const FIELD = {
  gameNumber: ['gameNumber', 'gameNo', 'gameNbr', 'gameId', 'gameCode', 'number', 'id'],
  name: ['gameName', 'name', 'title', 'gameTitle', 'description'],
  ticketPrice: ['ticketPrice', 'price', 'ticketValue', 'priceAmount', 'denomination', 'pricePoint', 'ticketCost'],
  bookSize: ['ticketsPerPack', 'ticketsPerBook', 'packSize', 'bookSize', 'ticketsPerPackCount', 'packQuantity', 'ticketCount', 'ticketsInPack', 'packTicketCount'],
}

function findGameArray(node, depth = 0) {
  if (Array.isArray(node)) return node.length && typeof node[0] === 'object' ? node : null
  if (!node || typeof node !== 'object' || depth > 3) return null
  for (const v of Object.values(node)) {
    const found = findGameArray(v, depth + 1)
    if (found) return found
  }
  return null
}

function pick(obj, names) {
  const lower = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]))
  for (const n of names) {
    const v = lower[n.toLowerCase()]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return null
}
const toNumber = (v) => {
  if (v == null) return null
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : null
}

function parseGameList(body) {
  const rows = findGameArray(body) || []
  return rows.map((r) => {
    const num = toNumber(pick(r, FIELD.gameNumber))
    return {
      gameNumber: num != null ? String(Math.trunc(num)).padStart(3, '0') : null,
      name: pick(r, FIELD.name) != null ? String(pick(r, FIELD.name)).trim() : null,
      ticketPrice: toNumber(pick(r, FIELD.ticketPrice)),
      bookSize: toNumber(pick(r, FIELD.bookSize)),
    }
  }).filter((g) => g.gameNumber)
}

// ── Settled packs ────────────────────────────────────────────────────────────
// GET /rs/instant/settled-packs/detail?weekEndDate=…&locationId=… — the
// portal's Settled Packs page. Response (verified 2026-12-05):
//   { count, rows: [{ settleDate, gameNumber, gameName, packNumber,
//                     pricePoint, packValue, commission, reason, … }] }
// Paged; the caller walks pages until `count` rows are collected.
const SETTLED_URL = `${BASE}/rs/instant/settled-packs/detail`
const SETTLED_PAGE_SIZE = 50

async function fetchSettledPage(session, weekEndDate, page) {
  const q = new URLSearchParams({
    weekEndDate, chainId: '0', locationId: String(session.locationId),
    orderBy: 'settleDate', sort: 'desc', page: String(page), pageSize: String(SETTLED_PAGE_SIZE),
  })
  const res = await portalGet(session, `${SETTLED_URL}?${q}`, 'instant.settledPacks', `${BASE}/app/instant/settled-packs`)
  const text = await res.text()
  if (looksBlocked(text)) {
    throw new LotteryError(`The lottery portal blocked the settlement request (HTTP ${res.status}, bot protection).`, 502, text.slice(0, 200))
  }
  let body
  try { body = JSON.parse(text) } catch {
    throw new LotteryError(`Settled packs: portal returned a non-JSON response (HTTP ${res.status})`, 502, text.slice(0, 200))
  }
  if (res.status === 401 || res.status === 403) {
    throw new LotteryError(body?.httpResponse?.description || `Lottery session rejected (HTTP ${res.status})`, 401)
  }
  if (!res.ok) throw new LotteryError(body?.httpResponse?.description || `Settled packs request failed (HTTP ${res.status})`, 502)
  return { count: Number(body.count) || 0, rows: Array.isArray(body.rows) ? body.rows : [] }
}

// All settled packs for one report week, every page.
async function fetchSettledPacks(session, weekEndDate) {
  const all = []
  let count = 0
  for (let page = 0; page < 40; page++) {
    const r = await fetchSettledPage(session, weekEndDate, page)
    count = r.count
    all.push(...r.rows)
    if (r.rows.length < SETTLED_PAGE_SIZE || all.length >= count) break
  }
  if (all.length < count) {
    throw new LotteryError(`Settled packs: portal reported ${count} books but only ${all.length} came back`, 502)
  }
  return all.map((r) => ({
    gameNumber: String(Math.trunc(Number(r.gameNumber))).padStart(3, '0'),
    packNumber: String(Math.trunc(Number(r.packNumber))).padStart(7, '0'),
    settleDate: String(r.settleDate || weekEndDate).slice(0, 10),
    gameName: String(r.gameName || '').trim(),
    pricePoint: Number(r.pricePoint) || 0,
    packValue: Number(r.packValue) || 0,
    commission: Number(r.commission) || 0,
    reason: String(r.reason || '').trim(),
  }))
}

// GET /rs/instant/inventory/detail — the portal's Inventory Detail page: a
// snapshot of every book currently at the store, one row per book with its
// CURRENT status. Response (verified 2026-12-24):
//   { count, rows: [{ gameConfig: { gameNumber, name, pricePoint, ticketsPerPack },
//                     packNumber, statusDate, daysInStatus,
//                     packStatus: { label } }] }
// Labels seen: ISSUED-NOTACTIVE (delivered, not activated), ACTIVATED
// (statusDate = activation day), INVOICED (activated and billed; statusDate =
// invoice day). Books leave the list some time after invoicing, so callers
// must store what they see. packStatusId=0 = all statuses.
const INVENTORY_URL = `${BASE}/rs/instant/inventory/detail`
const INVENTORY_PAGE_SIZE = 100

async function fetchInventoryPage(session, page) {
  const q = new URLSearchParams({
    chainId: '0', locationId: String(session.locationId), search: '', packStatusId: '0',
    orderBy: 'statusDate', sort: 'desc', page: String(page), pageSize: String(INVENTORY_PAGE_SIZE),
  })
  const res = await portalGet(session, `${INVENTORY_URL}?${q}`, 'instant.inventoryDetail', `${BASE}/app/instant/inventory-detail`)
  const text = await res.text()
  if (looksBlocked(text)) {
    throw new LotteryError(`The lottery portal blocked the inventory request (HTTP ${res.status}, bot protection).`, 502, text.slice(0, 200))
  }
  let body
  try { body = JSON.parse(text) } catch {
    throw new LotteryError(`Inventory: portal returned a non-JSON response (HTTP ${res.status})`, 502, text.slice(0, 200))
  }
  if (res.status === 401 || res.status === 403) {
    throw new LotteryError(body?.httpResponse?.description || `Lottery session rejected (HTTP ${res.status})`, 401)
  }
  if (!res.ok) throw new LotteryError(body?.httpResponse?.description || `Inventory request failed (HTTP ${res.status})`, 502)
  return { count: Number(body.count) || 0, rows: Array.isArray(body.rows) ? body.rows : [] }
}

// Every book in the store's portal inventory, all pages.
async function fetchInventory(session) {
  const all = []
  let count = 0
  for (let page = 0; page < 40; page++) {
    const r = await fetchInventoryPage(session, page)
    count = r.count
    all.push(...r.rows)
    if (r.rows.length < INVENTORY_PAGE_SIZE || all.length >= count) break
  }
  if (all.length < count) {
    throw new LotteryError(`Inventory: portal reported ${count} books but only ${all.length} came back`, 502)
  }
  return all
    .filter((r) => r?.gameConfig?.gameNumber != null && r.packNumber != null)
    .map((r) => ({
      gameNumber: String(Math.trunc(Number(r.gameConfig.gameNumber))).padStart(3, '0'),
      packNumber: String(Math.trunc(Number(r.packNumber))).padStart(7, '0'),
      gameName: String(r.gameConfig.name || '').trim(),
      status: String(r.packStatus?.label || '').trim().toUpperCase(),
      statusDate: String(r.statusDate || '').slice(0, 10),
    }))
}

// Unauthenticated reachability probe. A deliberately invalid login should
// come back as the portal's own JSON rejection; an HTML page instead means a
// bot-protection layer intercepted the request before it reached the
// application. This distinguishes "this server is blocked" from "these
// credentials are wrong" without using real credentials.
async function probeReachability() {
  const primed = await primeCookies()
  const csrf = cookieValue(primed, 'CSRF-Token')

  let res, text
  try {
    res = await fetch(AUTH_URL, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        'Content-Type': 'application/json',
        'Origin': BASE,
        'Referer': `${BASE}/app/login`,
        ...(primed ? { 'Cookie': primed } : {}),
        ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}),
      },
      body: JSON.stringify({ username: '__reachability_probe__', password: '__reachability_probe__' }),
      signal: AbortSignal.timeout(20000),
    })
    text = await res.text()
  } catch (e) {
    return { ok: false, error: `Could not reach the portal: ${e.message}` }
  }

  const primedNames = primed ? primed.split('; ').map((c) => c.split('=')[0]) : []

  if (looksBlocked(text)) {
    return {
      ok: false,
      status: res.status,
      error: `Blocked before reaching the application (HTTP ${res.status}, bot protection) — this server's IP is not permitted.`,
      detail: text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
    }
  }

  try {
    const body = JSON.parse(text)
    if (body?.httpResponse) return { ok: true, status: res.status, reachedApp: true, primedCookies: primedNames }
    return { ok: false, status: res.status, error: body?.error || 'Unexpected JSON from the portal', detail: text.slice(0, 200), primedCookies: primedNames }
  } catch {
    return { ok: false, status: res.status, error: `Non-JSON response (HTTP ${res.status})`, detail: text.slice(0, 200), primedCookies: primedNames }
  }
}

// Runs the whole chain once and reports what happened at each step, so a
// failure in production can be attributed without guesswork.
async function diagnose(prisma) {
  const steps = []

  const reach = await probeReachability()
  steps.push({ step: 'reachability', ...reach })
  // No point attempting a login the network will not deliver.
  if (!reach.ok) return { ok: false, steps }

  let session
  try {
    session = await getSession(prisma, { forceRefresh: true })
    steps.push({
      step: 'login',
      ok: true,
      locationId: session.locationId,
      expiresAt: session.expiresAt,
      // Names only — cookie values are session credentials.
      cookies: session.cookie.split('; ').map((c) => c.split('=')[0]),
    })
  } catch (e) {
    steps.push({ step: 'login', ok: false, error: e.message, detail: e.detail })
    return { ok: false, steps }
  }

  const endDate = latestWeekEnding()
  try {
    const weeks = await fetchInvoiceWeeks(session, endDate)
    steps.push({ step: 'invoice', ok: true, endDate, weeksReturned: weeks.length })
    return { ok: true, steps }
  } catch (e) {
    steps.push({ step: 'invoice', ok: false, endDate, error: e.message, detail: e.detail })
    return { ok: false, steps }
  }
}

module.exports = {
  fetchSettledPacks,
  fetchInventory,
  fetchInstantGames,
  parseGameList,
  login,
  getSession,
  diagnose,
  probeReachability,
  fetchInvoiceWeeks,
  parseInvoice,
  latestWeekEnding,
  weekEndingOnOrBefore,
  weekEndingsInRange,
  addDays,
  WEEK_COLUMNS,
  LotteryError,
}
