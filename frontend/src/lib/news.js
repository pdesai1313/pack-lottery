// Newspaper consignment accounting — the single source of every derived
// figure on the Newspapers page (sheet table, KPI cards, return slip).
//
//   Delivery Cost         = Units Received × Cost/Unit
//   Refund Credit         = (Return Count + Missing) × Cost/Unit
//   Net Distributor Owed  = Delivery Cost − Refund Credit
//   Total Sale            = Units Sold × Sale Price
//   Net Profit            = Total Sale − Net Distributor Owed
//
// EASY mode:  Units Sold = Received − Returns; Missing = 0.
// AUDIT mode: Units Sold = POS sold; Missing = Received − Returns − POS sold.
//             Missing copies are credited like returns (business rule agreed
//             2026-11-28). A negative remainder means more copies were counted
//             than delivered — flagged as an over-count, credited as zero.
//
// A line is PENDING until its end-of-day figures are in (returns, plus POS
// sold in AUDIT). Pending lines carry delivery cost only; sale, credit and
// profit stay null so a morning sheet never reads as a sell-out.

const r2 = (n) => Math.round(n * 100) / 100

export function computeLine(line, mode) {
  const received = line.unitsReceived || 0
  const cost = line.costPerUnit || 0
  const price = line.salePrice || 0
  const deliveryCost = r2(received * cost)
  const audit = mode === 'AUDIT'
  const pending = line.returnCount == null || (audit && line.posUnitsSold == null)

  if (pending) {
    return { received, deliveryCost, pending: true, returns: line.returnCount, sold: null, missing: null, overCount: false, refund: null, netPayable: null, totalSale: null, profit: null }
  }

  const returns = line.returnCount
  let sold, missing = 0, overCount = false
  if (audit) {
    sold = line.posUnitsSold
    const remainder = received - returns - sold
    overCount = remainder < 0
    missing = Math.max(remainder, 0)
  } else {
    sold = received - returns
  }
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
