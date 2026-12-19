// Newspaper consignment accounting — the single source of every derived
// figure on the Newspapers page (sheet table, KPI cards, return slip).
//
//   Units Sold            = Received − Returns − Missing      (automatic)
//   Delivery Cost         = Units Received × Cost/Unit
//   Refund Credit         = (Return Count + Missing) × Cost/Unit
//   Net Distributor Owed  = Delivery Cost − Refund Credit
//   Total Sale            = Units Sold × Sale Price
//   Net Profit            = Total Sale − Net Distributor Owed
//
// Missing is entered by the clerk — copies delivered short, lost or damaged —
// and credited like returns (business rules agreed 2026-11-28). Net effect:
// profit = sold × (price − cost).
//
// A line is PENDING until its end-of-day return count is in. Pending lines
// carry delivery cost only; sale, credit and profit stay null so a morning
// sheet never reads as a sell-out.

const r2 = (n) => Math.round(n * 100) / 100

// Lines saved under the retired POS-audit mode have no missingCount; derive it
// from their POS figure so old sheets keep their numbers.
export function missingOf(line, mode) {
  if (line.missingCount != null) return line.missingCount
  if (mode === 'AUDIT' && line.returnCount != null && line.posUnitsSold != null) {
    return Math.max(0, (line.unitsReceived || 0) - line.returnCount - line.posUnitsSold)
  }
  return 0
}

export function computeLine(line, mode) {
  const received = line.unitsReceived || 0
  const cost = line.costPerUnit || 0
  const price = line.salePrice || 0
  const deliveryCost = r2(received * cost)
  const missing = missingOf(line, mode)

  if (line.returnCount == null) {
    return { received, deliveryCost, pending: true, returns: null, sold: null, missing, overCount: false, refund: null, netPayable: null, totalSale: null, profit: null }
  }

  const returns = line.returnCount
  const overCount = returns + missing > received
  const sold = Math.max(0, received - returns - missing)
  const refund = r2((returns + missing) * cost)
  const netPayable = r2(deliveryCost - refund)
  const totalSale = r2(sold * price)
  const profit = r2(totalSale - netPayable)
  return { received, deliveryCost, pending: false, returns, sold, missing, overCount, refund, netPayable, totalSale, profit }
}

// days: [{ mode, lines: [line with publication + distributor] }]
export function summarize(days) {
  const t = {
    received: 0, receivedComplete: 0, sold: 0, returns: 0, missing: 0,
    deliveryCost: 0, refund: 0, netPayable: 0, totalSale: 0, profit: 0,
    lines: 0, pending: 0, overCounts: 0, byDistributor: {},
  }
  for (const day of days) {
    for (const line of day.lines) {
      const c = computeLine(line, day.mode)
      t.lines += 1
      t.received += c.received
      t.deliveryCost += c.deliveryCost
      if (c.pending) { t.pending += 1; continue }
      t.receivedComplete += c.received
      t.sold += c.sold
      t.returns += c.returns
      t.missing += c.missing
      t.refund += c.refund
      t.netPayable += c.netPayable
      t.totalSale += c.totalSale
      t.profit += c.profit
      if (c.overCount) t.overCounts += 1
      const name = distributorOf(line)
      const d = (t.byDistributor[name] ||= { name, netPayable: 0, refund: 0, returns: 0, missing: 0 })
      d.netPayable += c.netPayable
      d.refund += c.refund
      d.returns += c.returns
      d.missing += c.missing
    }
  }
  for (const k of ['deliveryCost', 'refund', 'netPayable', 'totalSale', 'profit']) t[k] = r2(t[k])
  t.sellThrough  = t.receivedComplete > 0 ? t.sold / t.receivedComplete : null
  t.returnRate   = t.receivedComplete > 0 ? t.returns / t.receivedComplete : null
  t.margin       = t.totalSale > 0 ? t.profit / t.totalSale : null
  t.profitPerCopy = t.sold > 0 ? t.profit / t.sold : null
  t.distributors = Object.values(t.byDistributor)
    .map((d) => ({ ...d, netPayable: r2(d.netPayable), refund: r2(d.refund) }))
    .sort((a, b) => b.netPayable - a.netPayable)
  return t
}

// The line's snapshot wins; fall back to the publication's current value for
// template lines that have not been saved yet.
export function distributorOf(line) {
  return (line.distributor || line.publication?.distributor || '').trim() || 'Unassigned'
}

// Return Bundle Credit Slip: completed lines with copies to credit, grouped
// by distributor.
export function returnSlip(day) {
  const groups = {}
  for (const line of day.lines) {
    const c = computeLine(line, day.mode)
    if (c.pending || (c.returns + c.missing) === 0) continue
    const name = distributorOf(line)
    const g = (groups[name] ||= { name, rows: [], returns: 0, missing: 0, credit: 0 })
    g.rows.push({ title: line.publication.name, returns: c.returns, missing: c.missing, cost: line.costPerUnit, credit: c.refund })
    g.returns += c.returns
    g.missing += c.missing
    g.credit = r2(g.credit + c.refund)
  }
  return Object.values(groups).sort((a, b) => a.name.localeCompare(b.name))
}

// ── Standing schedule & distributor billing weeks ────────────────────────────

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const dowOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay()
export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// What the schedule says arrives on a date ({ units, weekend } or null).
// Mirrors scheduledSlot in backend/src/routes/news.js. A paper whose week was
// never set up (days null) has no expected deliveries here.
export function scheduledSlot(pub, date) {
  if (!Array.isArray(pub.days)) return null
  const d = pub.days[dowOf(date)]
  return d && d.units > 0 ? { units: d.units, weekend: !!d.weekend } : null
}

// The billing week containing `date` for a distributor whose week starts on
// weekday `weekStart`, and the day it is paid (payDay null = day after).
export function cycleFor(date, weekStart = 1) {
  const from = addDays(date, -((dowOf(date) - weekStart + 7) % 7))
  return { from, to: addDays(from, 6) }
}
export function payDateFor(to, payDay) {
  if (payDay == null) return addDays(to, 1)
  return addDays(to, ((payDay - dowOf(to) + 7) % 7) || 7)
}

// One distributor's bill for one billing week.
//   Owed = Delivery cost (every copy received) − Credit (returns + missing)
// Lines still waiting on returns count their delivery cost with no credit yet,
// so "owed" is an upper bound until every return is in.
// `since`: first day this distributor has anything on a sheet — earlier days
// are before the store started using the module and are never flagged.
export function billFor(distributor, cycle, days, pubs, today, since = cycle.from) {
  const rows = []
  let deliveryCost = 0, credit = 0, copies = 0, returns = 0, missing = 0, pendingLines = 0
  const notEntered = []
  for (let date = cycle.from; date <= cycle.to; date = addDays(date, 1)) {
    const day = days.find((d) => d.date === date)
    const lines = (day?.lines || []).filter((l) => distributorOf(l) === distributor)
    for (const l of lines) {
      const c = computeLine(l, day.mode)
      if (!c.received && c.pending) continue
      deliveryCost += c.deliveryCost
      copies += c.received
      if (c.pending) pendingLines += 1
      else { credit += c.refund; returns += c.returns; missing += c.missing }
      rows.push({ date, title: l.publication?.name || '', weekend: !!l.weekend, received: c.received, cost: l.costPerUnit,
        deliveryCost: c.deliveryCost, returns: c.returns, missing: c.missing, credit: c.refund, pending: c.pending })
    }
    // Scheduled deliveries for this distributor with nothing on the sheet.
    if (date <= today && date >= since) {
      const onSheet = new Set(lines.map((l) => l.publicationId))
      const due = pubs.filter((p) => p.active && (p.distributor || '').trim() === distributor && scheduledSlot(p, date) && !onSheet.has(p.id))
      if (due.length) notEntered.push({ date, titles: due.map((p) => p.name) })
    }
  }
  deliveryCost = r2(deliveryCost)
  credit = r2(credit)
  return {
    distributor, ...cycle, rows, copies, returns, missing, pendingLines, notEntered,
    deliveryCost, credit, owed: r2(deliveryCost - credit),
    open: today <= cycle.to,
  }
}
