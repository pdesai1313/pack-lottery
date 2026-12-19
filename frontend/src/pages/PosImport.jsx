import { useState, useEffect, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw, Trash2, Search, AlertTriangle, CheckCircle2, X } from 'lucide-react'
import { fetchPosData, getPosImports, savePosImport, deletePosImport } from '../api/pos'

// All POS amounts are stored in CENTS. Over/Short = cash on hand − POS cash.

function fmt(cents) {
  if (cents == null) return '—'
  const abs = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (cents < 0 ? '-$' : '$') + abs
}
const fmtSigned = (cents) => (cents == null ? '—' : cents >= 0 ? `+${fmt(cents)}` : fmt(cents))
const pct = (part, whole) => (whole > 0 ? (part / whole) * 100 : 0)

// Shortages of $2 or more are flagged; anything less is minor (mostly coin
// rounding — 97 of 221 days were short by under $1 as of 2026-12-18).
const FLAG_CENTS = -200
const isFlagged = (os) => os <= FLAG_CENTS
function osTone(os) {
  if (os == null) return 'bg-slate-100 text-slate-500 border-slate-200'
  if (isFlagged(os)) return 'bg-rose-100 text-rose-700 border-rose-200'
  if (os < 0) return 'bg-amber-50 text-amber-700 border-amber-200'
  return 'bg-emerald-100 text-emerald-700 border-emerald-200'
}
function OsPill({ value, size = 'sm' }) {
  return (
    <span className={`inline-flex items-center rounded-lg border font-extrabold tabular-nums whitespace-nowrap ${size === 'lg' ? 'px-3 py-1 text-base' : 'px-2 py-0.5 text-xs'} ${osTone(value)}`}>
      {fmtSigned(value)}
    </span>
  )
}

// Local calendar dates — evening imports must not roll into tomorrow (UTC).
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const today = () => iso(new Date())
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return iso(d) }
const prettyDate = (s) => new Date(`${s}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

function getPeriodDates(period) {
  const t = new Date()
  if (period === 'today') return { from: today(), to: today() }
  if (period === 'week' || period === 'last_week') {
    const sunday = new Date(t)
    sunday.setDate(t.getDate() - t.getDay() - (period === 'last_week' ? 7 : 0))
    const saturday = new Date(sunday)
    saturday.setDate(sunday.getDate() + 6)
    return { from: iso(sunday), to: iso(saturday) }
  }
  if (period === 'month') return { from: `${iso(t).slice(0, 7)}-01`, to: today() }
  return null
}

const PAGE_SIZE = 10
const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This Week' },
  { key: 'last_week', label: 'Last Week' },
  { key: 'month', label: 'This Month' },
  { key: 'custom', label: 'Custom' },
]
const TENDERS = [
  { key: 'cash', label: 'Cash', bar: 'bg-emerald-500', dot: 'bg-emerald-500' },
  { key: 'creditDebit', label: 'Credit/Debit', bar: 'bg-blue-500', dot: 'bg-blue-500' },
  { key: 'ebtSnap', label: 'EBT SNAP', bar: 'bg-violet-500', dot: 'bg-violet-500' },
  { key: 'ebtCash', label: 'EBT Cash', bar: 'bg-amber-500', dot: 'bg-amber-500' },
  { key: 'check', label: 'Check', bar: 'bg-slate-400', dot: 'bg-slate-400' },
]
const FIELDS = [
  { key: 'total', label: 'Total' },
  ...TENDERS.map(({ key, label }) => ({ key, label })),
]

// ── Small pieces ──────────────────────────────────────────────────────────────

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
const Badge = ({ cls, children, onClick, title }) => {
  const Tag = onClick ? 'button' : 'span'
  return <Tag onClick={onClick} title={title} className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full tabular-nums whitespace-nowrap ${cls}`}>{children}</Tag>
}
function Metric({ dot, label, value, sub }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
        {dot && <span className={`w-2 h-2 rounded-full ${dot}`} />}{label}
      </p>
      <p className="text-sm font-extrabold text-slate-900 tabular-nums mt-0.5">{value}</p>
      {sub && <p className="text-[11px] font-semibold text-slate-400 tabular-nums">{sub}</p>}
    </div>
  )
}

function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100">
          <p className="text-base font-extrabold text-slate-900">{title}</p>
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close"><X size={16} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

// Re-sync: fetch the day again from NRS, show what changed, and only save on
// confirmation. Cash on hand is kept, so Over/Short is recalculated against
// the refreshed POS cash.
function ResyncModal({ entry, onClose }) {
  const qc = useQueryClient()
  const { data: fresh, isLoading, error } = useQuery({
    queryKey: ['pos-fetch', entry.date, 'resync'],
    queryFn: () => fetchPosData(entry.date),
    retry: false,
    gcTime: 0,
  })
  const save = useMutation({
    mutationFn: () => savePosImport({
      date: entry.date, total: fresh.total, cash: fresh.cash, creditDebit: fresh.creditDebit,
      ebtSnap: fresh.ebtSnap, ebtCash: fresh.ebtCash, check: fresh.check, cashOnHand: entry.cashOnHand,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pos-imports'] }); onClose() },
  })
  const changed = fresh ? FIELDS.filter((f) => fresh[f.key] !== entry[f.key]) : []
  const newOs = fresh ? entry.cashOnHand - fresh.cash : null

  return (
    <Modal title={`Re-sync ${prettyDate(entry.date)}`} onClose={onClose}>
      {isLoading && <p className="flex items-center gap-2 text-sm font-semibold text-slate-500"><Loader2 size={16} className="animate-spin" /> Fetching from NRS POS…</p>}
      {error && <p className="text-sm font-semibold text-rose-600">{error.response?.data?.error || 'Could not reach NRS POS'}</p>}
      {fresh && changed.length === 0 && (
        <p className="flex items-center gap-2 text-sm font-semibold text-emerald-700"><CheckCircle2 size={16} /> Already matches NRS POS — nothing to update.</p>
      )}
      {fresh && changed.length > 0 && (
        <>
          <p className="text-xs font-semibold text-slate-500 mb-3">NRS POS now reports different figures for this day:</p>
          <table className="w-full text-sm mb-3">
            <thead><tr className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
              <th className="text-left py-1">Field</th><th className="text-right py-1">Saved</th><th className="text-right py-1">NRS now</th>
            </tr></thead>
            <tbody>
              {changed.map((f) => (
                <tr key={f.key} className="border-t border-slate-100">
                  <td className="py-1.5 font-bold text-slate-700">{f.label}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-500 line-through">{fmt(entry[f.key])}</td>
                  <td className="py-1.5 text-right tabular-nums font-extrabold text-slate-900">{fmt(fresh[f.key])}</td>
                </tr>
              ))}
              {newOs !== entry.overShort && (
                <tr className="border-t border-slate-100">
                  <td className="py-1.5 font-bold text-slate-700">Over / Short</td>
                  <td className="py-1.5 text-right"><OsPill value={entry.overShort} /></td>
                  <td className="py-1.5 text-right"><OsPill value={newOs} /></td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="text-[11px] font-semibold text-slate-400 mb-4">Cash on hand stays {fmt(entry.cashOnHand)}.</p>
          {save.isError && <p className="text-xs font-semibold text-rose-600 mb-2">Save failed — try again.</p>}
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
            <button onClick={() => save.mutate()} disabled={save.isPending}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold disabled:opacity-50">
              {save.isPending ? 'Updating…' : 'Update entry'}
            </button>
          </div>
        </>
      )}
      {(error || (fresh && changed.length === 0)) && (
        <div className="flex justify-end mt-4">
          <button onClick={onClose} className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">Close</button>
        </div>
      )}
    </Modal>
  )
}

function DeleteModal({ entry, onClose }) {
  const qc = useQueryClient()
  const del = useMutation({
    mutationFn: () => deletePosImport(entry.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pos-imports'] }); onClose() },
  })
  return (
    <Modal title="Delete this day?" onClose={onClose}>
      <p className="text-sm text-slate-600 mb-3">
        This removes the saved POS figures for <span className="font-extrabold text-slate-900">{prettyDate(entry.date)}</span>. You can fetch and save the day again afterwards.
      </p>
      <div className="grid grid-cols-3 gap-2 mb-4 text-center">
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-2"><p className="text-[10px] font-bold uppercase text-slate-500">Total</p><p className="text-sm font-extrabold tabular-nums">{fmt(entry.total)}</p></div>
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-2"><p className="text-[10px] font-bold uppercase text-slate-500">Cash on hand</p><p className="text-sm font-extrabold tabular-nums">{fmt(entry.cashOnHand)}</p></div>
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-2"><p className="text-[10px] font-bold uppercase text-slate-500">Over/Short</p><p className="mt-0.5"><OsPill value={entry.overShort} /></p></div>
      </div>
      {del.isError && <p className="text-xs font-semibold text-rose-600 mb-2">Delete failed — try again.</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
        <button onClick={() => del.mutate()} disabled={del.isPending}
          className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold disabled:opacity-50">
          {del.isPending ? 'Deleting…' : 'Delete day'}
        </button>
      </div>
    </Modal>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function PosImport() {
  const qc = useQueryClient()

  const [period, setPeriod] = useState('month')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [page, setPage] = useState(1)
  const [rowFilter, setRowFilter] = useState('all')   // all | flagged | snap
  const [dateSearch, setDateSearch] = useState('')
  const [showZero, setShowZero] = useState(false)
  const [resyncEntry, setResyncEntry] = useState(null)
  const [deleteEntry, setDeleteEntry] = useState(null)
  useEffect(() => { setPage(1) }, [period, customFrom, customTo, rowFilter, dateSearch])

  const [importDate, setImportDate] = useState(null)   // chosen once history loads
  const [fetchedData, setFetchedData] = useState(null)
  const [cashOnHand, setCashOnHand] = useState('')
  const [fetchError, setFetchError] = useState('')
  const [isFetching, setIsFetching] = useState(false)

  const dates = period === 'custom'
    ? (customFrom && customTo ? { from: customFrom, to: customTo } : null)
    : getPeriodDates(period)

  const { data: imports = [], isLoading } = useQuery({
    queryKey: ['pos-imports', dates?.from, dates?.to],
    queryFn: () => getPosImports(dates.from, dates.to),
    enabled: !!dates,
  })
  // All saved days (small table) — for the "Latest imported" badge and the
  // default import date.
  const { data: allImports } = useQuery({
    queryKey: ['pos-imports', 'all'],
    queryFn: () => getPosImports('', ''),
  })
  const savedDates = useMemo(() => new Set((allImports || []).map((e) => e.date)), [allImports])
  const latest = allImports?.[0]?.date ?? null

  // Default to yesterday (imports usually happen the next morning), or today
  // if yesterday is already saved.
  useEffect(() => {
    if (importDate || !allImports) return
    setImportDate(savedDates.has(yesterday()) ? today() : yesterday())
  }, [allImports]) // eslint-disable-line react-hooks/exhaustive-deps

  const isFuture = importDate && importDate > today()
  const alreadySaved = importDate && savedDates.has(importDate)

  const saveMutation = useMutation({
    mutationFn: (data) => savePosImport(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pos-imports'] })
      setFetchedData(null)
      setCashOnHand('')
    },
  })

  async function handleFetch() {
    setFetchError('')
    setFetchedData(null)
    setIsFetching(true)
    try {
      const data = await fetchPosData(importDate)
      setFetchedData(data)
      setCashOnHand('')
    } catch (e) {
      setFetchError(e.response?.data?.error || 'Failed to fetch POS data')
    } finally {
      setIsFetching(false)
    }
  }

  function handleSave() {
    if (!fetchedData) return
    const coh = Math.round(parseFloat(cashOnHand) * 100)
    if (isNaN(coh)) return
    saveMutation.mutate({
      date: fetchedData.date,
      total: fetchedData.total,
      cash: fetchedData.cash,
      creditDebit: fetchedData.creditDebit,
      ebtSnap: fetchedData.ebtSnap,
      ebtCash: fetchedData.ebtCash,
      check: fetchedData.check,
      cashOnHand: coh,
    })
  }

  const cohCents = cashOnHand !== '' ? Math.round(parseFloat(cashOnHand) * 100) : null
  const overShort = cohCents != null && !isNaN(cohCents) && fetchedData ? cohCents - fetchedData.cash : null

  // ── Period figures (KPI cards use the whole period, not the row filters)
  const sum = (rows, key) => rows.reduce((t, e) => t + (e[key] || 0), 0)
  const k = useMemo(() => {
    const t = Object.fromEntries(['total', 'cash', 'creditDebit', 'ebtSnap', 'ebtCash', 'check', 'cashOnHand', 'overShort'].map((key) => [key, sum(imports, key)]))
    return { ...t, days: imports.length, flagged: imports.filter((e) => isFlagged(e.overShort)).length }
  }, [imports])

  // Tender columns that are $0 for the whole period hide unless asked for.
  const zeroCols = TENDERS.filter((tn) => ['ebtCash', 'check'].includes(tn.key) && k[tn.key] === 0).map((tn) => tn.key)
  const visibleTenders = TENDERS.filter((tn) => showZero || !zeroCols.includes(tn.key))

  const rows = imports.filter((e) => {
    if (rowFilter === 'flagged' && !isFlagged(e.overShort)) return false
    if (rowFilter === 'snap' && !(e.ebtSnap > 0)) return false
    if (dateSearch && !e.date.includes(dateSearch.trim())) return false
    return true
  })
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const paginated = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'
  const td = 'px-3 py-2.5 text-xs text-right tabular-nums whitespace-nowrap'

  return (
    <div className="max-w-[1600px] w-full mx-auto">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between gap-4 flex-wrap mb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-7 rounded-full bg-gradient-to-b from-blue-600 to-indigo-600" />
            <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">POS Import</h2>
          </div>
          <p className="text-slate-500 text-xs font-semibold mt-1 ml-[22px]">Daily sales and cash from the NRS POS system</p>
        </div>
        {latest && (
          <span className="px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-extrabold text-indigo-700 tabular-nums">
            Latest imported: {prettyDate(latest)}{latest === yesterday() ? ' (yesterday)' : latest === today() ? ' (today)' : ''}
          </span>
        )}
      </div>

      {/* ── Import bar ───────────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden mb-5">
        <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
        <div className="p-4">
          <p className="text-sm font-extrabold text-slate-900 mb-3">Import a day from NRS POS</p>
          <div className="flex items-end gap-3 flex-wrap">
            <div>
              <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Business date</label>
              <input
                type="date"
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-900 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
                value={importDate || ''}
                max={today()}
                onChange={(e) => { setImportDate(e.target.value); setFetchedData(null); setFetchError('') }}
              />
            </div>
            <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
              {[{ d: yesterday(), l: 'Yesterday' }, { d: today(), l: 'Today' }].map((o) => (
                <button key={o.l} onClick={() => { setImportDate(o.d); setFetchedData(null); setFetchError('') }}
                  className={`px-3 py-1 rounded-lg ${importDate === o.d ? 'bg-white text-slate-900 font-extrabold shadow-sm' : 'text-slate-600 font-bold hover:bg-white/60'}`}>
                  {o.l}
                </button>
              ))}
            </div>
            <button
              onClick={handleFetch}
              disabled={isFetching || !importDate || isFuture}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-50"
            >
              {isFetching ? <><Loader2 size={14} className="animate-spin" /> Fetching…</> : 'Fetch POS Data'}
            </button>
          </div>
          {isFuture && (
            <p className="flex items-center gap-1.5 mt-2 text-xs font-bold text-amber-700"><AlertTriangle size={13} /> That date is in the future — NRS has no sales for it yet.</p>
          )}
          {!isFuture && alreadySaved && !fetchedData && (
            <p className="mt-2 text-xs font-semibold text-slate-500">{prettyDate(importDate)} is already saved — fetching and saving again replaces it.</p>
          )}
          {fetchError && <p className="mt-2 text-xs font-bold text-rose-600">{fetchError}</p>}

          {fetchedData && (
            <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <p className="text-sm font-extrabold text-slate-900 mb-3">NRS POS — {prettyDate(fetchedData.date)}</p>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 mb-4">
                {FIELDS.map(({ key, label }) => (
                  <div key={key} className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 text-center">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">{label}</p>
                    <p className={`text-base font-extrabold tabular-nums ${fetchedData[key] ? 'text-slate-900' : 'text-slate-300'}`}>{fmt(fetchedData[key])}</p>
                  </div>
                ))}
              </div>
              <div className="flex items-end gap-4 flex-wrap">
                <div>
                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-900 mb-1">Cash on hand ($)</label>
                  <input
                    type="number" step="0.01" placeholder="0.00" autoFocus
                    className="w-36 px-3 py-1.5 rounded-xl border border-indigo-300 bg-indigo-50/60 text-sm font-extrabold text-indigo-900 tabular-nums focus:outline-none focus:border-indigo-600 focus:ring-4 focus:ring-indigo-500/20"
                    value={cashOnHand}
                    onChange={(e) => setCashOnHand(e.target.value)}
                  />
                </div>
                {overShort != null && (
                  <div>
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Over / Short</p>
                    <OsPill value={overShort} size="lg" />
                  </div>
                )}
                <button
                  onClick={handleSave}
                  disabled={cashOnHand === '' || isNaN(parseFloat(cashOnHand)) || saveMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold disabled:opacity-50"
                >
                  {saveMutation.isPending ? 'Saving…' : alreadySaved ? 'Replace entry' : 'Save entry'}
                </button>
                <button onClick={() => { setFetchedData(null); setCashOnHand('') }}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
              </div>
              {saveMutation.isError && <p className="mt-2 text-xs font-bold text-rose-600">Save failed — try again.</p>}
            </div>
          )}
        </div>
      </div>

      {/* ── Period ───────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="flex flex-wrap gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90">
          {PERIODS.map((p) => (
            <button key={p.key} onClick={() => setPeriod(p.key)}
              className={`px-3.5 py-1.5 rounded-lg text-xs transition-colors ${period === p.key ? 'bg-blue-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'}`}>
              {p.label}
            </button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="flex items-center gap-2">
            <input type="date" className="input py-1 text-sm" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            <span className="text-xs font-bold text-slate-400">to</span>
            <input type="date" className="input py-1 text-sm" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
          </div>
        )}
      </div>

      {!dates && <p className="text-slate-400 text-sm mb-4">Select a date range to view history.</p>}

      {/* ── KPI cards ────────────────────────────────────────────────────── */}
      {dates && k.days > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 mb-5 items-stretch">
          <KpiCard accent="bg-gradient-to-r from-emerald-500 to-blue-500" label="Total POS Sales"
            badge={<Badge cls="bg-slate-100 text-slate-700">{k.days} day{k.days !== 1 ? 's' : ''}</Badge>}>
            <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(k.total)}</p>
            <div className="flex h-2 w-full rounded-full overflow-hidden bg-slate-100">
              {TENDERS.map((tn) => <div key={tn.key} className={tn.bar} style={{ width: `${pct(k[tn.key], k.total)}%` }} title={`${tn.label} ${pct(k[tn.key], k.total).toFixed(1)}%`} />)}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-auto">
              {TENDERS.filter((tn) => k[tn.key] > 0).map((tn) => (
                <span key={tn.key} className="flex items-center gap-1 text-[11px] font-bold text-slate-600 tabular-nums">
                  <span className={`w-2 h-2 rounded-full ${tn.dot}`} />{tn.label} {pct(k[tn.key], k.total).toFixed(0)}%
                </span>
              ))}
            </div>
          </KpiCard>

          <KpiCard accent="bg-gradient-to-r from-blue-500 to-emerald-500" label="Credit/Debit vs Cash"
            badge={<Badge cls="bg-blue-100 text-blue-800">{pct(k.creditDebit, k.creditDebit + k.cash).toFixed(0)}% card</Badge>}>
            <div className="flex h-2 w-full rounded-full overflow-hidden bg-slate-100 mt-2">
              <div className="bg-blue-500" style={{ width: `${pct(k.creditDebit, k.creditDebit + k.cash)}%` }} />
              <div className="bg-emerald-500" style={{ width: `${pct(k.cash, k.creditDebit + k.cash)}%` }} />
            </div>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric dot="bg-blue-500" label="Credit/Debit" value={fmt(k.creditDebit)} sub={`${pct(k.creditDebit, k.total).toFixed(1)}% of sales`} />
              <Metric dot="bg-emerald-500" label="Cash" value={fmt(k.cash)} sub={`${pct(k.cash, k.total).toFixed(1)}% of sales`} />
            </div>
          </KpiCard>

          <KpiCard accent="bg-gradient-to-r from-blue-600 to-indigo-600" label="Cash on Hand vs Expected"
            badge={<Badge cls={Math.abs(pct(k.cashOnHand, k.cash) - 100) < 0.5 ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}>{pct(k.cashOnHand, k.cash).toFixed(1)}% match</Badge>}>
            <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(k.cashOnHand)}</p>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric dot="bg-indigo-500" label="Cash on hand" value={fmt(k.cashOnHand)} />
              <Metric dot="bg-emerald-500" label="Expected (POS cash)" value={fmt(k.cash)} />
            </div>
          </KpiCard>

          <KpiCard
            accent={isFlagged(k.overShort) ? 'bg-gradient-to-r from-rose-500 to-rose-400' : k.overShort < 0 ? 'bg-gradient-to-r from-amber-500 to-amber-300' : 'bg-gradient-to-r from-emerald-500 to-emerald-400'}
            label="Net Over / Short"
            badge={k.flagged > 0 && (
              <Badge cls={`bg-rose-100 text-rose-700 hover:bg-rose-200 ${rowFilter === 'flagged' ? 'ring-2 ring-rose-400' : ''}`}
                onClick={() => setRowFilter(rowFilter === 'flagged' ? 'all' : 'flagged')} title="Show flagged days">
                {k.flagged} flagged
              </Badge>
            )}>
            <p className={`text-3xl font-extrabold tracking-tight tabular-nums ${isFlagged(k.overShort) ? 'text-rose-700' : k.overShort < 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{fmtSigned(k.overShort)}</p>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric label="Avg per day" value={fmtSigned(Math.round(k.overShort / k.days))} />
              <Metric label="Shortages ≥ $2" value={`${k.flagged} day${k.flagged !== 1 ? 's' : ''}`} />
            </div>
          </KpiCard>
        </div>
      )}

      {/* ── History ──────────────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
          <p className="text-sm font-extrabold text-slate-900">History</p>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
              {[
                { key: 'all', label: 'All Days', active: 'bg-blue-600' },
                { key: 'flagged', label: 'Flagged ≥ $2', active: 'bg-rose-600' },
                { key: 'snap', label: 'Has EBT SNAP', active: 'bg-violet-600' },
              ].map((f) => (
                <button key={f.key} onClick={() => setRowFilter(f.key)}
                  className={`px-3 py-1 rounded-lg transition-colors ${rowFilter === f.key ? `${f.active} text-white font-extrabold shadow-sm` : 'text-slate-700 font-bold hover:bg-white'}`}>
                  {f.label}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className="w-36 pl-7 pr-7 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-900 placeholder-slate-400 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
                placeholder="Search date…" value={dateSearch} onChange={(e) => setDateSearch(e.target.value)}
              />
              {dateSearch && <button onClick={() => setDateSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs">✕</button>}
            </div>
            {zeroCols.length > 0 && (
              <button onClick={() => setShowZero((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold ${showZero ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                title={`${zeroCols.map((key) => TENDERS.find((tn) => tn.key === key).label).join(' and ')} are $0 for this period`}>
                {showZero ? 'Hide $0 columns' : `Show $0 columns (${zeroCols.length})`}
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
              <tr>
                <th className={`${th} text-left border-l-4 border-l-transparent`}>Date</th>
                <th className={`${th} text-right`}>Total</th>
                {visibleTenders.map((tn) => <th key={tn.key} className={`${th} text-right`}>{tn.label}</th>)}
                <th className={`${th} text-right`}>Cash on Hand</th>
                <th className={`${th} text-right`}>Over / Short</th>
                <th className={`${th} text-right w-20`} />
              </tr>
            </thead>
            <tbody>
              {(isLoading || rows.length === 0) && (
                <tr><td colSpan={visibleTenders.length + 5} className="px-4 py-10 text-center text-slate-400 text-xs font-semibold">
                  {isLoading ? 'Loading…' : imports.length === 0 ? 'No data for this period.' : 'No days match this filter.'}
                </td></tr>
              )}
              {paginated.map((e) => {
                const accent = isFlagged(e.overShort) ? 'border-l-rose-500' : e.overShort < 0 ? 'border-l-amber-300' : 'border-l-emerald-500'
                return (
                  <tr key={e.id} className="group border-b border-slate-100 hover:bg-blue-50/40 transition-colors">
                    <td className={`px-3 py-2.5 text-xs font-extrabold text-slate-900 whitespace-nowrap tabular-nums border-l-4 ${accent}`}>
                      {e.date} <span className="font-semibold text-slate-400">{new Date(`${e.date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })}</span>
                    </td>
                    <td className={`${td} font-extrabold text-slate-900`}>{fmt(e.total)}</td>
                    {visibleTenders.map((tn) => (
                      <td key={tn.key} className={`${td} ${e[tn.key] ? 'text-slate-700' : 'text-slate-300'}`}>{fmt(e[tn.key])}</td>
                    ))}
                    <td className={`${td} font-bold text-slate-900`}>{fmt(e.cashOnHand)}</td>
                    <td className={td}><OsPill value={e.overShort} /></td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <button onClick={() => setResyncEntry(e)} title="Re-sync this day from NRS POS"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50"><RefreshCw size={14} /></button>
                      <button onClick={() => setDeleteEntry(e)} title="Delete this day"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
            {rows.length > 0 && (
              <tfoot className="bg-slate-900 text-white">
                <tr>
                  <td className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider border-l-4 border-l-transparent whitespace-nowrap">
                    Total · {rows.length} day{rows.length !== 1 ? 's' : ''}
                  </td>
                  <td className={`${td} py-3 font-extrabold`}>{fmt(sum(rows, 'total'))}</td>
                  {visibleTenders.map((tn) => <td key={tn.key} className={`${td} py-3 font-bold`}>{fmt(sum(rows, tn.key))}</td>)}
                  <td className={`${td} py-3 font-extrabold`}>{fmt(sum(rows, 'cashOnHand'))}</td>
                  <td className={`${td} py-3`}>
                    {(() => { const os = sum(rows, 'overShort'); return (
                      <span className={`font-extrabold text-sm ${isFlagged(os) ? 'text-rose-300' : os < 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{fmtSigned(os)}</span>
                    ) })()}
                  </td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {rows.length > PAGE_SIZE && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-slate-100">
            <span className="text-xs font-semibold text-slate-500 tabular-nums">
              Days {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, rows.length)} of {rows.length}
            </span>
            <div className="flex items-center gap-1">
              <button onClick={() => setPage((p) => p - 1)} disabled={page === 1}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">←</button>
              <span className="px-2 text-xs font-bold text-slate-600 tabular-nums">{page} / {totalPages}</span>
              <button onClick={() => setPage((p) => p + 1)} disabled={page === totalPages}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">→</button>
            </div>
          </div>
        )}
      </div>

      {resyncEntry && <ResyncModal entry={resyncEntry} onClose={() => setResyncEntry(null)} />}
      {deleteEntry && <DeleteModal entry={deleteEntry} onClose={() => setDeleteEntry(null)} />}
    </div>
  )
}
