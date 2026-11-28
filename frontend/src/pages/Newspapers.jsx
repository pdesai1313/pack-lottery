import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Minus, Plus, Printer, CalendarDays, Settings2, X, AlertTriangle, Pencil } from 'lucide-react'
import {
  getNewsDay, saveNewsDay, getNewsRange, getPublications,
  createPublication, updatePublication, addStarterPublications,
} from '../api/news'
import { computeLine, summarize, returnSlip } from '../lib/news'

// ── Formatting & dates ────────────────────────────────────────────────────────

function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
const pctText = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`)

// Local calendar date — evening entries must not roll into tomorrow (UTC).
function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
function periodRange(date, period) {
  if (period === 'week') {
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay()
    return { from: shiftDate(date, -dow), to: shiftDate(date, 6 - dow) } // Sun–Sat, as Reports
  }
  if (period === 'month') {
    const [y, m] = date.split('-').map(Number)
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return { from: `${date.slice(0, 7)}-01`, to: `${date.slice(0, 7)}-${String(last).padStart(2, '0')}` }
  }
  return { from: date, to: date }
}
function prettyDate(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
const DAY_TYPE_LABEL = { weekday: 'Weekday', sat: 'Saturday', sun: 'Sunday' }

const toPayload = (sheet) => ({
  mode: sheet.mode,
  lines: sheet.lines.map((l) => ({
    publicationId: l.publicationId,
    unitsReceived: l.unitsReceived,
    costPerUnit: l.costPerUnit,
    salePrice: l.salePrice,
    returnCount: l.returnCount,
    posUnitsSold: l.posUnitsSold,
  })),
})

// ── Small inputs ──────────────────────────────────────────────────────────────

function Stepper({ value, onChange, max, nullable = false, disabled, tone = 'blue' }) {
  const ring = tone === 'amber' ? 'focus:border-amber-500 focus:ring-amber-500/20' : 'focus:border-blue-600 focus:ring-blue-500/20'
  const set = (v) => onChange(v == null ? null : Math.max(0, max != null ? Math.min(max, v) : v))
  return (
    <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button type="button" disabled={disabled || value == null || value <= 0} onClick={() => set(value - 1)}
        className="w-7 h-8 flex items-center justify-center text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label="Decrease">
        <Minus size={13} strokeWidth={2.5} />
      </button>
      <input
        type="number" min={0} max={max} disabled={disabled}
        className={`w-12 h-8 text-center text-sm font-extrabold tabular-nums text-slate-900 border-x border-slate-200 focus:outline-none focus:ring-4 ${ring} [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none`}
        value={value ?? ''}
        placeholder={nullable ? '—' : '0'}
        onChange={(e) => set(e.target.value === '' ? (nullable ? null : 0) : parseInt(e.target.value, 10))}
      />
      <button type="button" disabled={disabled || (max != null && value != null && value >= max)} onClick={() => set((value ?? 0) + 1)}
        className="w-7 h-8 flex items-center justify-center text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label="Increase">
        <Plus size={13} strokeWidth={2.5} />
      </button>
    </div>
  )
}

function MoneyInput({ value, onCommit, className = 'w-20', autoFocus = false }) {
  const [draft, setDraft] = useState(value ?? 0)
  useEffect(() => { setDraft(value ?? 0) }, [value])
  return (
    <div className={`relative ${className}`}>
      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">$</span>
      <input
        type="number" step="0.01" min={0} autoFocus={autoFocus}
        className="w-full pl-5 pr-1.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-right tabular-nums text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const n = draft === '' ? 0 : Math.max(0, Math.round(parseFloat(draft) * 100) / 100)
          if (n !== value) onCommit(n)
          setDraft(n)
        }}
      />
    </div>
  )
}

// Cost/price come from the standing schedule and rarely change, so the sheet
// shows them read-only. ✎ overrides for this one day; an override is marked
// and can be reset to the schedule value.
function PriceCell({ value, scheduleValue, onCommit }) {
  const [editing, setEditing] = useState(false)
  const overridden = scheduleValue != null && value !== scheduleValue
  if (editing) {
    return (
      <div className="flex justify-end" onBlur={() => setTimeout(() => setEditing(false), 0)}>
        <MoneyInput value={value} onCommit={onCommit} autoFocus />
      </div>
    )
  }
  return (
    <div className="flex items-center justify-end gap-1 group/price">
      {overridden && (
        <button onClick={() => onCommit(scheduleValue)} title={`This day only — schedule is ${fmt(scheduleValue)}. Click to reset.`}
          className="px-1.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-extrabold hover:bg-amber-200">
          day only ↺
        </button>
      )}
      <span className={`text-xs font-bold tabular-nums ${overridden ? 'text-amber-800' : value ? 'text-slate-700' : 'text-slate-300'}`}>{fmt(value)}</span>
      <button onClick={() => setEditing(true)} title="Change for this day only"
        className="p-1 rounded-md text-slate-300 hover:text-blue-600 hover:bg-slate-100 group-hover/price:text-slate-500">
        <Pencil size={11} strokeWidth={2.5} />
      </button>
    </div>
  )
}

// ── KPI card ──────────────────────────────────────────────────────────────────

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
function Metric({ label, value }) {
  return (
    <div>
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="text-sm font-extrabold text-slate-900 tabular-nums mt-0.5">{value}</p>
    </div>
  )
}

// ── Standing schedule editor ─────────────────────────────────────────────────

const TEMPLATE_GROUPS = [
  { key: 'weekday', label: 'Mon–Fri' },
  { key: 'sat',     label: 'Saturday' },
  { key: 'sun',     label: 'Sunday' },
]

function PubRow({ pub, distributors }) {
  const qc = useQueryClient()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const mutation = useMutation({
    mutationFn: (data) => updatePublication(pub.id, data),
    onSuccess: (res) => {
      setError('')
      setNote(res.carried ? `Price applied to ${res.carried} saved day${res.carried !== 1 ? 's' : ''} from today` : '')
      qc.invalidateQueries({ queryKey: ['news'] })
    },
    onError: (e) => setError(typeof e.response?.data?.error === 'string' ? e.response.data.error : 'Save failed'),
  })
  const save = (field, value) => { if (value !== pub[field]) mutation.mutate({ [field]: value }) }
  const sunMatchesSat = pub.sunCost === pub.satCost && pub.sunPrice === pub.satPrice

  return (
    <tr className={`border-b border-slate-100 ${pub.active ? '' : 'opacity-50'}`}>
      <td className="px-2 py-2">
        <input defaultValue={pub.name} onBlur={(e) => e.target.value.trim() && save('name', e.target.value.trim())}
          className="w-40 px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-extrabold text-slate-900 focus:outline-none focus:border-blue-600" />
        {error && <p className="text-[10px] font-semibold text-rose-600 mt-0.5">{error}</p>}
        {note && <p className="text-[10px] font-semibold text-emerald-700 mt-0.5">{note}</p>}
      </td>
      <td className="px-2 py-2">
        <input defaultValue={pub.distributor} list="news-distributors" placeholder="Distributor…" onBlur={(e) => save('distributor', e.target.value.trim())}
          className="w-36 px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:border-blue-600" />
      </td>
      {TEMPLATE_GROUPS.map((g) => (
        <td key={g.key} className={`px-2 py-2 ${g.key === 'sun' ? 'bg-indigo-50/40' : g.key === 'sat' ? 'bg-sky-50/40' : ''}`}>
          <div className="flex items-center gap-1">
            <input type="number" min={0} defaultValue={pub[`${g.key}Units`]} title="Units received"
              onBlur={(e) => save(`${g.key}Units`, Math.max(0, parseInt(e.target.value || '0', 10)))}
              className="w-14 px-1.5 py-1.5 rounded-lg border border-slate-200 text-xs font-extrabold text-center tabular-nums focus:outline-none focus:border-blue-600" />
            <MoneyInput value={pub[`${g.key}Cost`]} onCommit={(v) => save(`${g.key}Cost`, v)} className="w-[70px]" />
            <MoneyInput value={pub[`${g.key}Price`]} onCommit={(v) => save(`${g.key}Price`, v)} className="w-[70px]" />
          </div>
          {g.key === 'sun' && !sunMatchesSat && (
            <button onClick={() => mutation.mutate({ sunCost: pub.satCost, sunPrice: pub.satPrice })}
              className="mt-1 text-[10px] font-bold text-indigo-700 hover:text-indigo-900 hover:underline"
              title="Copy Saturday's cost and price into Sunday">
              Same price as Saturday
            </button>
          )}
        </td>
      ))}
      <td className="px-2 py-2 text-center">
        <button onClick={() => mutation.mutate({ active: !pub.active })}
          className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border ${pub.active ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-slate-100 border-slate-200 text-slate-500'}`}>
          {pub.active ? 'Active' : 'Off'}
        </button>
      </td>
    </tr>
  )
}

function ScheduleEditor({ onClose }) {
  const qc = useQueryClient()
  const { data: pubs = [] } = useQuery({ queryKey: ['news', 'publications'], queryFn: getPublications })
  const [name, setName] = useState('')
  const [distributor, setDistributor] = useState('')
  const [error, setError] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['news'] })

  const add = useMutation({
    mutationFn: () => createPublication({ name: name.trim(), distributor: distributor.trim() }),
    onSuccess: () => { setName(''); setError(''); refresh() },
    onError: (e) => setError(typeof e.response?.data?.error === 'string' ? e.response.data.error : 'Could not add'),
  })
  const starter = useMutation({ mutationFn: addStarterPublications, onSuccess: refresh })

  // Fields save on blur; blur the focused one first so closing with Esc never
  // drops the edit in progress.
  const close = () => { document.activeElement?.blur(); setTimeout(onClose, 0) }
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const distributors = [...new Set(['Globe Direct', 'Hudson News', ...pubs.map((p) => p.distributor).filter(Boolean)])]

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-start justify-center p-4 overflow-y-auto print:hidden">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl mt-8">
        <div className="h-1.5 w-full rounded-t-2xl bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div>
            <p className="text-lg font-extrabold text-slate-900">Standing Draw Schedule</p>
            <p className="text-xs font-semibold text-slate-500">Defaults per publication. Each cell: units received · wholesale cost · cover price. Changes apply to days not yet saved.</p>
          </div>
          <button onClick={close} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Close"><X size={18} /></button>
        </div>
        <datalist id="news-distributors">{distributors.map((d) => <option key={d} value={d} />)}</datalist>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-700">
              <tr>
                <th className="px-2 py-2.5 text-left">Publication</th>
                <th className="px-2 py-2.5 text-left">Distributor</th>
                {TEMPLATE_GROUPS.map((g) => (
                  <th key={g.key} className="px-2 py-2.5 text-left">
                    {g.label}
                    <span className="block text-[9px] font-bold text-slate-400 normal-case tracking-normal">Units · Cost · Price</span>
                  </th>
                ))}
                <th className="px-2 py-2.5 text-center">Status</th>
              </tr>
            </thead>
            <tbody>
              {pubs.map((p) => <PubRow key={p.id} pub={p} distributors={distributors} />)}
              {pubs.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-sm font-semibold text-slate-400">No publications yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center gap-2 flex-wrap px-5 py-4 border-t border-slate-100">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New publication…"
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate()}
            className="w-52 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20" />
          <input value={distributor} onChange={(e) => setDistributor(e.target.value)} placeholder="Distributor…" list="news-distributors"
            className="w-44 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20" />
          <button disabled={!name.trim() || add.isPending} onClick={() => add.mutate()}
            className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold disabled:opacity-40">+ Add publication</button>
          <button disabled={starter.isPending} onClick={() => starter.mutate()}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">
            Add starter list
          </button>
          {starter.data && <span className="text-xs font-semibold text-slate-500">{starter.data.added.length ? `Added ${starter.data.added.length}` : 'All starter titles already listed'}</span>}
          {error && <span className="text-xs font-semibold text-rose-600">{error}</span>}
        </div>
      </div>
    </div>
  )
}

// ── Printable return slip ─────────────────────────────────────────────────────

function ReturnSlip({ date, sheet }) {
  const groups = returnSlip(sheet)
  const audit = sheet.mode === 'AUDIT'
  return (
    <div className="hidden print:block text-black">
      {groups.map((g) => (
        <section key={g.name} className="break-after-page p-6">
          <div className="flex items-start justify-between border-b-2 border-black pb-3 mb-4">
            <div>
              <p className="text-xl font-extrabold">Distributor Return Bundle Credit Slip</p>
              <p className="text-sm font-semibold mt-1">Distributor: {g.name}</p>
            </div>
            <div className="text-right text-sm font-semibold">
              <p>{prettyDate(date)}</p>
              <p className="text-xs">Pack Lottery store</p>
            </div>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black text-left">
                <th className="py-1.5">Masthead</th>
                <th className="py-1.5 text-right">Returned</th>
                {audit && <th className="py-1.5 text-right">Missing</th>}
                <th className="py-1.5 text-right">Cost / copy</th>
                <th className="py-1.5 text-right">Expected credit</th>
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.title} className="border-b border-gray-300">
                  <td className="py-1.5 font-semibold">{r.title}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.returns}</td>
                  {audit && <td className="py-1.5 text-right tabular-nums">{r.missing}</td>}
                  <td className="py-1.5 text-right tabular-nums">{fmt(r.cost)}</td>
                  <td className="py-1.5 text-right tabular-nums font-semibold">{fmt(r.credit)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-black font-extrabold">
                <td className="py-2">Total</td>
                <td className="py-2 text-right tabular-nums">{g.returns}</td>
                {audit && <td className="py-2 text-right tabular-nums">{g.missing}</td>}
                <td />
                <td className="py-2 text-right tabular-nums">{fmt(g.credit)}</td>
              </tr>
            </tfoot>
          </table>
          <div className="grid grid-cols-2 gap-10 mt-14 text-sm">
            <div className="border-t border-black pt-1">Driver signature</div>
            <div className="border-t border-black pt-1">Store signature</div>
          </div>
        </section>
      ))}
    </div>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function Newspapers() {
  const qc = useQueryClient()
  const [date, setDate] = useState(localToday)
  const [period, setPeriod] = useState('day')
  const [sheet, setSheet] = useState(null)      // { date, mode, saved, lines }
  const [saveState, setSaveState] = useState({ status: 'idle', at: null, error: '' })
  const [showSchedule, setShowSchedule] = useState(false)
  const timer = useRef(null)
  const pending = useRef(null)                  // { date, sheet } awaiting debounce
  const inFlight = useRef(false)                // a save request is on the wire
  const [editingPrice, setEditingPrice] = useState({}) // publicationId → true

  const { data: dayData, isLoading } = useQuery({ queryKey: ['news', 'day', date], queryFn: () => getNewsDay(date) })

  // Load a new date's sheet; on refetch of the same date only merge in
  // publications added since, so in-progress edits are never clobbered.
  useEffect(() => {
    if (!dayData) return
    setSheet((cur) => {
      const fresh = { date: dayData.date, mode: dayData.mode, saved: dayData.saved, lines: dayData.lines }
      if (!cur || cur.date !== dayData.date) return fresh
      // With no edit waiting or in flight, the server is the truth: this is
      // how an untouched pre-fill, or prices carried forward from a schedule
      // change, reach the open sheet.
      if (!pending.current && !inFlight.current) return fresh
      const have = new Set(cur.lines.map((l) => l.publicationId))
      const added = dayData.lines.filter((l) => !have.has(l.publicationId))
      const lines = cur.lines.map((l) => ({ ...l, publication: dayData.lines.find((d) => d.publicationId === l.publicationId)?.publication || l.publication }))
      return { ...cur, lines: [...lines, ...added] }
    })
  }, [dayData])

  const save = useMutation({
    mutationFn: ({ date: d, sheet: s }) => saveNewsDay(d, toPayload(s)),
    onMutate: () => { inFlight.current = true; setSaveState((p) => ({ ...p, status: 'saving' })) },
    onSettled: () => { inFlight.current = false },
    onSuccess: (res, { date: d }) => {
      setSaveState({ status: 'saved', at: res.updatedAt, error: '' })
      setSheet((cur) => (cur && cur.date === d ? { ...cur, saved: true } : cur))
      qc.invalidateQueries({ queryKey: ['news', 'range'] })
    },
    onError: (e) => {
      const msg = e.response?.data?.error
      setSaveState({ status: 'error', at: null, error: typeof msg === 'string' ? msg : 'Save failed — check connection' })
    },
  })

  function flush() {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    if (pending.current) { save.mutate(pending.current); pending.current = null }
  }
  function update(next) {
    setSheet(next)
    pending.current = { date: next.date, sheet: next }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flush, 700)
  }
  // Save any pending edit before leaving the date or the page.
  useEffect(() => flush, [date]) // eslint-disable-line react-hooks/exhaustive-deps

  const updateLine = (publicationId, patch) =>
    update({ ...sheet, lines: sheet.lines.map((l) => (l.publicationId === publicationId ? { ...l, ...patch } : l)) })

  // ── KPI period: saved days in range, with the live sheet standing in for
  // the selected day once it has been saved at least once.
  const range = periodRange(date, period)
  const { data: rangeDays = [] } = useQuery({
    queryKey: ['news', 'range', range.from, range.to],
    queryFn: () => getNewsRange(range.from, range.to),
  })
  const kpiDays = useMemo(() => {
    const others = rangeDays.filter((d) => d.date !== date)
    return sheet && sheet.date === date && sheet.saved ? [...others, sheet] : others
  }, [rangeDays, sheet, date])
  const t = summarize(kpiDays)
  const sheetTotals = sheet ? summarize([sheet]) : null
  const anyAudit = kpiDays.some((d) => d.mode === 'AUDIT')
  const slipGroups = sheet ? returnSlip(sheet) : []

  const ready = sheet && sheet.date === date
  const audit = ready && sheet.mode === 'AUDIT'
  const blankReturns = ready ? sheet.lines.filter((l) => l.returnCount == null).length : 0

  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'
  const td = 'px-3 py-2.5 text-right tabular-nums whitespace-nowrap'

  return (
    <div className="max-w-[1600px] w-full mx-auto">
      <div className="print:hidden">
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div className="flex items-start justify-between gap-4 flex-wrap mb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="w-3 h-7 rounded-full bg-gradient-to-b from-blue-600 to-indigo-600" />
              <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">Newspapers</h2>
            </div>
            <p className="text-slate-500 text-xs font-semibold mt-1 ml-[22px]">Morning delivery · evening returns · distributor credit</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => setShowSchedule(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">
              <Settings2 size={14} /> Standing schedule
            </button>
            <button onClick={() => window.print()} disabled={slipGroups.length === 0}
              title={slipGroups.length === 0 ? 'Enter returns to build a credit slip' : 'Print one slip per distributor'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-40">
              <Printer size={14} /> Print return slip
            </button>
          </div>
        </div>

        {/* ── Date + mode bar ────────────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center bg-white rounded-xl border border-slate-200 overflow-hidden">
              <button onClick={() => setDate((d) => shiftDate(d, -1))} className="px-2 py-1.5 hover:bg-slate-100 text-slate-500" aria-label="Previous day"><ChevronLeft size={16} /></button>
              <label className="flex items-center gap-1.5 px-2 text-xs font-extrabold text-slate-900 tabular-nums">
                <CalendarDays size={14} className="text-slate-400" />
                <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="bg-transparent focus:outline-none" />
              </label>
              <button onClick={() => setDate((d) => shiftDate(d, 1))} className="px-2 py-1.5 hover:bg-slate-100 text-slate-500" aria-label="Next day"><ChevronRight size={16} /></button>
            </div>
            {date !== localToday() && (
              <button onClick={() => setDate(localToday())} className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">Today</button>
            )}
            {dayData && (
              <span className={`px-2.5 py-1 rounded-lg border text-xs font-extrabold ${
                dayData.dayType === 'sun' ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                : dayData.dayType === 'sat' ? 'bg-sky-50 border-sky-200 text-sky-700'
                : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}>{DAY_TYPE_LABEL[dayData.dayType]} schedule</span>
            )}
            <span className="text-xs font-semibold text-slate-400">
              {saveState.status === 'saving' ? 'Saving…'
                : saveState.status === 'error' ? <span className="text-rose-600">{saveState.error}</span>
                : saveState.status === 'saved' ? `Saved ${new Date(saveState.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                : ready && sheet.saved ? 'Saved' : ''}
            </span>
          </div>
          {ready && (
            <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
              {[{ k: 'EASY', label: 'Easy mode' }, { k: 'AUDIT', label: 'POS audit' }].map((m) => (
                <button key={m.k} onClick={() => update({ ...sheet, mode: m.k })}
                  className={`px-3 py-1.5 rounded-lg transition-colors ${sheet.mode === m.k
                    ? `${m.k === 'AUDIT' ? 'bg-indigo-600' : 'bg-blue-600'} text-white font-extrabold shadow-sm`
                    : 'text-slate-700 font-bold hover:bg-white'}`}>
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* ── KPI period + cards ─────────────────────────────────────────── */}
        <div className="flex items-center gap-2 mb-3">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">Summary for</span>
          <div className="flex gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200/90 text-xs">
            {[{ k: 'day', l: 'Day' }, { k: 'week', l: 'Week' }, { k: 'month', l: 'Month' }].map((p) => (
              <button key={p.k} onClick={() => setPeriod(p.k)}
                className={`px-2.5 py-1 rounded-md ${period === p.k ? 'bg-white text-slate-900 font-extrabold shadow-sm' : 'text-slate-600 font-bold hover:bg-white/60'}`}>{p.l}</button>
            ))}
          </div>
          {period !== 'day' && <span className="text-xs font-semibold text-slate-400 tabular-nums">{range.from} → {range.to}</span>}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 mb-3 items-stretch">
          <KpiCard accent="bg-gradient-to-r from-emerald-500 to-blue-500" label="Total Newspaper Sale"
            badge={<Badge cls="bg-emerald-100 text-emerald-800">{pctText(t.sellThrough)} sell-through</Badge>}>
            <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(t.totalSale)}</p>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
              <div className="h-2 bg-emerald-500" style={{ width: `${(t.sellThrough ?? 0) * 100}%` }} />
            </div>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric label="Units received" value={t.received.toLocaleString()} />
              <Metric label="Units sold" value={t.sold.toLocaleString()} />
            </div>
          </KpiCard>

          <KpiCard accent="bg-gradient-to-r from-violet-500 to-sky-500" label="Distributor Refund Credit"
            badge={<Badge cls="bg-violet-100 text-violet-800">{t.returns.toLocaleString()} returned</Badge>}>
            <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(t.refund)}</p>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric label="Delivery cost" value={fmt(t.deliveryCost)} />
              <Metric label="Return rate" value={pctText(t.returnRate)} />
            </div>
          </KpiCard>

          <KpiCard accent="bg-gradient-to-r from-blue-600 to-indigo-600" label="Net Payable to Distributors">
            <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(t.netPayable)}</p>
            <ul className="space-y-1.5 mt-auto">
              {t.distributors.length === 0 && <li className="text-xs font-semibold text-slate-400">No completed lines yet</li>}
              {t.distributors.map((d) => (
                <li key={d.name}>
                  <div className="flex justify-between text-xs">
                    <span className={`font-bold ${d.name === 'Unassigned' ? 'text-slate-400 italic' : 'text-slate-700'}`}>{d.name}</span>
                    <span className="font-extrabold text-slate-900 tabular-nums">{fmt(d.netPayable)}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden mt-0.5">
                    <div className="h-1.5 bg-indigo-500" style={{ width: `${t.netPayable > 0 ? Math.max(0, (d.netPayable / t.netPayable) * 100) : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </KpiCard>

          <KpiCard
            accent={t.profit < 0 ? 'bg-gradient-to-r from-rose-500 to-rose-400' : 'bg-gradient-to-r from-emerald-500 to-emerald-400'}
            label="Net Newspaper Profit"
            badge={<Badge cls={t.margin == null ? 'bg-slate-100 text-slate-600' : t.profit < 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}>{pctText(t.margin)} margin</Badge>}>
            <p className={`text-3xl font-extrabold tracking-tight tabular-nums ${t.profit < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{fmt(t.profit)}</p>
            <div className="grid grid-cols-2 gap-3 mt-auto">
              <Metric label="Avg profit / paper" value={fmt(t.profitPerCopy)} />
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Missing shrinkage</p>
                {!anyAudit ? (
                  <p className="text-xs font-bold text-slate-400 mt-1">Not audited</p>
                ) : t.missing > 0 ? (
                  <p className="mt-0.5"><Badge cls="bg-amber-100 text-amber-800">{t.missing} missing · credited</Badge></p>
                ) : (
                  <p className="mt-0.5"><Badge cls="bg-emerald-100 text-emerald-800">None missing</Badge></p>
                )}
              </div>
            </div>
          </KpiCard>
        </div>

        {(t.pending > 0 || t.overCounts > 0) && (
          <div className="flex flex-wrap gap-2 mb-4">
            {t.pending > 0 && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-600">
                {t.pending} line{t.pending !== 1 ? 's' : ''} awaiting end-of-day figures — counted in delivery cost only
              </span>
            )}
            {t.overCounts > 0 && (
              <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-[11px] font-bold text-rose-700">
                <AlertTriangle size={12} /> {t.overCounts} over-count{t.overCounts !== 1 ? 's' : ''}: returns + POS sold exceed copies received
              </span>
            )}
          </div>
        )}

        {/* ── Daily sheet ─────────────────────────────────────────────────── */}
        {isLoading || !ready ? (
          <p className="text-slate-400 text-sm">Loading…</p>
        ) : sheet.lines.length === 0 ? (
          <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center">
            <p className="text-sm font-extrabold text-slate-900">No publications on the standing schedule</p>
            <p className="text-xs font-semibold text-slate-500 mt-1">Add the papers you carry with their weekday, Saturday and Sunday defaults.</p>
            <button onClick={() => setShowSchedule(true)} className="mt-4 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold">Open standing schedule</button>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
            <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
              <div>
                <p className="text-sm font-extrabold text-slate-900">{prettyDate(date)}</p>
                <p className="text-[11px] font-semibold text-slate-500">
                  {audit ? 'Morning: confirm received · Evening: enter returns and POS units sold' : 'Morning: confirm received · Evening: enter returns'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!sheet.saved && (
                  <button onClick={() => update({ ...sheet })}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold">
                    Confirm delivery as scheduled
                  </button>
                )}
                {sheet.saved && blankReturns > 0 && (
                  <button onClick={() => update({ ...sheet, lines: sheet.lines.map((l) => (l.returnCount == null ? { ...l, returnCount: 0 } : l)) })}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">
                    Set {blankReturns} blank return{blankReturns !== 1 ? 's' : ''} to 0
                  </button>
                )}
              </div>
            </div>
            {!sheet.saved && (
              <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-[11px] font-bold text-amber-800">
                Pre-filled from the {DAY_TYPE_LABEL[dayData.dayType]} schedule — not saved until you confirm or change something.
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                  <tr>
                    <th className={`${th} text-left`}>Publication</th>
                    <th className={`${th} text-center`}>Received</th>
                    <th className={`${th} text-right`}>Cost / unit</th>
                    <th className={`${th} text-right`}>Sale price</th>
                    <th className={`${th} text-center`}>Returns</th>
                    {audit && <th className={`${th} text-center`}>POS sold</th>}
                    {audit && <th className={`${th} text-center`}>Missing</th>}
                    <th className={`${th} text-right`}>Units sold</th>
                    <th className={`${th} text-right`}>Refund</th>
                    <th className={`${th} text-right`}>Total sale</th>
                    <th className={`${th} text-right`}>Net profit</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.lines.map((l) => {
                    const c = computeLine(l, sheet.mode)
                    const accent = c.pending ? 'border-l-transparent' : c.overCount ? 'border-l-rose-500' : c.missing > 0 ? 'border-l-amber-400' : 'border-l-emerald-500'
                    return (
                      <tr key={l.publicationId} className={`border-b border-slate-100 border-l-4 ${accent} ${c.overCount ? 'bg-rose-50/60' : ''}`}>
                        <td className="px-3 py-2.5">
                          <p className="text-sm font-extrabold text-slate-900 whitespace-nowrap">{l.publication.name}</p>
                          <p className="text-[11px] font-semibold text-slate-500">{l.distributor || l.publication.distributor || 'No distributor'}</p>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <Stepper value={l.unitsReceived} onChange={(v) => updateLine(l.publicationId, {
                            unitsReceived: v,
                            returnCount: l.returnCount != null ? Math.min(l.returnCount, v) : null,
                            posUnitsSold: l.posUnitsSold != null ? Math.min(l.posUnitsSold, v) : null,
                          })} />
                        </td>
                        <td className="px-3 py-2.5">
                          <PriceCell value={l.costPerUnit} scheduleValue={l.publication[`${dayData.dayType}Cost`]} onCommit={(v) => updateLine(l.publicationId, { costPerUnit: v })} />
                        </td>
                        <td className="px-3 py-2.5">
                          <PriceCell value={l.salePrice} scheduleValue={l.publication[`${dayData.dayType}Price`]} onCommit={(v) => updateLine(l.publicationId, { salePrice: v })} />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <Stepper value={l.returnCount} nullable max={l.unitsReceived} tone="amber" onChange={(v) => updateLine(l.publicationId, { returnCount: v })} />
                        </td>
                        {audit && (
                          <td className="px-3 py-2.5 text-center">
                            <Stepper value={l.posUnitsSold} nullable max={l.unitsReceived} onChange={(v) => updateLine(l.publicationId, { posUnitsSold: v })} />
                          </td>
                        )}
                        {audit && (
                          <td className="px-3 py-2.5 text-center">
                            {c.pending ? <span className="text-slate-300 font-bold">—</span>
                              : c.overCount ? <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-700 text-xs font-extrabold">Over-count</span>
                              : c.missing > 0 ? <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-xs font-extrabold tabular-nums">{c.missing}</span>
                              : <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700 text-xs font-extrabold">0</span>}
                          </td>
                        )}
                        <td className={`${td} text-sm font-extrabold`}>
                          {c.pending ? <span className="text-[11px] font-bold text-slate-400">pending</span>
                            : <span className="inline-flex min-w-[28px] justify-center px-2 py-0.5 rounded-md bg-violet-100 text-violet-900 text-xs">{c.sold}</span>}
                        </td>
                        <td className={`${td} text-sm font-bold ${c.refund ? 'text-violet-700' : 'text-slate-300'}`}>{fmt(c.refund)}</td>
                        <td className={`${td} text-sm font-extrabold ${c.totalSale == null ? 'text-slate-300' : 'text-slate-900'}`}>{fmt(c.totalSale)}</td>
                        <td className={`${td} text-sm font-extrabold ${c.profit == null ? 'text-slate-300' : c.profit < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{fmt(c.profit)}</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot className="bg-slate-900 text-white">
                  <tr>
                    <td className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider">Day total</td>
                    <td className="px-3 py-3 text-center text-sm font-extrabold tabular-nums">{sheetTotals.received}</td>
                    <td className="px-3 py-3 text-right text-[11px] font-bold text-slate-400 whitespace-nowrap" colSpan={2}>Delivery {fmt(sheetTotals.deliveryCost)}</td>
                    <td className="px-3 py-3 text-center text-sm font-extrabold tabular-nums">{sheetTotals.returns}</td>
                    {audit && <td />}
                    {audit && <td className="px-3 py-3 text-center text-sm font-extrabold tabular-nums text-amber-300">{sheetTotals.missing}</td>}
                    <td className={`${td} py-3 font-extrabold`}>{sheetTotals.sold}</td>
                    <td className={`${td} py-3 font-bold text-violet-300`}>{fmt(sheetTotals.refund)}</td>
                    <td className={`${td} py-3 font-extrabold`}>{fmt(sheetTotals.totalSale)}</td>
                    <td className={`${td} py-3 font-extrabold ${sheetTotals.profit < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{fmt(sheetTotals.profit)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </div>

      {ready && <ReturnSlip date={date} sheet={sheet} />}
      {showSchedule && <ScheduleEditor onClose={() => { setShowSchedule(false); qc.invalidateQueries({ queryKey: ['news'] }) }} />}
    </div>
  )
}
