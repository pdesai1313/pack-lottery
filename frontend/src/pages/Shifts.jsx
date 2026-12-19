import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { ChevronDown, Trash2, ScanLine, ClipboardCheck, Eye, RotateCcw, Plus } from 'lucide-react'
import { getShifts, getShiftIndex, createShift, deleteShift, reopenShift } from '../api/shifts'
import { useAuth } from '../context/AuthContext'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function monthLabel(key) {
  const [year, month] = key.split('-')
  return new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1)
    .toLocaleString('en-US', { month: 'long', year: 'numeric' })
}

function fmt(n) {
  return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

const PERIODS = [
  { key: 'all',       label: 'All' },
  { key: 'today',     label: 'Today' },
  { key: 'week',      label: 'This Week' },
  { key: 'last_week', label: 'Last Week' },
  { key: 'month',     label: 'This Month' },
  { key: 'custom',    label: 'Custom' },
]

function getPeriodDates(period, customFrom, customTo) {
  const t = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const todayStr = iso(t)
  if (period === 'today') return { from: todayStr, to: todayStr }
  if (period === 'week') {
    const sunday = new Date(t)
    sunday.setDate(t.getDate() - t.getDay())
    const saturday = new Date(sunday)
    saturday.setDate(sunday.getDate() + 6)
    return { from: iso(sunday), to: iso(saturday) }
  }
  if (period === 'last_week') {
    const lastSunday = new Date(t)
    lastSunday.setDate(t.getDate() - t.getDay() - 7)
    const lastSaturday = new Date(lastSunday)
    lastSaturday.setDate(lastSunday.getDate() + 6)
    return { from: iso(lastSunday), to: iso(lastSaturday) }
  }
  if (period === 'month') return { from: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-01`, to: todayStr }
  if (period === 'custom') return customFrom && customTo ? { from: customFrom, to: customTo } : null
  return null // 'all'
}

const MONTHS_PER_PAGE = 6

// ─── Create Shift Modal ───────────────────────────────────────────────────────
// Start tickets always come from one committed shift: pick the day, then the
// shift. Pre-filled with the most recent committed shift (newest date, then
// the newest shift that day), so usually it's just "Create".

const prettyDay = (d, opts = { weekday: 'short', month: 'short', day: 'numeric' }) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('en-US', opts)
const byNewest = (a, b) => b.date.localeCompare(a.date) || new Date(b.createdAt) - new Date(a.createdAt)

function CreateShiftModal({ onClose, closedShifts, openShifts = [] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const sorted = useMemo(() => [...closedShifts].sort(byNewest), [closedShifts])
  const latest = sorted[0] || null
  const daysWithCommits = useMemo(() => {
    const m = new Map()
    for (const s of sorted) m.set(s.date, (m.get(s.date) || 0) + 1)
    return [...m.entries()] // newest first
  }, [sorted])

  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [shiftName, setShiftName] = useState('')
  const [fromDay, setFromDay] = useState(latest?.date || '')
  const [fromShiftId, setFromShiftId] = useState(latest?.id || null)
  const [error, setError] = useState('')

  // Shifts committed on the chosen day, in the order they ran.
  const dayShifts = sorted.filter((s) => s.date === fromDay).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
  const nearestEarlier = daysWithCommits.find(([d]) => d < fromDay)
  const chosen = dayShifts.find((s) => s.id === fromShiftId) || null

  function pickDay(d) {
    setFromDay(d)
    const onDay = sorted.filter((s) => s.date === d)
    setFromShiftId(onDay.length ? onDay[0].id : null) // newest that day
  }

  const createMutation = useMutation({
    mutationFn: () => createShift({ date, shiftName: shiftName.trim(), startSource: 'manual', manualShiftId: fromShiftId }),
    onSuccess: (shift) => {
      qc.invalidateQueries({ queryKey: ['shifts'] })
      onClose()
      navigate(`/shifts/${shift.id}/scan`)
    },
    onError: (err) => setError(err.response?.data?.error || 'Failed to create shift'),
  })

  const canSubmit = shiftName.trim().length > 0 && (!!fromShiftId || !latest)

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
        <div className="p-6">
          <h3 className="text-lg font-extrabold text-slate-900 mb-4">New Shift</h3>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div>
              <label className="label">Shift name</label>
              <input type="text" className="input" placeholder="Morning, Evening…" value={shiftName} autoFocus
                onChange={(e) => setShiftName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) createMutation.mutate() }} />
            </div>
          </div>

          <div className="mt-5">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">Start tickets from</p>
            {!latest ? (
              <p className="text-xs font-semibold text-slate-500">No committed shifts yet — every bin starts at the top of a fresh book.</p>
            ) : (
              <>
                {/* Step 1: the day */}
                <div className="flex items-center gap-1.5 flex-wrap mb-3">
                  {daysWithCommits.slice(0, 4).map(([d, n]) => (
                    <button key={d} onClick={() => pickDay(d)}
                      className={`px-2.5 py-1 rounded-lg border text-xs tabular-nums transition-colors ${fromDay === d ? 'bg-blue-600 border-blue-600 text-white font-extrabold' : 'bg-white border-slate-200 text-slate-700 font-bold hover:bg-slate-50'}`}>
                      {prettyDay(d, { month: 'short', day: 'numeric' })} <span className={fromDay === d ? 'text-blue-100' : 'text-slate-400'}>· {n}</span>
                    </button>
                  ))}
                  <input type="date" value={fromDay} max={latest.date} onChange={(e) => e.target.value && pickDay(e.target.value)}
                    className="px-2 py-1 rounded-lg border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600" title="Pick any day" />
                </div>

                {/* Step 2: the shift that day */}
                <p className="text-xs font-bold text-slate-700 mb-1.5">
                  {dayShifts.length
                    ? `${dayShifts.length} shift${dayShifts.length !== 1 ? 's' : ''} committed on ${prettyDay(fromDay, { weekday: 'long', month: 'short', day: 'numeric' })}`
                    : `No shifts were committed on ${prettyDay(fromDay, { weekday: 'long', month: 'short', day: 'numeric' })}`}
                </p>
                {dayShifts.length === 0 ? (
                  nearestEarlier && (
                    <button onClick={() => pickDay(nearestEarlier[0])} className="text-xs font-bold text-blue-700 hover:text-blue-900">
                      Go to {prettyDay(nearestEarlier[0])} ({nearestEarlier[1]} shift{nearestEarlier[1] !== 1 ? 's' : ''}) →
                    </button>
                  )
                ) : (
                  <div className="space-y-1.5" role="radiogroup">
                    {dayShifts.map((s) => {
                      const on = s.id === fromShiftId
                      return (
                        <button key={s.id} role="radio" aria-checked={on} onClick={() => setFromShiftId(s.id)}
                          className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border text-left transition-colors ${on ? 'bg-blue-50 border-blue-400 ring-2 ring-blue-500/20' : 'bg-white border-slate-200 hover:bg-slate-50'}`}>
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span className={`w-4 h-4 rounded-full border-2 shrink-0 ${on ? 'border-blue-600 bg-blue-600 shadow-[inset_0_0_0_3px_white]' : 'border-slate-300'}`} />
                            <span className="min-w-0">
                              <span className="block text-sm font-extrabold text-slate-900 truncate">{s.shiftTag}</span>
                              <span className="block text-[11px] font-semibold text-slate-500 tabular-nums">
                                #{s.id} · started {new Date(s.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {s._count?.packStates ?? '—'} bins
                              </span>
                            </span>
                          </span>
                          <span className="flex items-center gap-2 shrink-0">
                            {latest.id === s.id && <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">LATEST</span>}
                            <span className="text-xs font-extrabold text-slate-700 tabular-nums">{fmt(s.totalAmount || 0)}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {chosen && (
                  <p className="mt-3 text-xs font-semibold text-slate-600">
                    Every bin will start where <span className="font-extrabold text-slate-900">{chosen.shiftTag}</span> ({prettyDay(chosen.date)}) ended.
                  </p>
                )}
                {chosen && latest.id !== chosen.id && (
                  <p className="mt-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-900">
                    Newer committed shifts exist — the latest is {latest.shiftTag} ({prettyDay(latest.date)}). Starting from an older shift is only right if you’re redoing that day.
                  </p>
                )}
                {openShifts.length > 0 && (
                  <p className="mt-2 px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-[11px] font-bold text-blue-900">
                    {openShifts.map((s) => `${s.shiftTag} (${prettyDay(s.date)})`).join(', ')} {openShifts.length === 1 ? 'is' : 'are'} still open — if this new shift follows it, commit it first so it can be picked here.
                  </p>
                )}
              </>
            )}
          </div>

          {error && <p className="text-red-600 text-xs mt-3">{error}</p>}

          <div className="flex gap-3 mt-6">
            <button className="btn-secondary flex-1" onClick={onClose} disabled={createMutation.isPending}>Cancel</button>
            <button className="btn-primary flex-1" onClick={() => createMutation.mutate()} disabled={createMutation.isPending || !canSubmit}>
              {createMutation.isPending ? 'Creating…' : 'Create & Start Scanning'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// New Shift pre-selects the latest committed shift when it opens, so it waits
// for history fetched after it opened (never a stale cache), and stays open
// through later background refetches.
function CreateShiftLoader({ onClose, openShifts }) {
  const [openedAt] = useState(() => Date.now())
  const { data = [], dataUpdatedAt, isError } = useQuery({
    queryKey: ['shifts', 'index'], queryFn: getShiftIndex, refetchOnMount: 'always',
  })
  const closedShifts = useMemo(() => data.filter((s) => s.status === 'CLOSED'), [data])
  if (dataUpdatedAt < openedAt) {
    return (
      <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
        <div className="bg-white rounded-xl shadow-2xl px-6 py-4 text-sm font-semibold text-gray-600">
          {isError ? 'Could not load shift history — click to close and try again.' : 'Loading…'}
        </div>
      </div>
    )
  }
  return <CreateShiftModal onClose={onClose} closedShifts={closedShifts} openShifts={openShifts} />
}

// ─── Shift Card ───────────────────────────────────────────────────────────────

// Short/over as calculated by the server (lib/reconcile.js) — the same
// figure as the shift page's Overall Total. Hidden until Actual COH is entered.
// For a later shift of the day the figure covers the whole day so far (its
// cash and scans are day totals), so it's marked "day so far" — adding the
// badges of one day together would double-count.
function OverShortBadge({ value, status, dayRunning }) {
  if (!status) return <div className="w-[92px] flex-shrink-0 hidden sm:block" />
  const balanced = status === 'BALANCED'
  const over = status === 'OVER'
  const cls = balanced ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : over ? 'bg-amber-50 text-amber-800 border-amber-200'
    : 'bg-rose-50 text-rose-700 border-rose-200'
  return (
    <div className={`w-[92px] flex-shrink-0 rounded-md border px-2 py-1 text-center ${cls}`}
      title={dayRunning
        ? 'Whole day so far, through this shift (same as Overall Total on the shift page). Reports shows only this shift’s change.'
        : 'Actual cash on hand minus expected (same as Overall Total on the shift page)'}>
      <div className="text-[10px] font-bold uppercase tracking-wider leading-none">{balanced ? 'Balanced' : over ? 'Over' : 'Short'}</div>
      {!balanced && <div className="text-xs font-extrabold tabular-nums mt-0.5">{fmt(Math.abs(value))}</div>}
      {dayRunning && <div className="text-[9px] font-semibold opacity-70 leading-none mt-0.5">day so far</div>}
    </div>
  )
}

function ShiftCard({ s, user, isAdmin, canCommit, onScan, onCommit, onView, onReopen, onDelete }) {
  const isOpen = s.status === 'OPEN'

  return (
    <div className={`bg-white rounded-lg border border-gray-200 shadow-sm hover:shadow-md transition-all overflow-hidden
      ${isOpen ? 'border-l-[3px] border-l-blue-500' : 'border-l-[3px] border-l-gray-300'}`}>
      <div className="flex items-center gap-3 px-4 py-3.5">

        {/* Live / closed indicator */}
        <div className="relative flex-shrink-0">
          {isOpen ? (
            <>
              <div className="w-2.5 h-2.5 rounded-full bg-blue-500" />
              <div className="absolute inset-0 rounded-full bg-blue-400 animate-ping opacity-60" />
            </>
          ) : (
            <div className="w-2.5 h-2.5 rounded-full bg-gray-300" />
          )}
        </div>

        {/* Main info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm text-gray-900 truncate">{s.shiftTag}</span>
            <span className="text-xs text-gray-400 flex-shrink-0">{s.date}</span>
            {isOpen && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-700 flex-shrink-0">
                LIVE
              </span>
            )}
          </div>
          <div className="text-xs text-gray-400 mt-0.5 flex items-center gap-1">
            <span>{s._count?.packStates ?? 0} packs</span>
            {s.createdBy?.name && <><span>·</span><span>{s.createdBy.name}</span></>}
          </div>
        </div>

        {/* Financial total */}
        {s.totalAmount > 0 && (
          <div className="text-right flex-shrink-0 hidden sm:block">
            <div className={`font-bold text-sm ${isOpen ? 'text-blue-700' : 'text-gray-800'}`}>
              {fmt(s.totalAmount)}
            </div>
            <div className="text-xs text-gray-400">{s.totalUnits} units</div>
          </div>
        )}

        {/* Short / over — same figure as the scan page's Overall Total */}
        <OverShortBadge value={s.overShort} status={s.overShortStatus} dayRunning={s.dayRunning} />

        {/* Actions */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {isOpen && (
            <button
              className="btn-primary btn-sm flex items-center gap-1.5"
              onClick={onScan}
            >
              <ScanLine size={13} />
              Scan
            </button>
          )}
          {isOpen && canCommit && (
            <button
              className="btn-secondary btn-sm flex items-center gap-1.5"
              onClick={onCommit}
            >
              <ClipboardCheck size={13} />
              Commit
            </button>
          )}
          {!isOpen && (
            <button
              className="btn-secondary btn-sm flex items-center gap-1.5"
              onClick={onView}
            >
              <Eye size={13} />
              View
            </button>
          )}
          {!isOpen && isAdmin && (
            <button
              className="btn-secondary btn-sm flex items-center gap-1.5"
              onClick={onReopen}
            >
              <RotateCcw size={13} />
              Reopen
            </button>
          )}
          {isAdmin && (
            <button
              className="p-1.5 rounded-md text-gray-300 hover:text-red-500 hover:bg-red-50 transition-colors"
              onClick={onDelete}
              title="Delete shift"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function Shifts() {
  const { user, can } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [showCreate, setShowCreate] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const [confirmReopen, setConfirmReopen] = useState(null) // { id, originalDate, date }

  const [period, setPeriod] = useState('week')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')

  // Only the selected period is fetched (plus open shifts). Custom waits for
  // both dates; "All" fetches everything.
  const range = getPeriodDates(period, customFrom, customTo)
  const waitingForCustom = period === 'custom' && !range
  const { data: shifts = [], isLoading } = useQuery({
    queryKey: ['shifts', 'list', range || 'all'],
    queryFn: () => getShifts(range || undefined),
    enabled: !waitingForCustom,
    placeholderData: (prev) => prev,
  })
  // Full history (no totals) for the New Shift picker and reopen warnings —
  // fetched only when one of those dialogs is opened.
  const { data: shiftIndex = [], isFetched: indexReady } = useQuery({
    queryKey: ['shifts', 'index'], queryFn: getShiftIndex, enabled: !!confirmReopen,
  })

  const isAdmin = user?.role === 'ADMIN'   // reopen and delete stay Admin-only
  const canCommit = can('shift.commit')

  // Open shifts always shown — never filtered out
  const openShifts = shifts.filter((s) => s.status === 'OPEN')

  // All closed shifts — used in Create Shift modal so all history is available

  // Closed shifts filtered by selected period
  const dateRange = getPeriodDates(period, customFrom, customTo)
  const closedShifts = useMemo(() => {
    const all = shifts.filter((s) => s.status === 'CLOSED')
    if (!dateRange) return all
    return all.filter((s) => s.date >= dateRange.from && s.date <= dateRange.to)
  }, [shifts, dateRange?.from, dateRange?.to])

  const currentMonthKey = format(new Date(), 'yyyy-MM')
  // Months the user has opened/closed. Otherwise: everything open for a date
  // filter, only the current month for "All".
  const [expandedMonths, setExpandedMonths] = useState({})
  const [page, setPage] = useState(1)
  useEffect(() => { setPage(1) }, [period, customFrom, customTo])

  const closedMonthGroups = useMemo(() => {
    const map = {}
    for (const s of closedShifts) {
      const key = s.date.slice(0, 7)
      if (!map[key]) map[key] = []
      map[key].push(s)
    }
    return Object.entries(map).sort(([a], [b]) => b.localeCompare(a))
  }, [closedShifts])

  const totalMonthPages = Math.ceil(closedMonthGroups.length / MONTHS_PER_PAGE)
  const paginatedMonthGroups = closedMonthGroups.slice((page - 1) * MONTHS_PER_PAGE, page * MONTHS_PER_PAGE)

  const deleteMutation = useMutation({
    mutationFn: deleteShift,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['shifts'] }); setConfirmDeleteId(null) },
  })

  const reopenMutation = useMutation({
    mutationFn: ({ id, date, originalDate }) => reopenShift(id, date !== originalDate ? date : undefined),
    onSuccess: (data, { id }) => {
      qc.invalidateQueries({ queryKey: ['shifts'] })
      setConfirmReopen(null)
      if (data.warning) alert(data.warning)
      else navigate(`/shifts/${id}/scan`)
    },
  })

  const shiftActions = (s) => ({
    onScan:   () => navigate(`/shifts/${s.id}/scan`),
    onCommit: () => navigate(`/shifts/${s.id}/scan?commit=1`),
    onView:   () => navigate(`/shifts/${s.id}/scan`),
    onReopen: () => setConfirmReopen({ id: s.id, originalDate: s.date, date: s.date }),
    onDelete: () => setConfirmDeleteId(s.id),
  })

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-5">
        <div>
          <h2 className="text-lg font-bold tracking-tight">Shifts</h2>
          <p className="text-xs text-gray-400 mt-0.5">
            {openShifts.length > 0 && <span className="text-blue-500 font-medium">{openShifts.length} active · </span>}
            {closedShifts.length} closed{period !== 'all' ? ' in period' : ''}
          </p>
        </div>
        {can('shift.create') && (
          <button className="btn-primary btn-sm flex items-center gap-1.5" onClick={() => setShowCreate(true)}>
            <Plus size={14} />
            New Shift
          </button>
        )}
      </div>

      {/* Period filter */}
      <div className="flex flex-wrap gap-2 mb-4">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            className={`px-4 py-1.5 rounded-full text-sm font-medium border transition-colors ${
              period === p.key
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Custom date range */}
      {period === 'custom' && (
        <div className="flex items-center gap-3 mb-4 p-3 rounded-lg bg-gray-50 border border-gray-200">
          <label className="text-xs text-gray-500 font-medium">From</label>
          <input type="date" className="input py-1 text-sm" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
          <label className="text-xs text-gray-500 font-medium">To</label>
          <input type="date" className="input py-1 text-sm" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
        </div>
      )}

      {/* Create modal */}
      {showCreate && (
        <CreateShiftLoader onClose={() => setShowCreate(false)} openShifts={openShifts} />
      )}

      {/* Reopen confirmation */}
      {confirmReopen && indexReady && (() => {
        const shift = shifts.find((s) => s.id === confirmReopen.id)
        const dateChanged = confirmReopen.date !== confirmReopen.originalDate
        // Closed shifts on the original date (other than this one)
        const oldDateOthers = shiftIndex.filter(
          (s) => s.status === 'CLOSED' && s.date === confirmReopen.originalDate && s.id !== confirmReopen.id
        )
        // Closed shifts already on the new date (if date changed)
        const newDateOthers = dateChanged
          ? shiftIndex.filter((s) => s.status === 'CLOSED' && s.date === confirmReopen.date)
          : []
        return (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full">
              <h3 className="font-bold text-lg mb-1">Reopen this shift?</h3>
              <p className="text-gray-500 text-sm mb-4">
                <span className="font-semibold">{shift?.shiftTag}</span> will be unlocked for re-scanning and re-committing. You can also correct the date below.
              </p>

              {/* Date correction field */}
              <div className="mb-4">
                <label className="label">Shift Date</label>
                <input
                  type="date"
                  className="input"
                  value={confirmReopen.date}
                  onChange={(e) => setConfirmReopen((p) => ({ ...p, date: e.target.value }))}
                />
                {dateChanged && (
                  <p className="text-xs text-blue-600 mt-1.5">
                    Date will change from <strong>{confirmReopen.originalDate}</strong> to <strong>{confirmReopen.date}</strong>.
                    Start tickets will be recalculated at commit time.
                  </p>
                )}
              </div>

              {/* Warnings */}
              {(oldDateOthers.length > 0 || newDateOthers.length > 0) && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 mb-4 space-y-1.5">
                  {oldDateOthers.length > 0 && (
                    <p className="text-amber-800 text-xs">
                      ⚠️ <strong>{oldDateOthers.map((s) => s.shiftTag).join(', ')}</strong> on {confirmReopen.originalDate} may have incorrect start tickets after this — consider reopening and re-committing {oldDateOthers.length === 1 ? 'it' : 'them'} too.
                    </p>
                  )}
                  {newDateOthers.length > 0 && (
                    <p className="text-amber-800 text-xs">
                      ⚠️ <strong>{newDateOthers.map((s) => s.shiftTag).join(', ')}</strong> already exist on {confirmReopen.date} — their start ticket chain may be affected after re-commit.
                    </p>
                  )}
                </div>
              )}

              <div className="flex gap-3">
                <button className="btn-secondary flex-1" onClick={() => setConfirmReopen(null)} disabled={reopenMutation.isPending}>Cancel</button>
                <button className="btn-primary flex-1" onClick={() => reopenMutation.mutate(confirmReopen)} disabled={reopenMutation.isPending || !confirmReopen.date}>
                  {reopenMutation.isPending ? 'Reopening…' : 'Reopen Shift'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Delete confirmation */}
      {confirmDeleteId && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full">
            <h3 className="font-bold text-lg mb-1">Delete this shift?</h3>
            <p className="text-gray-500 text-sm mb-5">All scan data and pack states will be permanently removed.</p>
            <div className="flex gap-3">
              <button className="btn-secondary flex-1" onClick={() => setConfirmDeleteId(null)} disabled={deleteMutation.isPending}>Cancel</button>
              <button className="btn-danger flex-1" onClick={() => deleteMutation.mutate(confirmDeleteId)} disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? 'Deleting…' : 'Yes, Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-16 bg-gray-100 rounded-lg animate-pulse" />
          ))}
        </div>
      ) : openShifts.length === 0 && closedShifts.length === 0 ? (
        <div className="text-center py-16 text-gray-400">
          <ScanLine size={32} className="mx-auto mb-3 opacity-30" />
          {period === 'all' ? (
            <>
              <p className="font-medium">No shifts yet</p>
              <p className="text-xs mt-1">Create a shift to start scanning packs</p>
            </>
          ) : (
            <>
              <p className="font-medium">No shifts in this period</p>
              <p className="text-xs mt-1">Try selecting a different date range</p>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-5">

          {/* Active (OPEN) shifts — always visible at the top */}
          {openShifts.length > 0 && (
            <div>
              <div className="flex items-center gap-3 mb-2.5">
                <div className="relative flex-shrink-0">
                  <div className="w-2 h-2 rounded-full bg-blue-500" />
                  <div className="absolute inset-0 rounded-full bg-blue-400 animate-ping opacity-60" />
                </div>
                <span className="text-[11px] font-bold text-blue-600 uppercase tracking-widest">Active</span>
                <div className="flex-1 h-px bg-blue-100" />
                <span className="text-xs text-blue-400">{openShifts.length} open</span>
              </div>
              <div className="space-y-2">
                {openShifts.map((s) => (
                  <ShiftCard key={s.id} s={s} user={user} isAdmin={isAdmin} canCommit={canCommit} {...shiftActions(s)} />
                ))}
              </div>
            </div>
          )}

          {/* Closed shifts grouped by month */}
          {paginatedMonthGroups.map(([monthKey, monthShifts]) => {
            const isExpanded = expandedMonths[monthKey] ?? (period !== 'all' || monthKey === currentMonthKey)
            const monthTotal = monthShifts.reduce((sum, s) => sum + (s.totalAmount || 0), 0)
            return (
              <div key={monthKey}>
                {/* Month divider header */}
                <button
                  className="w-full flex items-center gap-3 mb-2.5 group"
                  onClick={() => setExpandedMonths((p) => ({ ...p, [monthKey]: !isExpanded }))}
                >
                  <span className="text-[11px] font-bold text-gray-400 uppercase tracking-widest whitespace-nowrap flex-shrink-0 group-hover:text-gray-600 transition-colors">
                    {monthLabel(monthKey)}
                  </span>
                  <div className="flex-1 h-px bg-gray-200" />
                  <span className="text-xs text-gray-400 flex-shrink-0 whitespace-nowrap">
                    {fmt(monthTotal)} · {monthShifts.length} shift{monthShifts.length !== 1 ? 's' : ''}
                  </span>
                  <ChevronDown
                    size={14}
                    className={`text-gray-400 flex-shrink-0 transition-transform duration-200 ${isExpanded ? '' : '-rotate-90'}`}
                  />
                </button>

                {isExpanded && (
                  <div className="space-y-2">
                    {monthShifts.map((s) => (
                      <ShiftCard key={s.id} s={s} user={user} isAdmin={isAdmin} canCommit={canCommit} {...shiftActions(s)} />
                    ))}
                  </div>
                )}
              </div>
            )
          })}

          {/* Pagination */}
          {totalMonthPages > 1 && (
            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-gray-400">
                Page {page} of {totalMonthPages} · {closedMonthGroups.length} month{closedMonthGroups.length !== 1 ? 's' : ''}
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage(p => p - 1)}
                  disabled={page === 1}
                  className="px-2.5 py-1 text-xs rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  ←
                </button>
                <span className="px-2 text-xs text-gray-500 tabular-nums">{page} / {totalMonthPages}</span>
                <button
                  onClick={() => setPage(p => p + 1)}
                  disabled={page === totalMonthPages}
                  className="px-2.5 py-1 text-xs rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  →
                </button>
              </div>
            </div>
          )}

        </div>
      )}
    </div>
  )
}
