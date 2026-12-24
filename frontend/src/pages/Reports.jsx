import { Fragment, useState, useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { ChevronRight, ArrowDownUp, Search, AlertTriangle, BookOpen, CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react'
import { getReport } from '../api/reports'
import { syncPortalInventory } from '../api/settlements'
import BankDeposits from '../components/BankDeposits'
import InstantSettlement from '../components/InstantSettlement'
import useSettlementSync from '../hooks/useSettlementSync'
import { useAuth } from '../context/AuthContext'
import DayDate from '../components/DayDate'
import ShiftNameBadge from '../components/ShiftNameBadge'

// Negative amounts read "-$66.00", never "$-66.00".
function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
function fmtSigned(n) {
  if (n == null) return '—'
  if (Math.abs(n) < 0.005) return '+$0.00'
  return n > 0 ? `+${fmt(n)}` : fmt(n)
}
function pct(part, whole) { return whole > 0 ? (part / whole) * 100 : 0 }

// A day/shift is Short, Over or Exact by its Overall variance (Actual COH −
// Expected COH). Null means no reconciliation was entered — none of the three.
const EPS = 0.005
const isShort = (v) => v != null && v < -EPS
const isOver  = (v) => v != null && v > EPS
const isExact = (v) => v != null && Math.abs(v) <= EPS

function today() { return new Date().toISOString().split('T')[0] }

function exportCsv(data, from, to) {
  const cols = [
    'Date', 'Shift', 'Units',
    'Instant Sale', 'Online Sale', 'Total Sale',
    'ATM', 'Online Cash', 'Instant Cash', 'Total Cash',
    'Expected COH', 'Actual COH', 'Overall Total',
  ]
  const cell = (v) => (v == null ? '' : String(v).includes(',') ? `"${v}"` : v)
  const money = (v) => (v == null ? '' : Number(v).toFixed(2))
  const rows = [cols.join(',')]

  for (const day of data.byDay) {
    for (const shift of day.shifts) {
      rows.push([
        cell(day.date),
        cell(shift.shiftTag),
        cell(shift.units),
        money(shift.instantSale),
        money(shift.onlineSale),
        money(shift.totalSale),
        money(shift.atm),
        money(shift.onlineCash),
        money(shift.instantCash),
        money(shift.totalCash),
        money(shift.expectedCOH),
        money(shift.actualCOH),
        money(shift.overallTotal),
      ].join(','))
    }
  }

  // Summary totals row
  const s = data.summary
  rows.push([
    'TOTAL', '', cell(s.totalUnits),
    money(s.instantSale), money(s.onlineSale), money(s.totalSale),
    money(s.atm), money(s.onlineCash), money(s.instantCash), money(s.totalCash),
    money(s.expectedCOH), money(s.actualCOH), money(s.overallTotal),
  ].join(','))

  const blob = new Blob([rows.join('\n')], { type: 'text/csv' })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a')
  a.href     = url
  a.download = `report-${from}-to-${to}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function getPeriodDates(period) {
  const t = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (period === 'today') return { from: today(), to: today() }
  if (period === 'week') {
    const sunday = new Date(t)
    sunday.setDate(t.getDate() - t.getDay()) // rewind to Sunday
    const saturday = new Date(sunday)
    saturday.setDate(sunday.getDate() + 6)   // forward to Saturday
    return { from: iso(sunday), to: iso(saturday) }
  }
  if (period === 'last_week') {
    const lastSunday = new Date(t)
    lastSunday.setDate(t.getDate() - t.getDay() - 7)
    const lastSaturday = new Date(lastSunday)
    lastSaturday.setDate(lastSunday.getDate() + 6)
    return { from: iso(lastSunday), to: iso(lastSaturday) }
  }
  if (period === 'month') return { from: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-01`, to: today() }
  if (period === 'year')  return { from: `${t.getFullYear()}-01-01`, to: today() }
  return null
}

// ── Shared visual pieces ──────────────────────────────────────────────────────

function denomTheme(value) {
  if (value >= 50)  return { pill: 'bg-amber-100 text-amber-900 border-amber-300',       bar: 'bg-amber-500' }
  if (value === 30) return { pill: 'bg-violet-100 text-violet-900 border-violet-300',    bar: 'bg-violet-500' }
  if (value === 20) return { pill: 'bg-emerald-100 text-emerald-900 border-emerald-300', bar: 'bg-emerald-500' }
  if (value === 10) return { pill: 'bg-sky-100 text-sky-900 border-sky-300',             bar: 'bg-sky-500' }
  if (value === 5)  return { pill: 'bg-orange-100 text-orange-900 border-orange-300',    bar: 'bg-orange-500' }
  return { pill: 'bg-slate-100 text-slate-800 border-slate-300', bar: 'bg-slate-400' }
}

function DenomPill({ value }) {
  if (value == null) return <span className="text-slate-300 font-bold">—</span>
  return (
    <span className={`inline-flex items-center justify-center min-w-[46px] px-2 py-0.5 rounded-lg text-xs font-extrabold border tabular-nums ${denomTheme(value).pill}`}>
      ${Number(value).toFixed(0)}
    </span>
  )
}

function VariancePill({ value, size = 'sm' }) {
  if (value == null) return <span className="text-slate-300 font-bold">—</span>
  const cls = isShort(value) ? 'bg-rose-100 text-rose-700 border-rose-200'
    : isOver(value)          ? 'bg-amber-100 text-amber-800 border-amber-200'
    : 'bg-emerald-100 text-emerald-700 border-emerald-200'
  const sz = size === 'lg' ? 'px-2.5 py-1 text-sm' : 'px-2 py-0.5 text-xs'
  return <span className={`inline-flex items-center rounded-lg border font-extrabold tabular-nums whitespace-nowrap ${sz} ${cls}`}>{fmtSigned(value)}</span>
}

function statusAccent(value) {
  return isShort(value) ? 'border-l-rose-500'
    : isOver(value)     ? 'border-l-amber-400'
    : isExact(value)    ? 'border-l-emerald-500'
    : 'border-l-transparent'
}

function SplitBar({ a, b, aCls, bCls }) {
  const total = (a || 0) + (b || 0)
  const pa = total > 0 ? ((a || 0) / total) * 100 : 0
  return (
    <div className="flex h-2 w-full rounded-full overflow-hidden bg-slate-100">
      <div className={aCls} style={{ width: `${pa}%` }} />
      <div className={bCls} style={{ width: `${total > 0 ? 100 - pa : 0}%` }} />
    </div>
  )
}

function SubMetric({ dot, label, value, sub }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
        <span className={`w-2 h-2 rounded-full ${dot}`} />{label}
      </p>
      <p className="text-sm font-extrabold text-slate-900 tabular-nums mt-0.5">{value}</p>
      {sub && <p className="text-[11px] font-semibold text-slate-400 tabular-nums">{sub}</p>}
    </div>
  )
}

function KpiCard({ accent, label, badge, children }) {
  return (
    <div className="h-full flex flex-col bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
      <div className={`h-1.5 w-full ${accent}`} />
      <div className="flex-1 flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">{label}</p>
          {badge}
        </div>
        {children}
      </div>
    </div>
  )
}

const Badge = ({ cls, children }) => (
  <span className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full tabular-nums whitespace-nowrap ${cls}`}>{children}</span>
)

// ── Activated books ───────────────────────────────────────────────────────────
// New books opened during a shift, as detected from scanned barcodes. The bin
// check compares the book's own price/size (from its barcode) with the bin's
// setup — information only; shift math always uses the bin's setup.

// Portal check: each activated book is looked up in the lottery portal's
// inventory (stored on every check, matched on game + book number). The
// server decides the state; see backend lib/portalInventory.js.
const mmdd = (d) => (d ? d.slice(5).replace('-', '/') : '')
const daysOffText = (n) => (!n ? '' : `${Math.abs(n)} day${Math.abs(n) !== 1 ? 's' : ''} ${n < 0 ? 'earlier' : 'later'}`)
const NEEDS_LOOK = new Set(['not_activated', 'missing'])

function PortalCell({ p, graceDays }) {
  if (!p) return <span className="text-xs font-bold text-slate-300" title="The portal hasn't been checked yet">—</span>
  const pill = (cls, Icon, label, title) => (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${cls}`} title={title}>
      {Icon && <Icon size={11} strokeWidth={2.5} />}{label}
    </span>
  )
  const sub = (text, cls = 'text-slate-500') => text && <p className={`text-[10px] font-semibold mt-0.5 ${cls}`}>{text}</p>
  if (p.state === 'confirmed') {
    const when = p.portalDate
      ? `Activated ${mmdd(p.portalDate)}${p.daysOff ? ` · ${daysOffText(p.daysOff)}` : ''}`
      : p.settled ? 'Settled' : p.status === 'INVOICED' ? 'Invoiced' : ''
    return (
      <div>
        {pill('bg-emerald-100 text-emerald-800 border-emerald-200', CheckCircle2, 'In portal', 'The lottery portal shows this book as activated at this store')}
        {sub(when, p.daysOff ? 'text-amber-700' : 'text-slate-500')}
      </div>
    )
  }
  if (p.state === 'likely') {
    return (
      <div>
        {pill('bg-emerald-50 text-emerald-800 border-emerald-200', CheckCircle2, `Likely book ${p.bookNumber}`,
          'No book number was recorded for this sale. The portal activated this book of the same game around the same day, and no other entry here claims it.')}
        {sub(`Activated ${mmdd(p.portalDate)}${p.daysOff ? ` · ${daysOffText(p.daysOff)}` : ''}`)}
      </div>
    )
  }
  if (p.state === 'waiting') {
    return (
      <div>
        {pill('bg-slate-100 text-slate-600 border-slate-200', Clock, 'Waiting for portal',
          `The portal can take a few days to show an activation. This turns red if it still isn't there ${graceDays} days after the shift.`)}
        {sub(p.status === 'ISSUED-NOTACTIVE' ? 'Portal: delivered, not activated yet' : '')}
      </div>
    )
  }
  if (p.state === 'not_activated') {
    return (
      <div>
        {pill('bg-rose-100 text-rose-700 border-rose-200', XCircle, 'Not activated',
          'The portal lists this book as delivered but NOT activated. Tickets from an unactivated book can’t be paid out — activate it at the terminal.')}
        {sub(`Portal: ${p.status?.toLowerCase().replace('issued-notactive', 'delivered, not activated') || '—'}`, 'text-rose-600')}
      </div>
    )
  }
  if (p.state === 'missing') {
    return (
      <div>
        {pill('bg-rose-100 text-rose-700 border-rose-200', XCircle, 'Not in portal',
          p.noBookNumber
            ? 'No book number was recorded, and the portal shows no book of this game activated around this day.'
            : 'The portal has never listed this book for this store. Check the scanned book number, and whether it was activated at the terminal.')}
      </div>
    )
  }
  return <span className="text-xs font-bold text-slate-300" title="Recorded without a game number, so it can't be checked">—</span>
}

function PortalBar({ rows, portal }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  // Quiet check on open (throttled server-side); refresh only if it ran.
  useEffect(() => {
    let cancelled = false
    syncPortalInventory(false)
      .then((r) => { if (!cancelled && r && !r.skipped) qc.invalidateQueries({ queryKey: ['reports'] }) })
      .catch(() => {}) // portal unavailable — show what was stored
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const counts = rows.reduce((m, r) => { if (r.portal) m[r.portal.state] = (m[r.portal.state] || 0) + 1; return m }, {})
  const ok = (counts.confirmed || 0) + (counts.likely || 0)
  const bad = (counts.not_activated || 0) + (counts.missing || 0)
  const check = () => {
    setChecking(true); setError('')
    syncPortalInventory(true)
      .then(() => qc.invalidateQueries({ queryKey: ['reports'] }))
      .catch((e) => setError(e.response?.data?.error || 'Couldn’t reach the lottery portal'))
      .finally(() => setChecking(false))
  }
  const checkedAt = portal?.lastSyncAt
    ? new Date(portal.lastSyncAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2 border-b border-slate-100 bg-slate-50/60">
      <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold">
        <span className="text-slate-500 uppercase tracking-wider font-extrabold">Lottery portal</span>
        {!portal ? (
          <span className="text-slate-500">Not checked yet</span>
        ) : (
          <>
            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 tabular-nums">{ok} confirmed</span>
            {counts.waiting > 0 && <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 tabular-nums">{counts.waiting} waiting</span>}
            {bad > 0 && <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 tabular-nums">{bad} need{bad === 1 ? 's' : ''} a look</span>}
            {portal.portalOnly?.length > 0 && <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 tabular-nums">{portal.portalOnly.length} only in portal</span>}
          </>
        )}
      </div>
      <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-500">
        {error && <span className="text-rose-600 font-bold">{error}</span>}
        {checkedAt && <span>Checked {checkedAt}</span>}
        {can('reports.activated') && (
          <button onClick={check} disabled={checking}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 font-extrabold hover:bg-slate-50 disabled:opacity-60">
            <RefreshCw size={11} strokeWidth={2.5} className={checking ? 'animate-spin' : ''} /> {checking ? 'Checking…' : 'Check portal'}
          </button>
        )}
      </div>
    </div>
  )
}

function PortalOnly({ books }) {
  if (!books?.length) return null
  return (
    <div className="border-t border-slate-200">
      <div className="px-4 py-2.5 bg-amber-50/60">
        <p className="text-xs font-extrabold text-amber-900">Activated in the portal, not in our scans ({books.length})</p>
        <p className="text-[11px] font-semibold text-amber-800/80">
          Usually a ticket number typed by hand instead of scanned, or a book activated but not yet put in a bin.
        </p>
      </div>
      <table className="w-full text-sm">
        <tbody>
          {books.map((b) => (
            <tr key={b.gameNumber + b.bookNumber} className="border-t border-slate-100">
              <td className="px-3 py-2 text-xs font-extrabold text-slate-900 border-l-4 border-l-amber-400 w-40"><DayDate date={b.activatedDate} /></td>
              <td className="px-3 py-2">
                <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-xs font-extrabold tabular-nums">{b.gameNumber}</span>
                <span className="ml-2 text-[11px] font-semibold text-slate-600">{b.gameName}</span>
              </td>
              <td className="px-3 py-2 text-xs font-bold text-slate-700 tabular-nums tracking-wide">{b.bookNumber}</td>
              <td className="px-3 py-2 text-[11px] font-bold text-slate-500">{b.status === 'INVOICED' ? 'Invoiced' : 'Activated'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ActivatedBooks({ rows, portal }) {
  const [onlyProblems, setOnlyProblems] = useState(false)
  const [onlyMismatch, setOnlyMismatch] = useState(false)
  const [settleFilter, setSettleFilter] = useState('all') // all | settled | open
  const [showAll, setShowAll] = useState(false)
  const [groupByDate, setGroupByDate] = useState(true)
  const settledCount = rows.filter((r) => r.settlement).length
  const mismatches = rows.filter((r) => r.matchesBin === false).length
  const portalProblems = rows.filter((r) => NEEDS_LOOK.has(r.portal?.state)).length
  const soldWhole = rows.filter((r) => r.soldWhole).length
  const totalValue = rows.reduce((t, r) => t + r.bookValue, 0)
  const visible = rows
    .filter((r) => !onlyMismatch || r.matchesBin === false)
    .filter((r) => !onlyProblems || NEEDS_LOOK.has(r.portal?.state))
    .filter((r) => settleFilter === 'all' || (settleFilter === 'settled' ? r.settlement : !r.settlement))
  const shown = showAll ? visible : visible.slice(0, 10)
  // Day headers summarise the whole day in the current filter, even when only
  // part of it fits in the first 10 rows.
  const dayTotals = visible.reduce((m, r) => {
    const t = m.get(r.date) || { count: 0, value: 0 }
    m.set(r.date, { count: t.count + 1, value: t.value + r.bookValue })
    return m
  }, new Map())
  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden mb-5">
      <div className="flex items-start justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 p-1.5 rounded-lg bg-indigo-50 text-indigo-600"><BookOpen size={16} strokeWidth={2.5} /></span>
          <div>
            <p className="text-sm font-extrabold text-slate-900">Activated Books</p>
            <p className="text-[11px] font-semibold text-slate-500">New books opened in a bin (from the scanned barcode), plus whole books sold over the counter</p>
          </div>
        </div>
        {rows.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-extrabold text-indigo-800 tabular-nums">
              {rows.length} book{rows.length !== 1 ? 's' : ''}{soldWhole ? ` (${soldWhole} sold whole)` : ''} · {fmt(totalValue)} value
            </span>
            <div className="flex gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200/90 text-[11px]">
              {[['all', 'All'], ['settled', `Settled ${settledCount}`], ['open', `Not settled ${rows.length - settledCount}`]].map(([k, l]) => (
                <button key={k} onClick={() => setSettleFilter(k)}
                  className={`px-2.5 py-1 rounded-md tabular-nums ${settleFilter === k ? (k === 'settled' ? 'bg-teal-600 text-white font-extrabold' : 'bg-white text-slate-900 font-extrabold shadow-sm') : 'text-slate-600 font-bold hover:bg-white/60'}`}>
                  {l}
                </button>
              ))}
            </div>
            <button
              onClick={() => setGroupByDate((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border text-xs font-extrabold transition-colors ${
                groupByDate ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
              title="Group books under a header for each day"
            >
              Group by date
            </button>
            {portalProblems > 0 && (
              <button
                onClick={() => setOnlyProblems((v) => !v)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums transition-colors ${
                  onlyProblems ? 'bg-rose-600 border-rose-600 text-white' : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                }`}
                title={onlyProblems ? 'Show all activated books' : 'Show only books the portal hasn’t confirmed'}
              >
                <XCircle size={12} strokeWidth={2.5} />
                {portalProblems} not confirmed in portal{onlyProblems ? ' ✕' : ''}
              </button>
            )}
            {mismatches > 0 && (
              <button
                onClick={() => setOnlyMismatch((v) => !v)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums transition-colors ${
                  onlyMismatch ? 'bg-amber-500 border-amber-500 text-white' : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                }`}
                title={onlyMismatch ? 'Show all activated books' : 'Show only books that don’t match their bin'}
              >
                <AlertTriangle size={12} strokeWidth={2.5} />
                {mismatches === 1 ? '1 doesn’t match its bin' : `${mismatches} don’t match their bin`}{onlyMismatch ? ' ✕' : ''}
              </button>
            )}
          </div>
        )}
      </div>

      <PortalBar rows={rows} portal={portal} />

      {rows.length === 0 ? (
        <div className="px-6 py-10 text-center">
          <p className="text-sm font-extrabold text-slate-700">No books activated in this period</p>
          <p className="text-xs font-semibold text-slate-500 mt-1 max-w-md mx-auto">
            When a clerk scans the barcode of a newly opened book during a shift, it appears here once the shift is committed.
            Ticket numbers typed by hand aren’t counted.
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                <tr>
                  <th className={`${th} text-left border-l-4 border-l-transparent`}>{groupByDate ? 'Shift' : 'Date'}</th>
                  {!groupByDate && <th className={`${th} text-left`}>Shift</th>}
                  <th className={`${th} text-left`}>Bin</th>
                  <th className={`${th} text-left`}>Game</th>
                  <th className={`${th} text-left`}>Book #</th>
                  <th className={`${th} text-center`}>Price</th>
                  <th className={`${th} text-right`}>Book size</th>
                  <th className={`${th} text-right`}>Book value</th>
                  <th className={`${th} text-left`}>Settlement</th>
                  <th className={`${th} text-left`}>Portal</th>
                  <th className={`${th} text-left`}>Bin check</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <Fragment key={`${r.shiftId}-${r.bin || 'sold'}-${i}`}>
                  {groupByDate && (i === 0 || shown[i - 1].date !== r.date) && (
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <td colSpan={10} className="px-3 py-2 border-l-4 border-l-indigo-400">
                        <div className="flex items-center justify-between gap-3">
                          <DayDate date={r.date} className="text-xs font-extrabold text-slate-900" />
                          <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                            {dayTotals.get(r.date).count} book{dayTotals.get(r.date).count !== 1 ? 's' : ''} · <span className="font-extrabold text-slate-800">{fmt(dayTotals.get(r.date).value)}</span>
                          </span>
                        </div>
                      </td>
                    </tr>
                  )}
                  <tr className={`border-b border-slate-100 ${
                    r.matchesBin === false ? 'bg-amber-50/40' : r.settlement ? 'bg-teal-50/70 hover:bg-teal-50' : 'hover:bg-slate-50/60'
                  }`}>
                    <td className={`px-3 py-2.5 text-xs font-extrabold text-slate-900 tabular-nums whitespace-nowrap border-l-4 ${
                      r.matchesBin === false ? 'border-l-amber-400' : r.settlement ? 'border-l-teal-500' : r.matchesBin ? 'border-l-emerald-500' : 'border-l-transparent'
                    }`}>{groupByDate ? <ShiftNameBadge tag={r.shiftTag} /> : <DayDate date={r.date} />}</td>
                    {!groupByDate && <td className="px-3 py-2.5 whitespace-nowrap"><ShiftNameBadge tag={r.shiftTag} /></td>}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {r.soldWhole ? (
                        <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-extrabold" title="Whole book sold over the counter — never put in a bin">
                          Sold whole
                        </span>
                      ) : (
                        <p className="text-xs font-extrabold text-slate-900">{r.bin}</p>
                      )}
                      {r.binLabel && <p className="text-[10px] font-semibold text-slate-400">{r.soldWhole ? `recorded via ${r.bin}` : r.binLabel}</p>}
                      {r.replacedDummy && (
                        <span className="inline-block mt-0.5 px-1.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-extrabold" title="This real book replaced an empty-bin dummy">
                          Replaced dummy
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.gameNumber
                        ? <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-xs font-extrabold tabular-nums">{r.gameNumber}</span>
                        : <span className="text-xs font-bold text-slate-300">—</span>}
                      {r.gameName && <p className="text-[11px] font-semibold text-slate-600 mt-0.5 max-w-[180px] truncate" title={r.gameName}>{r.gameName}</p>}
                    </td>
                    <td className="px-3 py-2.5 text-xs font-bold text-slate-700 tabular-nums tracking-wide">{r.bookNumber || <span className="text-slate-300">—</span>}</td>
                    <td className="px-3 py-2.5 text-center"><DenomPill value={r.ticketPrice} /></td>
                    <td className="px-3 py-2.5 text-xs text-right font-semibold text-slate-600 tabular-nums">{r.bookSize}</td>
                    <td className="px-3 py-2.5 text-xs text-right font-extrabold text-slate-900 tabular-nums">{fmt(r.bookValue)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {r.settlement ? (
                        <div title={`${r.settlement.reason}\nPack value ${fmt(r.settlement.packValue)} · commission ${fmt(r.settlement.commission)}`}>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-200 text-[11px] font-extrabold">
                            <CheckCircle2 size={11} strokeWidth={2.5} /> Settled {r.settlement.settleDate.slice(5).replace('-', '/')}
                          </span>
                          <p className="text-[10px] font-semibold text-teal-700/80 mt-0.5">{r.settlement.reason} · {fmt(r.settlement.commission)} comm.</p>
                        </div>
                      ) : r.bookNumber ? (
                        <span className="text-[11px] font-bold text-slate-400" title="Settlements are published every Sunday">Not yet</span>
                      ) : (
                        <span className="text-xs font-bold text-slate-300" title="No book number recorded, so it can't be matched">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap"><PortalCell p={r.portal} graceDays={portal?.graceDays} /></td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {r.matchesBin === true ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
                          <CheckCircle2 size={11} strokeWidth={2.5} /> Matches bin
                        </span>
                      ) : r.matchesBin === false ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-extrabold"
                          title="The book's price or size differs from this bin's setup. Shift totals use the bin's setup — check the bin on the Packs page.">
                          <AlertTriangle size={11} strokeWidth={2.5} />
                          Bin is ${Number(r.binPrice).toFixed(0)} × {r.binSize}
                        </span>
                      ) : (
                        <span className="text-xs font-bold text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length > 10 && (
            <div className="px-4 py-2.5 border-t border-slate-100 text-center">
              <button onClick={() => setShowAll((v) => !v)} className="text-xs font-bold text-blue-700 hover:text-blue-900">
                {showAll ? 'Show fewer' : `Show all ${visible.length}`}
              </button>
            </div>
          )}
        </>
      )}
      <PortalOnly books={portal?.portalOnly} />
    </div>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

const DAY_FILTERS = [
  { key: 'all',       label: 'All' },
  { key: 'short',     label: 'Shortages' },
  { key: 'over',      label: 'Overages' },
  { key: 'multi',     label: 'Multi-Shift' },
]

export default function Reports() {
  const [period, setPeriod] = useState('week')
  // Tab lives in the URL (/reports?tab=activated) so it survives reloads and links.
  const [params, setParams] = useSearchParams()
  const { can } = useAuth()
  // Tabs the user may open, in display order; the first one is the default.
  const allowedTabs = ['sales', 'activated', 'settlement', 'deposits'].filter((t) => can(`reports.${t}`))
  const requested = params.get('tab')
  const tab = allowedTabs.includes(requested) ? requested : (allowedTabs[0] || 'sales')
  useSettlementSync([['reports'], ['settlements']])
  const standalone = tab === 'deposits' || tab === 'settlement' // tabs with their own period controls
  const setTab = (t) => setParams(t === 'sales' ? {} : { tab: t }, { replace: true })
  const [expanded, setExpanded] = useState({})
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [dayPage, setDayPage] = useState(1)
  const [pageSize, setPageSize] = useState(7)          // 7 | 14 | 'all'
  const [dayFilter, setDayFilter] = useState('all')    // all | short | over | multi | exact
  const [daySearch, setDaySearch] = useState('')
  const [newestFirst, setNewestFirst] = useState(true)
  const [showAtm, setShowAtm] = useState(null)         // null = decide from data
  const [openTiers, setOpenTiers] = useState({})
  const [mixView, setMixView] = useState('price')      // price | game | top
  const [mixMetric, setMixMetric] = useState('amount') // amount | units
  const [allGames, setAllGames] = useState(false)

  useEffect(() => { setDayPage(1) }, [period, customFrom, customTo, pageSize, dayFilter, daySearch, newestFirst])

  const dates = period === 'custom'
    ? (customFrom && customTo ? { from: customFrom, to: customTo } : null)
    : getPeriodDates(period)

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['reports', dates?.from, dates?.to],
    queryFn: () => getReport(dates.from, dates.to),
    enabled: !!dates && (can('reports.sales') || can('reports.activated')),
  })

  const s = data?.summary
  const byDay = data?.byDay || []
  const periods = [
    { key: 'today',     label: 'Today' },
    { key: 'week',      label: 'This Week' },
    { key: 'last_week', label: 'Last Week' },
    { key: 'month',     label: 'This Month' },
    { key: 'year',      label: 'This Year' },
    { key: 'custom',    label: 'Custom' },
  ]

  // ── Derived audit figures ───────────────────────────────────────────────
  const audit = useMemo(() => {
    const reconDays = byDay.filter((d) => d.overallTotal != null)
    const cohDays = byDay.filter((d) => d.actualCOH != null)
    const worst = reconDays.reduce((w, d) => (isShort(d.overallTotal) && (!w || d.overallTotal < w.overallTotal) ? d : w), null)
    return {
      shortDays: reconDays.filter((d) => isShort(d.overallTotal)).length,
      overDays:  reconDays.filter((d) => isOver(d.overallTotal)).length,
      exactDays: reconDays.filter((d) => isExact(d.overallTotal)).length,
      avgDailyCoh: cohDays.length ? cohDays.reduce((t, d) => t + d.actualCOH, 0) / cohDays.length : null,
      worst,
    }
  }, [byDay])

  // ── Daily table pipeline: filter → search → sort → paginate ──────────────
  const filteredDays = useMemo(() => {
    const q = daySearch.trim().toLowerCase()
    const rows = byDay.filter((d) => {
      if (dayFilter === 'short' && !isShort(d.overallTotal)) return false
      if (dayFilter === 'over'  && !isOver(d.overallTotal))  return false
      if (dayFilter === 'exact' && !isExact(d.overallTotal)) return false
      if (dayFilter === 'multi' && d.shifts.length < 2)      return false
      if (q && !d.date.includes(q) && !d.shifts.some((sh) => sh.shiftTag.toLowerCase().includes(q))) return false
      return true
    })
    return newestFirst ? [...rows].reverse() : rows
  }, [byDay, dayFilter, daySearch, newestFirst])

  const size = pageSize === 'all' ? Math.max(filteredDays.length, 1) : pageSize
  const totalDayPages = Math.max(1, Math.ceil(filteredDays.length / size))
  const paginatedDays = filteredDays.slice((dayPage - 1) * size, dayPage * size)
  const pageSubtotal = paginatedDays.reduce(
    (t, d) => ({ sale: t.sale + d.totalSale, variance: d.overallTotal != null ? t.variance + d.overallTotal : t.variance }),
    { sale: 0, variance: 0 },
  )

  const atmVisible = showAtm ?? (s ? s.atm !== 0 : false)
  const colCount = atmVisible ? 12 : 11

  // ── By game: group rows under their price tier ──────────────────────────
  const tiers = useMemo(() => {
    const map = {}
    for (const g of data?.byGame || []) {
      // A backend that predates ticketValue (e.g. mid-deploy) gets one row per
      // game rather than every game lumped into a bogus $0 tier.
      const v = g.ticketValue ?? null
      const key = v != null ? `p:${v}` : `g:${g.gameName}`
      if (!map[key]) map[key] = { key, ticketValue: v, units: 0, amount: 0, games: [] }
      map[key].units  += g.units
      map[key].amount += g.amount
      map[key].games.push(g)
    }
    return Object.values(map)
      .map((t) => ({ ...t, games: t.games.sort((a, b) => b.amount - a.amount) }))
      .sort((a, b) => b.amount - a.amount)
  }, [data])
  const topTier = tiers[0]
  // Games: sales committed from 2026-12-19 carry the real game (gameNumber);
  // earlier ones only have their bin label ("$10 Pack").
  const games = useMemo(() => [...(data?.byGame || [])].sort((a, b) => b[mixMetric] - a[mixMetric]), [data, mixMetric])
  const realGames = games.filter((g) => g.gameNumber)
  const untracked = games.filter((g) => !g.gameNumber).reduce((t, g) => ({ amount: t.amount + g.amount, units: t.units + g.units }), { amount: 0, units: 0 })
  const metricTotal = mixMetric === 'amount' ? (s?.instantSale || 0) : (s?.totalUnits || 0)
  const metricFmt = (v) => (mixMetric === 'amount' ? fmt(v) : `${Number(v).toLocaleString()} tickets`)
  const avgTicket = s && s.totalUnits > 0 ? s.instantSale / s.totalUnits : null

  function jumpToDay(date) {
    setDayFilter('all')
    setDaySearch(date)
    setExpanded((p) => ({ ...p, [date]: true }))
    document.getElementById('daily-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  function filterDays(key) {
    setDayFilter(key)
    setDaySearch('')
    document.getElementById('daily-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const totalLabel = period === 'month' ? 'Month Total'
    : period === 'year' ? 'Year Total'
    : period === 'today' ? 'Day Total'
    : (period === 'week' || period === 'last_week') ? 'Week Total'
    : 'Period Total'

  const variance = s?.overallTotal
  const varianceTheme = variance == null ? { text: 'text-slate-400', pill: 'bg-slate-200 text-slate-700', label: 'PENDING', accent: 'bg-slate-300' }
    : isShort(variance) ? { text: 'text-rose-700', pill: 'bg-rose-600 text-white', label: 'SHORT', accent: 'bg-gradient-to-r from-rose-500 to-rose-400' }
    : isOver(variance)  ? { text: 'text-amber-800', pill: 'bg-amber-500 text-white', label: 'OVER', accent: 'bg-gradient-to-r from-amber-500 to-amber-300' }
    : { text: 'text-emerald-700', pill: 'bg-emerald-600 text-white', label: 'BALANCED', accent: 'bg-gradient-to-r from-emerald-500 to-emerald-400' }

  const matchPct = s && s.actualCOH != null && s.expectedCOH > 0 ? pct(s.actualCOH, s.expectedCOH) : null

  // Sticky cells need solid backgrounds; translucent tints would show the
  // scrolled columns through them.
  const td = 'px-3 py-2.5 text-xs text-right tabular-nums whitespace-nowrap'
  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'

  return (
    <div className="max-w-[1600px] w-full mx-auto">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-7 rounded-full bg-gradient-to-b from-blue-600 to-indigo-600" />
            <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">Reports</h2>
          </div>
          <p className="text-slate-500 text-xs font-semibold mt-1 ml-[22px]">
            {tab === 'activated' ? 'New books opened in bins and whole books sold over the counter'
              : tab === 'deposits' ? 'Weekly grocery and lottery bank deposits'
              : tab === 'settlement' ? 'Books the lottery has settled, and settled stock still in the bins'
              : 'Sales and cash reconciliation summary'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {s && tab === 'sales' && (
            <button
              onClick={() => setShowAtm(!atmVisible)}
              className={`px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums transition-colors ${
                atmVisible ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
              }`}
              title={atmVisible ? 'Hide the ATM column' : 'Show the ATM column'}
            >
              ATM: {fmt(s.atm)}
            </button>
          )}
          {data && dates && tab === 'sales' && (
            <button className="btn-secondary btn-sm font-bold" onClick={() => exportCsv(data, dates.from, dates.to)}>
              ↓ CSV
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 mb-4" role="tablist">
        {[
          { key: 'sales', label: 'Sales & Reconciliation' },
          { key: 'activated', label: 'Activated Books', count: data?.activations?.length },
          { key: 'settlement', label: 'Instant Settlement' },
          { key: 'deposits', label: 'Bank Deposits' },
        ].filter((t) => allowedTabs.includes(t.key)).map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2.5 -mb-px border-b-2 text-sm transition-colors ${
              tab === t.key ? 'border-blue-600 text-blue-700 font-extrabold' : 'border-transparent text-slate-500 font-bold hover:text-slate-800 hover:border-slate-300'
            }`}
          >
            {t.label}
            {t.count > 0 && (
              <span className={`px-1.5 rounded-md text-[11px] font-extrabold tabular-nums ${tab === t.key ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {tab === 'deposits' && <BankDeposits />}
      {tab === 'settlement' && <InstantSettlement />}

      {!standalone && <>
      {/* Period selector */}
      <div className="flex flex-wrap gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 w-fit mb-4">
        {periods.map((p) => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            className={`px-3.5 py-1.5 rounded-lg text-xs transition-colors ${
              period === p.key ? 'bg-blue-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Custom date range */}
      {period === 'custom' && (
        <div className="flex items-center gap-3 mb-4 p-3 rounded-xl bg-white border border-slate-200 w-fit">
          <label className="text-xs text-slate-600 font-bold">From</label>
          <input type="date" className="input py-1 text-sm" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
          <label className="text-xs text-slate-600 font-bold">To</label>
          <input type="date" className="input py-1 text-sm" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
        </div>
      )}

      </>}

      {!standalone && !dates && <p className="text-slate-400 text-sm">Select a date range to view the report.</p>}
      {!standalone && dates && isLoading && <p className="text-slate-400 text-sm">Loading…</p>}

      {s && tab === 'activated' && (
        <>
          <ActivatedBooks rows={data.activations || []} portal={data.portal} />
          {isFetching && <p className="text-slate-400 text-xs mt-4">Refreshing…</p>}
        </>
      )}

      {s && tab === 'sales' && (
        <>
          {/* ── KPI cards ──────────────────────────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 mb-6 items-stretch">
            {/* 1. Total sales */}
            <KpiCard
              accent="bg-gradient-to-r from-emerald-500 to-blue-500"
              label="Total Sales"
              badge={<Badge cls="bg-slate-100 text-slate-700">{s.totalUnits.toLocaleString()} units · {s.shiftsCount} shift{s.shiftsCount !== 1 ? 's' : ''}</Badge>}
            >
              <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(s.totalSale)}</p>
              <SplitBar a={s.instantSale} b={s.onlineSale} aCls="bg-emerald-500" bCls="bg-blue-500" />
              <div className="grid grid-cols-2 gap-3 mt-auto">
                <SubMetric dot="bg-emerald-500" label="Instant" value={fmt(s.instantSale)} sub={`${pct(s.instantSale, s.totalSale).toFixed(1)}%`} />
                <SubMetric dot="bg-blue-500" label="Online" value={fmt(s.onlineSale)} sub={`${pct(s.onlineSale, s.totalSale).toFixed(1)}%`} />
              </div>
            </KpiCard>

            {/* 2. Cash payouts */}
            <KpiCard
              accent="bg-gradient-to-r from-violet-500 to-sky-500"
              label="Total Cash Payouts"
              badge={<Badge cls="bg-violet-100 text-violet-800">{pct(s.totalCash, s.totalSale).toFixed(1)}% of sales</Badge>}
            >
              <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(s.totalCash)}</p>
              <SplitBar a={s.instantCash} b={s.onlineCash} aCls="bg-violet-500" bCls="bg-sky-500" />
              <div className="grid grid-cols-2 gap-3 mt-auto">
                <SubMetric dot="bg-violet-500" label="Instant Cash" value={fmt(s.instantCash)} sub={`${pct(s.instantCash, s.totalCash).toFixed(1)}%`} />
                <SubMetric dot="bg-sky-500" label="Online Cash" value={fmt(s.onlineCash)} sub={`${pct(s.onlineCash, s.totalCash).toFixed(1)}%`} />
              </div>
            </KpiCard>

            {/* 3. Actual cash on hand */}
            <KpiCard
              accent="bg-gradient-to-r from-blue-600 to-indigo-600"
              label="Actual Cash on Hand"
              badge={matchPct != null && (
                <Badge cls={Math.abs(matchPct - 100) < 0.5 ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}>
                  {matchPct.toFixed(1)}% match
                </Badge>
              )}
            >
              <p className={`text-3xl font-extrabold tracking-tight tabular-nums ${s.actualCOH == null ? 'text-slate-300' : 'text-slate-900'}`}>
                {fmt(s.actualCOH)}
              </p>
              {s.actualCOH == null && <p className="text-xs font-semibold text-slate-400">No cash count entered yet</p>}
              <div className="grid grid-cols-2 gap-3 mt-auto">
                <SubMetric dot="bg-blue-600" label="Expected COH" value={fmt(s.expectedCOH)} />
                <SubMetric dot="bg-indigo-400" label="Avg Daily COH" value={fmt(audit.avgDailyCoh)} />
              </div>
            </KpiCard>

            {/* 4. Variance & audit health */}
            <KpiCard
              accent={varianceTheme.accent}
              label="Overall Variance"
              badge={<Badge cls={varianceTheme.pill}>{varianceTheme.label}</Badge>}
            >
              <p className={`text-3xl font-extrabold tracking-tight tabular-nums ${varianceTheme.text}`}>
                {variance == null ? '—' : fmtSigned(variance)}
              </p>
              {audit.worst ? (
                <button
                  onClick={() => jumpToDay(audit.worst.date)}
                  className="flex items-center justify-between gap-2 w-full px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 hover:bg-rose-100 text-left transition-colors"
                  title="Show this day in the breakdown"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold text-rose-700">
                    <AlertTriangle size={12} strokeWidth={2.5} /> Worst shortage · <DayDate date={audit.worst.date} />
                  </span>
                  <span className="text-xs font-extrabold text-rose-700 tabular-nums">{fmt(audit.worst.overallTotal)}</span>
                </button>
              ) : (
                <p className="text-[11px] font-semibold text-slate-400">No short days this period</p>
              )}
              <div className="grid grid-cols-3 gap-1.5 mt-auto">
                {[
                  { key: 'short', label: 'Short', n: audit.shortDays, cls: 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100' },
                  { key: 'over',  label: 'Over',  n: audit.overDays,  cls: 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100' },
                  { key: 'exact', label: 'Exact $0', n: audit.exactDays, cls: 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100' },
                ].map((p) => (
                  <button
                    key={p.key}
                    onClick={() => filterDays(p.key)}
                    className={`rounded-lg border px-1.5 py-1.5 text-center transition-colors ${p.cls} ${dayFilter === p.key ? 'ring-2 ring-offset-1 ring-current' : ''}`}
                    title={`Show ${p.label.toLowerCase()} days`}
                  >
                    <p className="text-base font-extrabold tabular-nums leading-none">{p.n}</p>
                    <p className="text-[10px] font-bold uppercase tracking-wider mt-1">{p.label}</p>
                  </button>
                ))}
              </div>
            </KpiCard>
          </div>

          {/* ── Daily breakdown ─────────────────────────────────────────────── */}
          <div id="daily-breakdown" className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden mb-5 scroll-mt-4">
            <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
              <p className="text-sm font-extrabold text-slate-900">Daily Breakdown</p>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
                  {DAY_FILTERS.map((f) => (
                    <button
                      key={f.key}
                      onClick={() => setDayFilter(f.key)}
                      className={`px-3 py-1 rounded-lg transition-colors ${
                        dayFilter === f.key
                          ? `${f.key === 'short' ? 'bg-rose-600' : f.key === 'over' ? 'bg-amber-500' : f.key === 'multi' ? 'bg-indigo-600' : 'bg-blue-600'} text-white font-extrabold shadow-sm`
                          : 'text-slate-700 font-bold hover:bg-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                {dayFilter === 'exact' && (
                  <button onClick={() => setDayFilter('all')} className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-extrabold" title="Clear filter">
                    Exact $0 ✕
                  </button>
                )}
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    className="w-44 pl-7 pr-7 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-900 placeholder-slate-400 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
                    placeholder="Date or shift…"
                    value={daySearch}
                    onChange={(e) => setDaySearch(e.target.value)}
                  />
                  {daySearch && (
                    <button onClick={() => setDaySearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs">✕</button>
                  )}
                </div>
                <button
                  onClick={() => setNewestFirst((v) => !v)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
                  title="Toggle sort order"
                >
                  <ArrowDownUp size={13} /> {newestFirst ? 'Newest first' : 'Oldest first'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                  <tr>
                    <th className={`${th} text-left sticky left-0 z-10 bg-slate-100 border-l-4 border-l-transparent`}>Date</th>
                    <th className={`${th} text-left`}>Shifts</th>
                    <th className={`${th} text-right`}>Instant Sale</th>
                    <th className={`${th} text-right`}>Online Sale</th>
                    <th className={`${th} text-right`}>Total Sale</th>
                    {atmVisible && <th className={`${th} text-right`}>ATM</th>}
                    <th className={`${th} text-right`}>Online Cash</th>
                    <th className={`${th} text-right`}>Instant Cash</th>
                    <th className={`${th} text-right`}>Total Cash</th>
                    <th className={`${th} text-right`}>Exp. COH</th>
                    <th className={`${th} text-right`}>Act. COH</th>
                    <th className={`${th} text-right sticky right-0 z-10 bg-slate-100 shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.15)]`}>Overall</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDays.length === 0 && (
                    <tr><td colSpan={colCount} className="px-4 py-10 text-center text-slate-400 text-xs font-semibold">
                      {byDay.length === 0 ? 'No data for this period.' : 'No days match this filter.'}
                    </td></tr>
                  )}
                  {paginatedDays.map((d) => {
                    const isOpen = !!expanded[d.date]
                    return (
                      <Fragment key={d.date}>
                        <tr
                          className="group cursor-pointer border-b border-slate-100 bg-white hover:bg-blue-50/40 transition-colors"
                          onClick={() => setExpanded((p) => ({ ...p, [d.date]: !p[d.date] }))}
                        >
                          <td className={`px-3 py-2.5 text-xs font-extrabold text-slate-900 whitespace-nowrap tabular-nums sticky left-0 z-[1] bg-white group-hover:bg-blue-50 border-l-4 ${statusAccent(d.overallTotal)}`}>
                            <span className="flex items-center gap-1.5">
                              <ChevronRight size={13} strokeWidth={2.5} className={`text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                              <DayDate date={d.date} />
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                            <span className="flex items-center gap-1.5">
                              {d.shifts.length > 1 && (
                                <span className="px-1.5 rounded-md bg-indigo-100 text-indigo-700 text-[10px] font-extrabold tabular-nums">{d.shifts.length}</span>
                              )}
                              <span className="font-semibold text-slate-500">{d.shifts.map((sh) => sh.shiftTag).join(', ')}</span>
                            </span>
                          </td>
                          <td className={`${td} text-slate-700`}>{fmt(d.instantSale)}</td>
                          <td className={`${td} text-slate-700`}>{fmt(d.onlineSale)}</td>
                          <td className={`${td} font-extrabold text-slate-900`}>{fmt(d.totalSale)}</td>
                          {atmVisible && <td className={`${td} text-slate-700`}>{d.atm > 0 ? fmt(d.atm) : <span className="text-slate-300">—</span>}</td>}
                          <td className={`${td} text-slate-700`}>{fmt(d.onlineCash)}</td>
                          <td className={`${td} text-slate-700`}>{fmt(d.instantCash)}</td>
                          <td className={`${td} font-bold text-slate-900`}>{fmt(d.totalCash)}</td>
                          <td className={`${td} font-bold text-blue-700`}>{fmt(d.expectedCOH)}</td>
                          <td className={`${td} font-bold text-slate-900`}>{d.actualCOH != null ? fmt(d.actualCOH) : <span className="text-slate-300">—</span>}</td>
                          <td className={`${td} sticky right-0 z-[1] bg-white group-hover:bg-blue-50 shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.15)]`}>
                            <VariancePill value={d.overallTotal} />
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-slate-50/80 border-b border-slate-200">
                            <td colSpan={colCount} className="p-0">
                              <div className="px-4 py-3 grid gap-3 grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
                                {d.shifts.map((sh) => (
                                  <div key={sh.id} className={`bg-white rounded-xl border border-slate-200 border-l-4 ${statusAccent(sh.overallTotal)} p-3 shadow-sm`}>
                                    <div className="flex items-center justify-between gap-2 mb-2">
                                      <div className="min-w-0">
                                        <p className="text-xs font-extrabold text-slate-900 truncate">{sh.shiftTag}</p>
                                        <p className="text-[11px] font-semibold text-slate-400 tabular-nums">{sh.units.toLocaleString()} units</p>
                                      </div>
                                      <VariancePill value={sh.overallTotal} />
                                    </div>
                                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] tabular-nums">
                                      {[
                                        ['Instant Sale', sh.instantSale],
                                        ['Online Sale', sh.onlineSale],
                                        ['Total Sale', sh.totalSale, 'font-extrabold text-slate-900'],
                                        ['Total Cash', sh.totalCash],
                                        ...(atmVisible ? [['ATM', sh.atm]] : []),
                                        ['Exp. COH', sh.expectedCOH, 'font-bold text-blue-700'],
                                        ['Act. COH', sh.actualCOH, 'font-bold text-slate-900'],
                                      ].map(([label, v, cls]) => (
                                        <div key={label} className="flex justify-between gap-2">
                                          <dt className="font-semibold text-slate-500">{label}</dt>
                                          <dd className={v == null ? 'text-slate-300 font-bold' : cls || 'font-semibold text-slate-700'}>{fmt(v)}</dd>
                                        </div>
                                      ))}
                                    </dl>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
                {byDay.length > 0 && (
                  <tfoot className="bg-slate-900 text-white">
                    <tr>
                      <td colSpan={2} className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider sticky left-0 z-[1] bg-slate-900 border-l-4 border-l-transparent">{totalLabel}</td>
                      <td className={`${td} font-bold`}>{fmt(s.instantSale)}</td>
                      <td className={`${td} font-bold`}>{fmt(s.onlineSale)}</td>
                      <td className={`${td} font-extrabold`}>{fmt(s.totalSale)}</td>
                      {atmVisible && <td className={`${td} font-bold`}>{fmt(s.atm)}</td>}
                      <td className={`${td} font-bold`}>{fmt(s.onlineCash)}</td>
                      <td className={`${td} font-bold`}>{fmt(s.instantCash)}</td>
                      <td className={`${td} font-extrabold`}>{fmt(s.totalCash)}</td>
                      <td className={`${td} font-extrabold text-sky-300`}>{fmt(s.expectedCOH)}</td>
                      <td className={`${td} font-extrabold`}>{fmt(s.actualCOH)}</td>
                      <td className={`${td} sticky right-0 z-[1] bg-slate-900`}>
                        <span className={`font-extrabold text-sm ${variance == null ? 'text-slate-500' : isShort(variance) ? 'text-rose-300' : isOver(variance) ? 'text-amber-300' : 'text-emerald-300'}`}>
                          {fmtSigned(variance)}
                        </span>
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Pagination */}
            {filteredDays.length > 0 && (
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-t border-slate-100">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xs font-semibold text-slate-500 tabular-nums">
                    Days {(dayPage - 1) * size + 1}–{Math.min(dayPage * size, filteredDays.length)} of {filteredDays.length}
                  </span>
                  <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] font-bold text-indigo-800 tabular-nums">
                    Page subtotal · Sales {fmt(pageSubtotal.sale)} · Variance
                    <span className={isShort(pageSubtotal.variance) ? 'text-rose-700' : isOver(pageSubtotal.variance) ? 'text-amber-700' : 'text-emerald-700'}>
                      {fmtSigned(pageSubtotal.variance)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                    Rows
                    <select
                      className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-600"
                      value={pageSize}
                      onChange={(e) => setPageSize(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                    >
                      <option value={7}>7</option>
                      <option value={14}>14</option>
                      <option value="all">All</option>
                    </select>
                  </label>
                  {totalDayPages > 1 && (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setDayPage((p) => p - 1)}
                        disabled={dayPage === 1}
                        className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 transition-colors"
                      >←</button>
                      <span className="px-2 text-xs font-bold text-slate-600 tabular-nums">{dayPage} / {totalDayPages}</span>
                      <button
                        onClick={() => setDayPage((p) => p + 1)}
                        disabled={dayPage === totalDayPages}
                        className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 transition-colors"
                      >→</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ── By game type + revenue mix ──────────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5 items-start">
            <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
                <p className="text-sm font-extrabold text-slate-900">Instant Sales Analytics</p>
                <div className="flex items-center gap-2">
                  <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
                    {[{ k: 'price', l: 'By ticket price' }, { k: 'game', l: 'By game name' }, { k: 'top', l: 'Top 10 games sold' }].map((v) => (
                      <button key={v.k} onClick={() => setMixView(v.k)}
                        className={`px-3 py-1 rounded-lg transition-colors ${mixView === v.k ? 'bg-blue-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'}`}>
                        {v.l}
                      </button>
                    ))}
                  </div>
                  {mixView !== 'price' && (
                    <select value={mixMetric} onChange={(e) => setMixMetric(e.target.value)} title="Rank by"
                      className="px-2 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:border-blue-600">
                      <option value="amount">by revenue</option>
                      <option value="units">by tickets sold</option>
                    </select>
                  )}
                </div>
              </div>
              {mixView === 'game' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                      <tr>
                        <th className={`${th} text-left w-20`}>Price</th>
                        <th className={`${th} text-left`}>Game</th>
                        <th className={`${th} text-right`}>Tickets</th>
                        <th className={`${th} text-right`}>Revenue</th>
                        <th className={`${th} text-left w-[180px]`}>Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {games.length === 0 && (
                        <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-400 text-xs font-semibold">No game data for this period.</td></tr>
                      )}
                      {(allGames ? games : games.slice(0, 25)).map((g) => {
                        const share = pct(g[mixMetric], metricTotal)
                        return (
                          <tr key={`${g.gameNumber || g.gameName}|${g.ticketValue}`} className="border-b border-slate-100 hover:bg-slate-50/60">
                            <td className="px-3 py-2"><DenomPill value={g.ticketValue} /></td>
                            <td className="px-3 py-2">
                              <span className="text-xs font-extrabold text-slate-900">{g.gameName}</span>
                              {g.gameNumber
                                ? <span className="ml-1.5 px-1.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-extrabold tabular-nums">{g.gameNumber}</span>
                                : <span className="ml-1.5 px-1.5 rounded bg-slate-100 text-slate-500 text-[10px] font-bold" title="Committed before games were recorded on each sale (Dec 19) — shown by bin label">bin label</span>}
                            </td>
                            <td className={`${td} py-2 font-semibold text-slate-600`}>{g.units.toLocaleString()}</td>
                            <td className={`${td} py-2 font-extrabold text-slate-900`}>{fmt(g.amount)}</td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                                  <div className={`h-1.5 rounded-full ${denomTheme(g.ticketValue).bar}`} style={{ width: `${share}%` }} />
                                </div>
                                <span className="text-[11px] font-extrabold tabular-nums text-slate-600 w-11 text-right">{share.toFixed(1)}%</span>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  {games.length > 25 && (
                    <div className="px-4 py-2.5 border-t border-slate-100 text-center">
                      <button onClick={() => setAllGames((v) => !v)} className="text-xs font-bold text-blue-700 hover:text-blue-900">
                        {allGames ? 'Show top 25 only' : `Show all ${games.length} games`}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {mixView === 'top' && (
                <div className="p-4">
                  {realGames.length === 0 ? (
                    <p className="py-8 text-center text-xs font-semibold text-slate-400">
                      No sales with a recorded game in this period yet — games are recorded on each sale from Dec 19.
                    </p>
                  ) : (
                    <ol className="space-y-2">
                      {realGames.slice(0, 10).map((g, i) => {
                        const top = realGames[0][mixMetric] || 1
                        return (
                          <li key={`${g.gameNumber}|${g.ticketValue}`} className="flex items-center gap-3">
                            <span className={`w-6 h-6 flex items-center justify-center rounded-lg text-[11px] font-extrabold tabular-nums ${i < 3 ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{i + 1}</span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-extrabold text-slate-900 truncate" title={`Game ${g.gameNumber}`}>
                                  {g.gameName} <span className="font-semibold text-slate-400 tabular-nums">· {g.gameNumber}</span>
                                </span>
                                <span className="flex items-center gap-1.5 flex-shrink-0">
                                  <DenomPill value={g.ticketValue} />
                                  <span className="text-xs font-extrabold text-slate-900 tabular-nums w-24 text-right">{metricFmt(g[mixMetric])}</span>
                                </span>
                              </div>
                              <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                                <div className={`h-1.5 rounded-full ${denomTheme(g.ticketValue).bar}`} style={{ width: `${(g[mixMetric] / top) * 100}%` }} />
                              </div>
                            </div>
                          </li>
                        )
                      })}
                    </ol>
                  )}
                  {untracked[mixMetric] > 0 && (
                    <p className="mt-3 text-[11px] font-semibold text-slate-400">
                      Not ranked: {metricFmt(untracked[mixMetric])} committed before games were recorded on each sale.
                    </p>
                  )}
                </div>
              )}
              {mixView === 'price' && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                    <tr>
                      <th className={`${th} text-left w-20`}>Price</th>
                      <th className={`${th} text-left`}>Game</th>
                      <th className={`${th} text-right`}>Units Sold</th>
                      <th className={`${th} text-right`}>Amount</th>
                      <th className={`${th} text-left w-[200px]`}>Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tiers.length === 0 && (
                      <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-400 text-xs font-semibold">No game data for this period.</td></tr>
                    )}
                    {tiers.map((t) => {
                      const share = pct(t.amount, s.instantSale)
                      const theme = denomTheme(t.ticketValue)
                      const grouped = t.games.length > 1
                      const isOpen = !!openTiers[t.key]
                      return (
                        <Fragment key={t.key}>
                          <tr
                            className={`border-b border-slate-100 transition-colors ${grouped ? 'cursor-pointer hover:bg-blue-50/40' : 'hover:bg-slate-50/60'}`}
                            onClick={() => grouped && setOpenTiers((p) => ({ ...p, [t.key]: !p[t.key] }))}
                          >
                            <td className="px-3 py-2.5"><DenomPill value={t.ticketValue} /></td>
                            <td className="px-3 py-2.5">
                              <span className="flex items-center gap-1.5">
                                {grouped && <ChevronRight size={13} strokeWidth={2.5} className={`text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />}
                                <span className="text-xs font-extrabold text-slate-900">
                                  {grouped ? `$${Number(t.ticketValue).toFixed(0)} Scratch Tier` : t.games[0].gameName}
                                </span>
                                {grouped && (
                                  <span className="px-1.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-extrabold tabular-nums">{t.games.length} games</span>
                                )}
                              </span>
                            </td>
                            <td className={`${td} font-semibold text-slate-600`}>{t.units.toLocaleString()}</td>
                            <td className={`${td} font-extrabold text-slate-900`}>{fmt(t.amount)}</td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 bg-slate-100 rounded-full h-2 overflow-hidden">
                                  <div className={`h-2 rounded-full ${theme.bar} transition-all duration-300`} style={{ width: `${share}%` }} />
                                </div>
                                <span className="text-xs font-extrabold tabular-nums text-slate-700 w-12 text-right">{share.toFixed(1)}%</span>
                              </div>
                            </td>
                          </tr>
                          {grouped && isOpen && t.games.map((g) => {
                            const gShare = pct(g.amount, s.instantSale)
                            return (
                              <tr key={`${t.key}-${g.gameName}`} className="bg-slate-50/70 border-b border-slate-100">
                                <td />
                                <td className="pl-8 pr-3 py-2 text-xs font-semibold text-slate-600">└ {g.gameName}</td>
                                <td className={`${td} py-2 text-slate-500`}>{g.units.toLocaleString()}</td>
                                <td className={`${td} py-2 font-bold text-slate-700`}>{fmt(g.amount)}</td>
                                <td className="px-3 py-2">
                                  <div className="flex items-center gap-2">
                                    <div className="flex-1 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                                      <div className={`h-1.5 rounded-full ${theme.bar} opacity-60`} style={{ width: `${gShare}%` }} />
                                    </div>
                                    <span className="text-[11px] font-bold tabular-nums text-slate-500 w-12 text-right">{gShare.toFixed(1)}%</span>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </Fragment>
                      )
                    })}
                  </tbody>
                  {tiers.length > 0 && (
                    <tfoot className="bg-slate-900 text-white">
                      <tr>
                        <td colSpan={2} className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider">{totalLabel}</td>
                        <td className={`${td} font-bold`}>{s.totalUnits.toLocaleString()}</td>
                        <td className={`${td} font-extrabold`}>{fmt(s.instantSale)}</td>
                        <td className="px-3 py-3 text-xs font-extrabold text-slate-300">100%</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              )}
            </div>

            {/* Revenue mix insights */}
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
              <div className="h-1.5 w-full bg-gradient-to-r from-amber-500 via-violet-500 to-sky-500" />
              <div className="p-4 space-y-4">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">Revenue Mix Insights</p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Avg Ticket Price</p>
                    <p className="text-xl font-extrabold text-slate-900 tabular-nums mt-1">{fmt(avgTicket)}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Top Driver</p>
                    {topTier ? (
                      <div className="flex items-center gap-1.5 mt-1">
                        <DenomPill value={topTier.ticketValue} />
                        <span className="text-sm font-extrabold text-slate-900 tabular-nums">{pct(topTier.amount, s.instantSale).toFixed(1)}%</span>
                      </div>
                    ) : <p className="text-xl font-extrabold text-slate-300 mt-1">—</p>}
                  </div>
                </div>
                {tiers.length > 0 && (
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Mix by denomination</p>
                    <div className="flex h-3 w-full rounded-full overflow-hidden bg-slate-100">
                      {tiers.map((t) => (
                        <div key={t.key} className={denomTheme(t.ticketValue).bar} style={{ width: `${pct(t.amount, s.instantSale)}%` }} title={`$${t.ticketValue}: ${pct(t.amount, s.instantSale).toFixed(1)}%`} />
                      ))}
                    </div>
                    <ul className="mt-3 space-y-1.5">
                      {tiers.map((t) => (
                        <li key={t.key} className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-2 font-semibold text-slate-600">
                            <span className={`w-2.5 h-2.5 rounded-sm ${denomTheme(t.ticketValue).bar}`} />
                            {t.ticketValue != null ? `$${Number(t.ticketValue).toFixed(0)} tickets` : t.games[0].gameName}
                          </span>
                          <span className="font-extrabold text-slate-900 tabular-nums">{fmt(t.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </div>

          {isFetching && <p className="text-slate-400 text-xs mt-4">Refreshing…</p>}
        </>
      )}
    </div>
  )
}
