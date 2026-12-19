import { useRef, useState, useEffect } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Pencil, Download, ArrowLeft } from 'lucide-react'
import { getShifts, getShiftPackStates, commitShift, exportCsv, renameShift, scanTicket, setStartTicket, updateReconciliation, addBookSale, removeBookSale, lookupGame } from '../api/shifts'
import { getDummies } from '../api/settings_dummies'
import useSettlementSync from '../hooks/useSettlementSync'
import { isError } from '../components/FlagBadge'
import StatusPill, { Tooltip, statusMeta } from '../components/StatusPill'
import { useAuth } from '../context/AuthContext'
import ShiftNameBadge from '../components/ShiftNameBadge'
import { shiftName } from '../lib/shiftName'
import DayDate from '../components/DayDate'

function extractFromBarcode(raw) {
  const trimmed = raw.trim()
  if (trimmed.length >= 13) return trimmed.substring(10, 13).replace(/^0+/, '') || '0'
  return trimmed
}
function isBarcode(raw) { return raw.trim().length >= 13 }
function fmt(n) { return n != null ? `$${Number(n).toFixed(2)}` : '—' }
function toNum(v) { return v === '' || v == null ? null : parseFloat(v) }
const shortDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const settlementTip = (s) => `${s.gameName} · book ${s.packNumber}\n${s.reason}\nPack value ${fmt(s.packValue)} · commission ${fmt(s.commission)}`

// ── KPI pill ──────────────────────────────────────────────────────────────────

const KPI_THEMES = {
  blue:    { box: 'bg-blue-50/90 border-blue-200/90',       dot: 'bg-blue-600',    label: 'text-blue-700',    value: 'text-slate-900' },
  violet:  { box: 'bg-violet-50/90 border-violet-200/90',   dot: 'bg-violet-600',  label: 'text-violet-700',  value: 'text-slate-900' },
  emerald: { box: 'bg-emerald-50 border-emerald-200',       dot: 'bg-emerald-600', label: 'text-emerald-800', value: 'text-emerald-700' },
  rose:    { box: 'bg-rose-50 border-rose-200',             dot: 'bg-rose-600',    label: 'text-rose-700',    value: 'text-rose-700' },
}

function KpiPill({ label, value, theme }) {
  const t = KPI_THEMES[theme]
  return (
    <div className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border ${t.box}`}>
      <span className={`w-2 h-2 rounded-full ${t.dot}`} />
      <span className={`text-xs font-bold uppercase tracking-wider ${t.label}`}>{label}</span>
      <span className={`text-base font-extrabold tabular-nums ${t.value}`}>{value}</span>
    </div>
  )
}

// ── Filter bar ────────────────────────────────────────────────────────────────

const FILTER_STYLES = {
  all:       { active: 'bg-blue-600 text-white',    idle: 'text-slate-700 hover:bg-white',       pill: 'bg-slate-200 text-slate-700' },
  errors:    { active: 'bg-rose-600 text-white',    idle: 'text-rose-700 hover:bg-rose-50',       pill: 'bg-rose-100 text-rose-700' },
  warnings:  { active: 'bg-amber-500 text-white',   idle: 'text-amber-800 hover:bg-amber-50',     pill: 'bg-amber-100 text-amber-800' },
  ok:        { active: 'bg-emerald-600 text-white', idle: 'text-emerald-800 hover:bg-emerald-50', pill: 'bg-emerald-100 text-emerald-800' },
  unscanned: { active: 'bg-slate-800 text-white',   idle: 'text-slate-700 hover:bg-white',        pill: 'bg-slate-200 text-slate-700' },
}

function FilterBar({ filter, onFilter, search, onSearch, counts }) {
  const filters = [
    { key: 'all',       label: 'All',       count: counts.all },
    { key: 'errors',    label: 'Errors',    count: counts.errors },
    { key: 'warnings',  label: 'Warnings',  count: counts.warnings },
    { key: 'ok',        label: 'OK',        count: counts.ok },
    { key: 'unscanned', label: 'Unscanned', count: counts.unscanned },
  ]
  return (
    <div className="flex items-center gap-3 flex-wrap mb-4">
      <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
        {filters.map((f) => {
          const isActive = filter === f.key
          const st = FILTER_STYLES[f.key]
          return (
            <button
              key={f.key}
              onClick={() => onFilter(f.key)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors ${
                isActive ? `${st.active} font-extrabold shadow-sm` : `${st.idle} font-bold`
              }`}
            >
              {f.label}
              <span className={`px-1.5 rounded-md text-[11px] font-extrabold tabular-nums ${
                isActive ? 'bg-white/25 text-white' : st.pill
              }`}>
                {f.count}
              </span>
            </button>
          )
        })}
      </div>
      <div className="flex items-center gap-1">
        <input
          className="w-44 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
          placeholder="Search pack #…"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
        {search && (
          <button
            className="text-slate-400 hover:text-slate-600 text-sm px-1"
            onClick={() => onSearch('')}
            title="Clear search"
          >✕</button>
        )}
      </div>
    </div>
  )
}

// ── Table cell helpers ────────────────────────────────────────────────────────

function pricePillClass(value) {
  if (value >= 50)  return 'bg-amber-100 text-amber-900 border-amber-300'
  if (value === 30) return 'bg-violet-100 text-violet-900 border-violet-300'
  if (value === 20) return 'bg-emerald-100 text-emerald-900 border-emerald-300'
  if (value === 10) return 'bg-sky-100 text-sky-900 border-sky-300'
  if (value === 5)  return 'bg-orange-100 text-orange-900 border-orange-300'
  return 'bg-slate-100 text-slate-800 border-slate-300'
}

function FlagPill({ flag }) {
  const { label, Icon, tip } = statusMeta(flag)
  const cls = flag === 'OK' ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
    : isError(flag)         ? 'bg-rose-100 text-rose-700 border-rose-300'
    : 'bg-amber-100 text-amber-900 border-amber-300'
  return (
    <Tooltip text={tip}>
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${cls}`}>
        {Icon && <Icon size={11} strokeWidth={2.5} className="flex-shrink-0" />}
        {label}
      </span>
    </Tooltip>
  )
}

// ── Reconciliation panel ──────────────────────────────────────────────────────

function ReconField({ label, value, onChange, onBlur, isClosed, displayValue, emphasis = false }) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <label className={`text-xs whitespace-nowrap ${emphasis ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-600'}`}>{label}</label>
      {isClosed ? (
        <span className={`text-xs tabular-nums ${emphasis ? 'font-extrabold text-indigo-900' : 'font-bold text-slate-800'}`}>{displayValue}</span>
      ) : (
        <input
          className={`w-28 px-2 py-1 rounded-lg border text-xs text-right tabular-nums focus:outline-none focus:ring-4 ${
            emphasis
              ? 'bg-indigo-50/60 border-indigo-300 font-extrabold text-indigo-900 focus:border-indigo-600 focus:ring-indigo-500/20'
              : 'bg-white border-slate-200 font-bold text-slate-900 focus:border-blue-600 focus:ring-blue-500/20'
          }`}
          type="number"
          step="0.01"
          placeholder="0.00"
          value={value}
          onChange={onChange}
          onBlur={onBlur}
        />
      )}
    </div>
  )
}

// Whole books sold over the counter. Entered by game number, or by scanning
// any ticket from the book (the barcode carries game, book, price and size).
// Amount = book size × ticket price, added to Instant Sale.
function bookLabel(b) {
  if (b.gameNumber) {
    return `Game ${b.gameNumber}${b.gameName ? ` · ${b.gameName}` : ''} · $${b.ticketValue} × ${b.packSize}${b.bookNumber ? ` · book ${b.bookNumber}` : ''}`
  }
  const p = b.pack // entries recorded by bin before game-number entry
  return p ? `${p.packId}${p.gameName ? ` · ${p.gameName}` : ''} · $${b.ticketValue} × ${b.packSize}` : `$${b.ticketValue} × ${b.packSize}`
}

// What's in the bin: this shift's scanned book, else the bin's current book
// from its last committed scan (server-derived), else the bin's own label.
function binSubtitle(ps) {
  const b = ps.book
  if (b?.empty) return 'Empty bin'
  if (b?.gameNumber) return b.name || `Game ${b.gameNumber}`
  return ps.pack.gameName || `$${ps.pack.ticketValue.toFixed(0)} Pack`
}
function binTitle(ps) {
  const b = ps.book
  if (b?.empty) return `Empty since ${b.since}${b.wasGameNumber ? ` — was ${b.wasName || `game ${b.wasGameNumber}`}` : ''}`
  if (b?.gameNumber) return `Game ${b.gameNumber}${b.name ? ` · ${b.name}` : ''} · book ${b.bookNumber}${b.source === 'scan' ? ' (scanned this shift)' : b.since ? ` · in this bin since ${b.since}` : ''} — bin ${ps.pack.gameName || ''} $${ps.pack.ticketValue} × ${ps.pack.packSize}`
  return `${ps.pack.gameName || ''} $${ps.pack.ticketValue} × ${ps.pack.packSize}`
}

function parseScan(raw) {
  const b = raw.trim()
  if (!/^\d{13,}$/.test(b)) return null
  const n = (x) => (x && /^\d+$/.test(x) ? parseInt(x, 10) : null)
  return { gameNumber: b.slice(0, 3), bookNumber: b.slice(3, 10), ticketPrice: n(b.slice(13, 15)), bookSize: n(b.slice(15, 18)) }
}

function OutstandingBooks({ shiftId, bookSales, isClosed }) {
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [entry, setEntry] = useState('')
  const [preview, setPreview] = useState(null) // { payload, gameNumber, name, ticketPrice, bookSize, bookNumber, needsDetails }
  const [manual, setManual] = useState({ price: '', size: '' })
  const [error, setError] = useState('')
  const [looking, setLooking] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['shifts', shiftId, 'packstates'] })
  const reset = () => { setEntry(''); setPreview(null); setManual({ price: '', size: '' }); setError('') }

  const addMutation = useMutation({
    mutationFn: (payload) => addBookSale(shiftId, payload),
    onSuccess: () => { setAdding(false); reset(); refresh() },
    onError: (e) => setError(e.response?.data?.error || 'Could not add book'),
  })
  const removeMutation = useMutation({
    mutationFn: (saleId) => removeBookSale(shiftId, saleId),
    onSuccess: () => { setError(''); refresh() },
    onError: (e) => setError(e.response?.data?.error || 'Could not remove book'),
  })

  async function resolve() {
    const v = entry.trim()
    setError('')
    if (!v) return
    const scan = parseScan(v)
    if (scan) {
      if (scan.gameNumber === '000') return setError('That’s an empty-bin card, not a real book.')
      setLooking(true)
      const game = await lookupGame(scan.gameNumber).catch(() => null)
      setLooking(false)
      const ticketPrice = scan.ticketPrice || game?.ticketPrice
      const bookSize = scan.bookSize || game?.bookSize
      return setPreview({ payload: { barcode: v }, gameNumber: scan.gameNumber, bookNumber: scan.bookNumber, name: game?.name, ticketPrice, bookSize, needsDetails: !ticketPrice || !bookSize })
    }
    if (!/^\d{1,3}$/.test(v)) return setError('Type a game number (e.g. 521) or scan a ticket from the book.')
    if (/^0+$/.test(v)) return setError('Game 000 is the empty-bin card, not a real game.')
    setLooking(true)
    try {
      const game = await lookupGame(v)
      setPreview({ payload: { gameNumber: game.gameNumber }, ...game, needsDetails: !game.ticketPrice || !game.bookSize })
    } catch (e) {
      setError(e.response?.data?.error || 'Could not look up that game')
    } finally { setLooking(false) }
  }

  function confirm() {
    if (!preview.needsDetails) return addMutation.mutate(preview.payload)
    const price = parseFloat(manual.price), size = parseInt(manual.size, 10)
    if (!(price > 0) || !(size > 0)) return setError('Enter the ticket price and tickets per book.')
    addMutation.mutate({ gameNumber: preview.gameNumber, ticketPrice: price, bookSize: size })
  }

  if (isClosed && bookSales.length === 0) return null
  const showEntry = !isClosed && (adding || bookSales.length === 0)
  const previewPrice = preview?.needsDetails ? parseFloat(manual.price) : preview?.ticketPrice
  const previewSize = preview?.needsDetails ? parseInt(manual.size, 10) : preview?.bookSize
  const previewAmount = previewPrice > 0 && previewSize > 0 ? previewPrice * previewSize : null

  return (
    <div className="pt-1">
      <div className="flex items-center justify-between py-0.5">
        <span className="text-xs font-semibold text-slate-600">
          Outstanding Sold Book {!isClosed && <span className="font-normal text-slate-400">(optional)</span>}
        </span>
        {!isClosed && bookSales.length > 0 && !adding && (
          <button
            className="text-xs font-extrabold text-emerald-700 hover:text-emerald-900 px-1.5 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
            onClick={() => setAdding(true)}
            title="Add another sold book"
          >+</button>
        )}
      </div>

      {bookSales.map((b) => (
        <div key={b.id} className="flex items-center justify-between gap-2 py-0.5 pl-2">
          <span className="text-[11px] font-semibold text-slate-500 truncate" title={bookLabel(b)}>{bookLabel(b)}</span>
          <span className="flex items-center gap-1 flex-shrink-0">
            <span className="text-xs font-extrabold text-emerald-700 tabular-nums">{fmt(b.amount)}</span>
            {!isClosed && (
              <button
                className="text-slate-300 hover:text-rose-500 text-xs px-0.5"
                onClick={() => removeMutation.mutate(b.id)}
                disabled={removeMutation.isPending}
                title="Remove this book"
              >✕</button>
            )}
          </span>
        </div>
      ))}

      {showEntry && !preview && (
        <div className="flex items-center gap-1 pl-2 py-0.5">
          <input
            className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 tabular-nums placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
            placeholder="Game # or scan a ticket…"
            value={entry}
            autoFocus={adding}
            onChange={(e) => { setEntry(e.target.value); setError('') }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); resolve() } }}
          />
          <button onClick={resolve} disabled={!entry.trim() || looking}
            className="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 disabled:opacity-40">
            {looking ? '…' : 'Find'}
          </button>
          {adding && (
            <button className="text-slate-400 hover:text-slate-600 text-xs px-1" onClick={() => { setAdding(false); reset() }} title="Cancel">✕</button>
          )}
        </div>
      )}

      {preview && (
        <div className="ml-2 my-1 p-2 rounded-xl border border-emerald-200 bg-emerald-50/60">
          <p className="text-xs font-extrabold text-slate-900">
            Game {preview.gameNumber}{preview.name ? ` · ${preview.name}` : ''}
          </p>
          {preview.bookNumber && <p className="text-[10px] font-semibold text-slate-500 tabular-nums">Book {preview.bookNumber}</p>}
          {preview.needsDetails ? (
            <div className="mt-1.5">
              <p className="text-[10px] font-bold text-amber-800 mb-1">
                {preview.portalError ? 'Lottery portal unreachable right now' : 'Not found on the lottery portal'} — enter it once and the app will remember it.
              </p>
              <div className="flex items-center gap-1">
                <span className="text-[11px] font-bold text-slate-500">$</span>
                <input type="number" min="0" step="1" placeholder="Price" value={manual.price} onChange={(e) => setManual((m) => ({ ...m, price: e.target.value }))}
                  className="w-16 px-1.5 py-1 rounded-lg border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600" />
                <span className="text-[11px] font-bold text-slate-500">×</span>
                <input type="number" min="1" step="1" placeholder="Tickets" value={manual.size} onChange={(e) => setManual((m) => ({ ...m, size: e.target.value }))}
                  className="w-20 px-1.5 py-1 rounded-lg border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600" />
              </div>
            </div>
          ) : (
            <p className="text-[11px] font-semibold text-slate-600 tabular-nums">${preview.ticketPrice} × {preview.bookSize} tickets</p>
          )}
          <div className="flex items-center justify-between gap-2 mt-2">
            <button onClick={reset} className="text-[11px] font-bold text-slate-500 hover:text-slate-800">Back</button>
            <button onClick={confirm} disabled={addMutation.isPending || (preview.needsDetails && !previewAmount)}
              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold disabled:opacity-40 tabular-nums">
              Add {previewAmount ? fmt(previewAmount) : ''}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-rose-600 text-[11px] font-semibold pl-2">{error}</p>}
    </div>
  )
}

function ReconciliationPanel({ shift, shiftId, isClosed, scannedSale, bookSales, onCommit, canCommit }) {
  const qc = useQueryClient()
  const bookTotal   = bookSales.reduce((s, b) => s + b.amount, 0)
  const [fields, setFields] = useState({
    onlineSale:       shift.onlineSale       ?? '',
    onlineCash:       shift.onlineCash       ?? '',
    instantCash:      shift.instantCash      ?? '',
    actualCashOnHand: shift.actualCashOnHand ?? '',
  })

  const saveMutation = useMutation({
    mutationFn: (data) => updateReconciliation(shiftId, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['shifts', shiftId, 'packstates'] }),
  })

  function handleBlur() {
    saveMutation.mutate({
      onlineSale:       toNum(fields.onlineSale),
      onlineCash:       toNum(fields.onlineCash),
      instantCash:      toNum(fields.instantCash),
      actualCashOnHand: toNum(fields.actualCashOnHand),
    })
  }
  function setField(name) { return (e) => setFields((p) => ({ ...p, [name]: e.target.value })) }

  // Totals and short/over come from the server (lib/reconcile.js) — the same
  // figures the Shifts list shows. They refresh after a field is saved (on
  // blur), so while an edit is unsaved the panel says it's updating.
  const r = shift.reconciliation || {}
  const instantSale = r.instantSale ?? scannedSale + bookTotal
  const { totalSale, totalCash, expectedCOH, overShort: overallTotal } = r
  const unsaved = ['onlineSale', 'onlineCash', 'instantCash', 'actualCashOnHand']
    .some((k) => toNum(fields[k]) !== (shift[k] ?? null))
  const updating = !isClosed && (unsaved || saveMutation.isPending)

  const overall = r.status === 'BALANCED' ? { card: 'border-emerald-200 bg-emerald-50/70', pill: 'bg-emerald-600 text-white', value: 'text-emerald-700', label: 'BALANCED' }
    : r.status === 'OVER'                 ? { card: 'border-amber-200 bg-amber-50/80',     pill: 'bg-amber-500 text-white',   value: 'text-amber-800',   label: 'OVER' }
    : r.status === 'SHORT'                ? { card: 'border-rose-200 bg-rose-50/80',       pill: 'bg-rose-600 text-white',    value: 'text-rose-700',    label: 'SHORT' }
    : { card: 'border-slate-200 bg-slate-50', pill: 'bg-slate-200 text-slate-700', value: 'text-slate-400', label: 'PENDING' }

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
      <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />

      {/* Panel header */}
      <div className="px-4 py-3 border-b border-slate-100">
        <p className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Reconciliation</p>
      </div>

      <div className="p-4 space-y-4">
        {/* Sales */}
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600 mb-2">Sales</p>
          <div className="space-y-1">
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs font-semibold text-slate-600">Instant Sale</span>
              <span className="text-base font-extrabold text-emerald-600 tabular-nums">{fmt(instantSale)}</span>
            </div>
            {bookTotal > 0 && (
              <div className="flex items-center justify-between pl-2 text-[11px] font-semibold text-slate-400 tabular-nums">
                <span>Scanned {fmt(scannedSale)} + Books {fmt(bookTotal)}</span>
              </div>
            )}
            <ReconField
              label="Online Sale"
              value={fields.onlineSale}
              onChange={setField('onlineSale')}
              onBlur={handleBlur}
              isClosed={isClosed}
              displayValue={fmt(toNum(fields.onlineSale))}
            />
            <OutstandingBooks shiftId={shiftId} bookSales={bookSales} isClosed={isClosed} />
          </div>
        </div>

        <div className="border-t border-dashed border-slate-200" />

        {/* Cash */}
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 mb-2">Cash</p>
          <div className="space-y-1">
            <ReconField label="Online Cash" value={fields.onlineCash} onChange={setField('onlineCash')} onBlur={handleBlur} isClosed={isClosed} displayValue={fmt(toNum(fields.onlineCash))} />
            <ReconField label="Instant Cash" value={fields.instantCash} onChange={setField('instantCash')} onBlur={handleBlur} isClosed={isClosed} displayValue={fmt(toNum(fields.instantCash))} />
            <ReconField label="Actual COH" value={fields.actualCashOnHand} onChange={setField('actualCashOnHand')} onBlur={handleBlur} isClosed={isClosed} displayValue={fmt(toNum(fields.actualCashOnHand))} emphasis />
          </div>
        </div>

        <div className="border-t border-dashed border-slate-200" />

        {/* Computed totals */}
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-violet-600 mb-2">Totals</p>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between font-semibold text-slate-600">
              <span>Total Sale</span>
              <span className="font-bold text-slate-900 tabular-nums">{fmt(totalSale)}</span>
            </div>
            <div className="flex justify-between font-semibold text-slate-600">
              <span>Total Cash</span>
              <span className="font-bold text-slate-900 tabular-nums">{fmt(totalCash)}</span>
            </div>
            <div className="flex justify-between font-semibold text-slate-600">
              <span>Expected COH</span>
              <span className="font-extrabold text-blue-700 tabular-nums">{fmt(expectedCOH)}</span>
            </div>
          </div>
        </div>

        {/* Overall Total — prominent display */}
        <div className={`rounded-2xl p-4 border-2 tabular-nums ${overall.card}`}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                Overall Total {updating && <span className="normal-case tracking-normal font-semibold text-slate-400">· updating…</span>}
              </p>
              <p className={`text-2xl font-extrabold tabular-nums mt-0.5 ${overall.value}`}>
                {overallTotal != null
                  ? (overallTotal > 0 ? `+${fmt(overallTotal)}` : fmt(overallTotal))
                  : '—'}
              </p>
            </div>
            <span className={`text-[11px] font-extrabold tracking-wider px-2.5 py-1 rounded-full ${overall.pill}`}>{overall.label}</span>
          </div>
        </div>

        {!isClosed && canCommit && (
          <button
            className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-sm font-extrabold shadow-md shadow-blue-600/20 transition"
            onClick={onCommit}
          >
            Review &amp; Commit →
          </button>
        )}

        {saveMutation.isError && (
          <p className="text-rose-600 text-xs font-semibold text-center">Save failed — check connection</p>
        )}
      </div>
    </div>
  )
}

// ── Shift name (editable while open) ──────────────────────────────────────────
// The name is just a label, so it can be fixed while the shift is open (by
// anyone who can create shifts). Committed shifts must be reopened first.

function ShiftNameEditor({ shift, shiftId, canEdit }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const mutation = useMutation({
    mutationFn: (n) => renameShift(shiftId, n),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['shifts'] }); setEditing(false); setError('') },
    onError: (e) => setError(e.response?.data?.error || 'Could not rename'),
  })
  const start = () => { setName(shift.shiftTag); setError(''); setEditing(true) }
  const save = () => {
    const n = name.trim()
    if (!n) return setError('Name is required')
    if (n === shift.shiftTag) return setEditing(false)
    mutation.mutate(n)
  }

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1">
        <ShiftNameBadge tag={shift.shiftTag} className="px-2.5 py-0.5 text-xs" />
        {canEdit && (
          <button onClick={start} title="Rename shift" aria-label="Rename shift"
            className="p-1 rounded-md text-slate-300 hover:text-blue-600 hover:bg-blue-50 transition-colors">
            <Pencil size={12} strokeWidth={2.5} />
          </button>
        )}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      <input
        autoFocus
        value={name}
        maxLength={100}
        onChange={(e) => { setName(e.target.value); setError('') }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); save() }
          if (e.key === 'Escape') setEditing(false)
        }}
        placeholder="Shift name"
        className="w-52 px-2.5 py-1 rounded-lg border border-blue-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
      />
      <button onClick={save} disabled={mutation.isPending}
        className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold disabled:opacity-50">
        {mutation.isPending ? 'Saving…' : 'Save'}
      </button>
      <button onClick={() => setEditing(false)} disabled={mutation.isPending}
        className="px-2 py-1 rounded-lg text-xs font-bold text-slate-500 hover:text-slate-800">Cancel</button>
      {error && <span className="text-rose-600 text-xs font-semibold">{error}</span>}
    </span>
  )
}

// ── Commit dialog ─────────────────────────────────────────────────────────────
// Final review before locking the shift: totals, anything blocking the commit,
// and a note for every flagged pack (required for errors, optional for
// warnings). Notes live in the parent so closing the dialog doesn't lose them.

function CommitDialog({ shift, shiftId, packStates, instantSale, totalUnits, scannedCount, overrides, setOverrides, onClose }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [error, setError] = useState('')

  const day = { from: shift.date, to: shift.date }
  const { data: allShifts = [] } = useQuery({ queryKey: ['shifts', 'list', day], queryFn: () => getShifts(day) })
  const openEarlier = allShifts.filter((s) => s.date === shift.date && s.status === 'OPEN' && s.id < shiftId)

  const flagged = packStates
    .filter((ps) => (ps.flags || []).length > 0)
    .sort((a, b) => Number(b.flags.some(isError)) - Number(a.flags.some(isError)))
  const needsNote = flagged.filter((ps) => ps.flags.some(isError) && !overrides[ps.id]?.trim())
  const unscanned = packStates.length - scannedCount

  const commitMutation = useMutation({
    mutationFn: () => commitShift(shiftId, packStates.map((ps) => ({
      packStateId: ps.id,
      overrideReason: overrides[ps.id]?.trim() || null,
    }))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['shifts'] })
      navigate('/shifts')
    },
    onError: (e) => setError(e.response?.data?.error || 'Commit failed'),
  })
  const pending = commitMutation.isPending

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape' && !pending) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pending, onClose])

  const blocked = openEarlier.length > 0 || needsNote.length > 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[2px]" onMouseDown={(e) => { if (e.target === e.currentTarget && !pending) onClose() }}>
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-2xl border border-slate-200/90 shadow-2xl overflow-hidden">
        <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500 shrink-0" />

        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4 shrink-0">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900 tracking-tight">Commit shift</h3>
            <div className="flex items-center gap-2 text-xs text-slate-500 font-semibold mt-0.5">
              <DayDate date={shift.date} />
              <ShiftNameBadge tag={shift.shiftTag} />
            </div>
          </div>
          <button className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1" onClick={onClose} disabled={pending} title="Close">✕</button>
        </div>

        <div className="px-5 py-4 space-y-4 overflow-y-auto">
          {/* Totals */}
          <div className="flex gap-2 flex-wrap">
            <KpiPill theme="blue" label="Scanned" value={`${scannedCount} / ${packStates.length}`} />
            <KpiPill theme="violet" label="Units" value={totalUnits} />
            <KpiPill theme="emerald" label="Instant Sale" value={fmt(instantSale)} />
          </div>

          {/* Blockers & notices */}
          {openEarlier.length > 0 && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold px-3 py-2.5">
              {openEarlier.map((s) => shiftName(s.shiftTag).label).join(', ')} on {shift.date} {openEarlier.length === 1 ? 'is' : 'are'} still open. Commit {openEarlier.length === 1 ? 'it' : 'them'} first, so start tickets carry over in order.
            </div>
          )}
          {unscanned > 0 && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold px-3 py-2.5">
              {unscanned} pack{unscanned !== 1 ? 's have' : ' has'} no end scan yet. Check before committing.
            </div>
          )}

          {/* Flagged packs */}
          {flagged.length === 0 ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold px-3 py-2.5">
              No flagged packs. Everything is ready to commit.
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-2">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">Flagged packs · {flagged.length}</p>
                {needsNote.length > 0 && (
                  <span className="text-[11px] font-extrabold text-rose-600">{needsNote.length} need{needsNote.length === 1 ? 's' : ''} a note</span>
                )}
              </div>
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                {flagged.map((ps) => {
                  const hasError = ps.flags.some(isError)
                  const missing = hasError && !overrides[ps.id]?.trim()
                  return (
                    <div key={ps.id} className={`px-3 py-2.5 border-l-4 ${hasError ? 'border-l-rose-500 bg-rose-50/50' : 'border-l-amber-400 bg-amber-50/30'}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-extrabold text-slate-900 tabular-nums">
                            {ps.pack.packId}
                            <span className="ml-2 text-[11px] font-semibold text-slate-500" title={binTitle(ps)}>{binSubtitle(ps)}</span>
                          </p>
                          <p className="text-[11px] font-semibold text-slate-500 tabular-nums mt-0.5">
                            {ps.startTicket ?? '—'} → {ps.endTicket ?? '—'} · {ps.computedUnits ?? '—'} units · {ps.computedAmount != null ? fmt(ps.computedAmount) : '—'}
                          </p>
                        </div>
                        <div className="flex gap-1 flex-wrap justify-end">
                          {ps.flags.map((f) => <FlagPill key={f} flag={f} />)}
                        </div>
                      </div>
                      <input
                        className={`mt-2 w-full px-2.5 py-1.5 rounded-lg border text-xs font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-4 ${
                          missing ? 'border-rose-300 bg-white focus:border-rose-600 focus:ring-rose-500/20' : 'border-slate-200 bg-white focus:border-blue-600 focus:ring-blue-500/20'
                        }`}
                        placeholder={hasError ? 'Reason (required) — why is this OK to commit?' : 'Note (optional)'}
                        value={overrides[ps.id] || ''}
                        onChange={(e) => setOverrides((p) => ({ ...p, [ps.id]: e.target.value }))}
                      />
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {error && <p className="text-rose-600 text-xs font-semibold">{error}</p>}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] font-semibold text-slate-500">This locks the shift. An admin can reopen it if corrections are needed.</p>
          <div className="flex gap-2 shrink-0">
            <button className="btn-secondary btn-sm font-bold" onClick={onClose} disabled={pending}>Cancel</button>
            <button
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-sm font-extrabold shadow-md shadow-blue-600/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
              disabled={blocked || pending}
              onClick={() => { setError(''); commitMutation.mutate() }}
            >
              {pending ? 'Committing…' : 'Commit Shift'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function LiveScan() {
  const { id } = useParams()
  const shiftId = parseInt(id, 10)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { user, can } = useAuth()
  const isAdmin = user?.role === 'ADMIN' // only Admins edit start tickets, and only on open shifts
  const canCommit = can('shift.commit')

  const [rowInputs, setRowInputs] = useState({})
  const [rowErrors, setRowErrors] = useState({})
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [panelOpen, setPanelOpen] = useState(true)
  const [editingStart, setEditingStart] = useState({})
  const [activeRow, setActiveRow] = useState(null)
  const [overrides, setOverrides] = useState({})
  // /shifts/:id/scan?commit=1 (the Shifts list "Commit" button) opens the
  // commit dialog straight away.
  const [searchParams, setSearchParams] = useSearchParams()
  const [showCommit, setShowCommit] = useState(searchParams.get('commit') === '1')
  useEffect(() => {
    if (searchParams.has('commit')) setSearchParams({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- strip the flag once, on arrival

  const inputRefs = useRef({})
  const justPressedEnter = useRef({}) // prevents blur from double-submitting after Enter

  const { data: shift, isLoading } = useQuery({
    queryKey: ['shifts', shiftId, 'packstates'],
    queryFn: () => getShiftPackStates(shiftId),
    refetchInterval: 300000,
  })

  const packStates = shift?.packStates || []

  // Empty-bin dummies get a tag so the clerk sees the card was recognised.
  // Display only — the scan's ticket number feeds the shift as usual.
  const { data: dummies } = useQuery({ queryKey: ['dummies'], queryFn: getDummies, staleTime: 300000 })
  useSettlementSync([['shifts', shiftId, 'packstates']])
  const dummyKeys = new Set((dummies?.registered || []).map((d) => d.key))
  const isDummyScan = (raw) => {
    const b = (raw || '').trim()
    return /^\d{13,}$/.test(b) && (b.startsWith('000') || dummyKeys.has(b.slice(0, 10)))
  }

  // Focus first unscanned input when shift loads
  useEffect(() => {
    if (!packStates.length) return
    const first = packStates.find((ps) => ps.endTicket == null && ps.status !== 'CLOSED')
    // Only take focus if the clerk hasn't already clicked into another field —
    // otherwise typing (e.g. a game number) would land in a bin's scan box.
    if (first) setTimeout(() => {
      const el = document.activeElement
      if (el && el !== document.body && ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return
      inputRefs.current[first.id]?.focus()
    }, 100)
  }, [shift?.id])

  const scanMutation = useMutation({
    mutationFn: ({ packId, ticket }) => scanTicket(shiftId, packId, ticket),
    onSuccess: (_, { psId }) => {
      qc.invalidateQueries({ queryKey: ['shifts', shiftId, 'packstates'] })
      setRowErrors((p) => ({ ...p, [psId]: null }))
    },
    onError: (e, { psId }) => {
      setRowErrors((p) => ({ ...p, [psId]: e.response?.data?.error || 'Failed' }))
    },
  })

  const startMutation = useMutation({
    mutationFn: ({ packId, startTicket }) => setStartTicket(shiftId, packId, startTicket),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['shifts', shiftId, 'packstates'] }),
  })

  function getValue(psId) { return rowInputs[psId]?.value || '' }
  function setValue(psId, value) { setRowInputs((p) => ({ ...p, [psId]: { ...p[psId], value } })) }

  function submit(ps, idx, rawValue) {
    const val = rawValue.trim()
    if (!val) return
    // A scanned barcode goes to the server whole: it extracts the same 3-digit
    // ticket number (identical shift math) and keeps the barcode, which is how
    // activated books get their game and book number. Typed numbers go as-is.
    const ticket = val
    // Clear input and advance focus immediately — don't wait for the API response.
    // This is the fix for the race condition: the next barcode scanned will land in
    // the correct (next) input because focus has already moved.
    setValue(ps.id, '')
    const nextPs = visiblePackStates[idx + 1]
    if (nextPs) inputRefs.current[nextPs.id]?.focus()
    scanMutation.mutate({ packId: ps.packId, ticket, psId: ps.id })
  }

  function handleKeyDown(e, ps, idx) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    justPressedEnter.current[ps.id] = true
    submit(ps, idx, getValue(ps.id))
  }

  function handleBlur(e, ps, idx) {
    // Skip if Enter already handled this — the input blurs as focus moves away
    if (justPressedEnter.current[ps.id]) {
      justPressedEnter.current[ps.id] = false
      return
    }
    submit(ps, idx, e.target.value)
  }

  const visiblePackStates = packStates.filter((ps) => {
    const flags = ps.flags || []
    if (search && !ps.pack.packId.toLowerCase().includes(search.toLowerCase())) return false
    if (filter === 'errors')    return flags.some(isError)
    if (filter === 'warnings')  return flags.length > 0 && !flags.some(isError)
    if (filter === 'ok')        return ps.endTicket != null && flags.length === 0
    if (filter === 'unscanned') return ps.endTicket == null
    return true
  })

  if (isLoading) return (
    <div className="flex items-center justify-center h-40 text-slate-400 text-sm">Loading shift…</div>
  )
  if (!shift) return (
    <div className="flex items-center justify-center h-40 text-rose-500 text-sm">Shift not found</div>
  )

  const isClosed = shift.status === 'CLOSED'
  const openCommit = () => setShowCommit(true)
  const scannedCount = packStates.filter((ps) => ps.endTicket != null).length
  const totalUnits = packStates.reduce((s, ps) => s + (ps.computedUnits || 0), 0)
  const totalAmount = packStates.reduce((s, ps) => s + (ps.computedAmount || 0), 0)
  const bookSales   = shift.bookSales || []
  const bookTotal   = bookSales.reduce((s, b) => s + b.amount, 0)
  const errorCount = packStates.filter((ps) => (ps.flags || []).some(isError)).length

  const counts = {
    all:       packStates.length,
    errors:    errorCount,
    warnings:  packStates.filter((ps) => { const f = ps.flags || []; return f.length > 0 && !f.some(isError) }).length,
    ok:        packStates.filter((ps) => ps.endTicket != null && (ps.flags || []).length === 0).length,
    unscanned: packStates.filter((ps) => ps.endTicket == null).length,
  }

  const scanInputBase = 'px-2.5 py-1.5 rounded-xl text-xs font-bold tabular-nums border transition-all duration-100 focus:outline-none focus:ring-4'
  const scanInputState = (hasError, isScanned) => hasError
    ? 'border-rose-400 bg-white text-rose-700 focus:border-rose-600 focus:ring-rose-500/20'
    : isScanned
    ? 'border-emerald-400 bg-white text-emerald-900 focus:border-emerald-600 focus:ring-emerald-500/20'
    : 'border-blue-200/90 bg-slate-50/70 text-slate-900 placeholder-slate-400 focus:bg-white focus:border-blue-600 focus:ring-blue-500/20'

  const th = 'px-3 py-3 whitespace-nowrap'

  return (
    <div className="max-w-[1600px] w-full mx-auto">
      {showCommit && !isClosed && canCommit && (
        <CommitDialog
          shift={shift}
          shiftId={shiftId}
          packStates={packStates}
          instantSale={totalAmount + bookTotal}
          totalUnits={totalUnits}
          scannedCount={scannedCount}
          overrides={overrides}
          setOverrides={setOverrides}
          onClose={() => setShowCommit(false)}
        />
      )}

      {/* ── Page header ───────────────────────────────────────────────────── */}
      <button
        className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-blue-700 mb-2"
        onClick={() => navigate('/shifts')}
      >
        <ArrowLeft size={13} strokeWidth={2.5} /> Shifts
      </button>
      <div className="flex items-start justify-between mb-4 gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 mb-1.5">
            <span className="w-3 h-7 rounded-full bg-gradient-to-b from-blue-600 to-indigo-600" />
            <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">{isClosed ? 'Shift Summary' : 'Live Scan'}</h2>
            {isClosed && <StatusPill status="CLOSED" />}
          </div>
          <div className="flex items-center gap-2 text-sm text-slate-500 font-semibold">
            <DayDate date={shift.date} />
            <ShiftNameEditor shift={shift} shiftId={shiftId} canEdit={!isClosed && can('shift.create')} />
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            className="btn-secondary btn-sm font-bold inline-flex items-center gap-1.5"
            onClick={() => exportCsv(shiftId, `shift-${shiftId}-${shift.date}-${shift.shiftTag}.csv`)}
            title="Download this shift as CSV"
          >
            <Download size={13} strokeWidth={2.5} /> CSV
          </button>
          {!isClosed && canCommit && (
            <button className="btn-secondary btn-sm font-bold" onClick={openCommit}>
              Review &amp; Commit →
            </button>
          )}
        </div>
      </div>

      {/* ── KPI pills ─────────────────────────────────────────────────────── */}
      <div className="flex gap-2 flex-wrap mb-4">
        <KpiPill theme="blue" label="Scanned" value={`${scannedCount} / ${packStates.length}`} />
        <KpiPill theme="violet" label="Units" value={totalUnits} />
        <KpiPill theme="emerald" label="Instant Sale" value={fmt(totalAmount + bookTotal)} />
        {errorCount > 0 && <KpiPill theme="rose" label="Errors" value={errorCount} />}
      </div>

      {isClosed && (
        <div className="rounded-xl bg-slate-100 border border-slate-200 text-slate-600 text-xs font-semibold px-3 py-2.5 mb-4">
          This shift is closed — showing committed data.
        </div>
      )}

      {/* ── Filter bar ────────────────────────────────────────────────────── */}
      <FilterBar
        filter={filter} onFilter={setFilter}
        search={search} onSearch={setSearch}
        counts={counts}
      />

      {/* ── Workspace: table + reconciliation side by side from md up ─────── */}
      <div className="flex flex-col md:flex-row items-start gap-3.5 relative">

        {/* Scan table */}
        <div className="flex-1 w-full min-w-0 bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[690px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-20 bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-700">
              <tr className="border-l-4 border-l-transparent">
                <th className={`${th} w-10 text-center`}>#</th>
                <th className={`${th} w-[120px] text-left`}>Pack</th>
                <th className={`${th} min-w-[120px] text-left`}>Settlement</th>
                <th className={`${th} w-14 text-center`}>Size</th>
                <th className={`${th} w-[72px] text-center`}>Price</th>
                <th className={`${th} w-[72px] text-center`}>Start</th>
                <th className={`${th} w-44 text-left`}>Scan / Enter #</th>
                <th className={`${th} w-16 text-center`}>End</th>
                <th className={`${th} w-16 text-center`}>Units</th>
                <th className={`${th} w-24 text-right`}>Amount</th>
                <th className={`${th} w-40 text-right`}>Flags</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100">
              {visiblePackStates.length === 0 && (
                <tr>
                  <td colSpan={11} className="text-center text-slate-400 text-sm font-semibold py-12">
                    No packs match this filter.
                  </td>
                </tr>
              )}

              {visiblePackStates.map((ps, idx) => {
                const flags = ps.flags || []
                const hasError = flags.some(isError)
                const hasWarning = flags.length > 0 && !hasError
                const isScanned = ps.endTicket != null
                const isActive  = activeRow === ps.id
                const liveVal = getValue(ps.id)

                const liveExtracted = liveVal && isBarcode(liveVal) ? extractFromBarcode(liveVal) : liveVal || null
                const displayEnd = ps.endTicket ?? (liveVal ? liveExtracted : null)

                // Row accent + tint. The focused row keeps a blue highlight so
                // the operator can see where the next scan will land.
                const rowCls = isActive ? 'border-l-blue-500 bg-blue-100/70'
                  : hasError            ? 'border-l-rose-500 bg-rose-50/75 hover:bg-rose-50'
                  : hasWarning          ? 'border-l-amber-400 bg-amber-50/35 hover:bg-amber-50/60'
                  : ps.settlement       ? 'border-l-teal-600 bg-teal-100/60 hover:bg-teal-100'
                  : isScanned           ? 'border-l-emerald-500 bg-emerald-50/40 hover:bg-emerald-50/70'
                  : 'border-l-transparent bg-white hover:bg-blue-50/35'

                const endColor = displayEnd == null ? 'text-slate-300'
                  : hasError ? 'text-rose-600'
                  : 'text-indigo-700'

                const amountColor = ps.computedAmount == null ? 'text-slate-300'
                  : ps.computedAmount < 0     ? 'text-rose-600'
                  : ps.computedAmount === 0   ? 'text-slate-600'
                  : 'text-emerald-700'

                return (
                  <tr key={ps.id} className={`border-l-4 transition-colors duration-75 ${rowCls}`}>
                    {/* # */}
                    <td className="px-2 py-2.5 w-10 text-center text-xs font-extrabold text-slate-400 tabular-nums">
                      {idx + 1}
                    </td>

                    {/* Pack */}
                    <td className="px-3 py-2.5 w-[120px]">
                      <p className="text-sm font-extrabold text-slate-900 tracking-tight whitespace-nowrap tabular-nums">{ps.pack.packId}</p>
                      <p className={`text-[11px] font-semibold mt-0.5 whitespace-nowrap truncate max-w-[150px] ${ps.book?.empty ? 'text-slate-400 italic' : 'text-slate-500'}`} title={binTitle(ps)}>
                        {binSubtitle(ps)}
                      </p>
                    </td>

                    {/* Settlement: the book scanned in this bin, settled (billed) by the lottery */}
                    <td className="px-3 py-2.5 min-w-[120px]">
                      {ps.settlement ? (
                        <div title={settlementTip(ps.settlement)}>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-200 text-[11px] font-extrabold whitespace-nowrap">
                            ✓ Settled {shortDate(ps.settlement.settleDate)}
                          </span>
                          <p className="text-[10px] font-semibold text-teal-700/80 mt-0.5 whitespace-nowrap">{ps.settlement.reason}</p>
                        </div>
                      ) : (
                        <span className="text-xs font-bold text-slate-300">—</span>
                      )}
                    </td>

                    {/* Size */}
                    <td className="px-3 py-2.5 w-14 text-center text-sm font-semibold text-slate-600 tabular-nums">
                      {ps.pack.packSize}
                    </td>

                    {/* Price */}
                    <td className="px-3 py-2.5 w-[72px] text-center">
                      <span className={`inline-flex items-center justify-center min-w-[46px] px-2 py-0.5 rounded-lg text-xs font-extrabold border tabular-nums ${pricePillClass(ps.pack.ticketValue)}`}>
                        ${ps.pack.ticketValue.toFixed(0)}
                      </span>
                    </td>

                    {/* Start */}
                    <td className="px-3 py-2.5 w-[72px] text-center">
                      {isClosed ? (
                        <span className="text-sm font-extrabold text-slate-900 tabular-nums">{ps.startTicket ?? '—'}</span>
                      ) : isAdmin && editingStart[ps.id] ? (
                        <input
                          className="w-20 px-2 py-1 rounded-lg border border-blue-300 bg-white text-sm font-extrabold text-center tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
                          type="number"
                          autoFocus
                          defaultValue={ps.startTicket ?? ''}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && e.target.value) {
                              startMutation.mutate({ packId: ps.packId, startTicket: Number(e.target.value) })
                              setEditingStart((p) => ({ ...p, [ps.id]: false }))
                            }
                            if (e.key === 'Escape') setEditingStart((p) => ({ ...p, [ps.id]: false }))
                          }}
                          onBlur={(e) => {
                            if (e.target.value) startMutation.mutate({ packId: ps.packId, startTicket: Number(e.target.value) })
                            setEditingStart((p) => ({ ...p, [ps.id]: false }))
                          }}
                        />
                      ) : ps.startTicket != null ? (
                        isAdmin ? (
                          <button
                            className="group/start inline-flex items-center gap-1 hover:bg-slate-200/60 rounded-lg px-1.5 py-1 transition-colors"
                            title="Edit start ticket"
                            onClick={() => setEditingStart((p) => ({ ...p, [ps.id]: true }))}
                          >
                            <span className="text-sm font-extrabold text-slate-900 tabular-nums">{ps.startTicket}</span>
                            <Pencil size={11} strokeWidth={2.5} className="text-slate-300 group-hover/start:text-blue-600 transition-colors" />
                          </button>
                        ) : (
                          <span className="text-sm font-extrabold text-slate-900 tabular-nums">{ps.startTicket}</span>
                        )
                      ) : !isAdmin ? (
                        <span className="text-xs font-bold text-slate-300" title="No start ticket — an admin can set it">—</span>
                      ) : (
                        <input
                          className="w-16 px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-center tabular-nums placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20"
                          type="number"
                          placeholder="Set…"
                          onKeyDown={(e) => { if (e.key === 'Enter' && e.target.value) startMutation.mutate({ packId: ps.packId, startTicket: Number(e.target.value) }) }}
                          onBlur={(e) => { if (e.target.value) startMutation.mutate({ packId: ps.packId, startTicket: Number(e.target.value) }) }}
                        />
                      )}
                    </td>

                    {/* Scan */}
                    <td className="px-3 py-2 w-44">
                      {isClosed ? (
                        <span className="text-xs font-semibold text-slate-500 tabular-nums truncate block max-w-[160px]" title={ps.rawBarcode || ''}>
                          {ps.rawBarcode || '—'}
                        </span>
                      ) : (
                        <div>
                          <input
                            ref={(el) => (inputRefs.current[ps.id] = el)}
                            className={`w-36 lg:w-40 ${scanInputBase} ${scanInputState(hasError, isScanned)}`}
                            type="text"
                            inputMode="numeric"
                            placeholder="Scan or type ticket #…"
                            value={liveVal}
                            onChange={(e) => setValue(ps.id, e.target.value)}
                            onFocus={() => setActiveRow(ps.id)}
                            onBlur={(e) => { setActiveRow(null); handleBlur(e, ps, idx) }}
                            onKeyDown={(e) => handleKeyDown(e, ps, idx)}
                          />
                          {ps.rawBarcode && !liveVal && (
                            <p className="text-[10px] font-semibold text-slate-400 tabular-nums truncate max-w-[160px] mt-0.5" title={ps.rawBarcode}>
                              {ps.rawBarcode}
                            </p>
                          )}
                        </div>
                      )}
                      {rowErrors[ps.id] && (
                        <p className="text-rose-700 text-[10px] font-bold mt-1 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded-md">
                          {rowErrors[ps.id]}
                        </p>
                      )}
                    </td>

                    {/* End */}
                    <td className="px-3 py-2.5 w-16 text-center">
                      <span className={`text-sm font-extrabold tabular-nums ${endColor}`}>{displayEnd ?? '—'}</span>
                    </td>

                    {/* Units */}
                    <td className="px-3 py-2.5 w-16 text-center">
                      {ps.computedUnits == null ? (
                        <span className="text-sm font-bold text-slate-300">—</span>
                      ) : hasError || ps.computedUnits < 0 ? (
                        <span className="text-sm font-extrabold text-rose-600 tabular-nums">{ps.computedUnits}</span>
                      ) : (
                        <span className="inline-flex items-center justify-center min-w-[28px] px-2 py-0.5 rounded-md text-xs font-extrabold bg-violet-100 text-violet-900 tabular-nums">
                          {ps.computedUnits}
                        </span>
                      )}
                    </td>

                    {/* Amount */}
                    <td className={`px-3 py-2.5 w-24 text-right text-sm font-extrabold tabular-nums whitespace-nowrap ${amountColor}`}>
                      {ps.computedAmount != null ? fmt(ps.computedAmount) : '—'}
                    </td>

                    {/* Flags */}
                    <td className="px-3 py-2.5 w-40 text-right">
                      <div className="flex gap-1 flex-wrap justify-end">
                        {isDummyScan(ps.rawBarcode) && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold border whitespace-nowrap bg-slate-100 text-slate-600 border-slate-300"
                            title="Empty-bin dummy card — not a real book">Dummy</span>
                        )}
                        {flags.length === 0 && isScanned && <FlagPill flag="OK" />}
                        {flags.map((f) => <FlagPill key={f} flag={f} />)}
                      </div>
                      {isClosed && ps.overrideReason && (
                        <p className="mt-1 text-[10px] font-semibold text-slate-500 italic max-w-[200px] ml-auto truncate" title={ps.overrideReason}>
                          “{ps.overrideReason}”
                        </p>
                      )}
                      {(() => {
                        // A new real book: show what it is, and whether the bin's
                        // setup will change to it when the shift is committed.
                        const b = ps.rawBarcode && !isDummyScan(ps.rawBarcode) ? parseScan(ps.rawBarcode) : null
                        if (!b || !flags.includes('WARNING_NEW_BOOK') || !b.ticketPrice || !b.bookSize) return null
                        const differs = b.ticketPrice !== ps.pack.ticketValue || b.bookSize !== ps.pack.packSize
                        return (
                          <p className={`mt-1 text-[10px] font-bold tabular-nums whitespace-nowrap ${differs ? 'text-indigo-700' : 'text-slate-500'}`}
                            title={differs ? `This bin is set up as $${ps.pack.ticketValue} × ${ps.pack.packSize}. It will switch to the new book's price and size when the shift is committed.` : undefined}>
                            Game {b.gameNumber} · ${b.ticketPrice} × {b.bookSize}
                            {differs && <span className="block font-extrabold">bin updates at commit</span>}
                          </p>
                        )
                      })()}
                    </td>
                  </tr>
                )
              })}
            </tbody>

            {scannedCount > 0 && filter === 'all' && !search && (
              <tfoot className="sticky bottom-0 z-10 bg-slate-50 border-t-2 border-slate-200">
                <tr className="border-l-4 border-l-transparent">
                  <td colSpan={8} className="px-4 py-3 text-[11px] font-extrabold uppercase tracking-wider text-slate-600 text-right tabular-nums">
                    Total — {scannedCount}/{packStates.length} scanned
                  </td>
                  <td className="px-3 py-3 text-center">
                    <span className="inline-flex items-center justify-center min-w-[28px] px-2 py-0.5 rounded-md text-xs font-extrabold bg-violet-100 text-violet-900 tabular-nums">{totalUnits}</span>
                  </td>
                  <td className="px-3 py-3 text-sm font-extrabold text-right text-emerald-700 tabular-nums whitespace-nowrap">{fmt(totalAmount)}</td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
          </div>
        </div>

        {/* Collapse toggle */}
        <button
          onClick={() => setPanelOpen((o) => !o)}
          className="hidden md:flex w-6 h-10 mt-3 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 text-slate-500 hover:text-indigo-700 items-center justify-center shadow-sm shrink-0 transition"
          title={panelOpen ? 'Hide panel' : 'Show reconciliation'}
        >
          <ChevronRight size={14} strokeWidth={2.5} className={`transition-transform ${panelOpen ? '' : 'rotate-180'}`} />
        </button>

        {/* Reconciliation sidebar. Hidden (not unmounted) when collapsed so
            unsaved field edits survive; always shown below md, where the
            toggle is hidden. */}
        <div className={`w-full md:w-[300px] lg:w-[330px] shrink-0 md:sticky md:top-4 ${panelOpen ? '' : 'md:hidden'}`}>
          <ReconciliationPanel
            shift={shift}
            shiftId={shiftId}
            isClosed={isClosed}
            scannedSale={totalAmount}
            bookSales={bookSales}
            canCommit={canCommit}
            onCommit={openCommit}
          />
        </div>
      </div>
    </div>
  )
}
