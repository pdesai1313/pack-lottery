import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Printer, Undo2, Settings2 } from 'lucide-react'
import { getDistributors, getPublications, getNewsRange, getNewsPayments, payDistributor, undoNewsPayment } from '../../api/news'
import { billFor, cycleFor, payDateFor, addDays, DAY_SHORT } from '../../lib/news'

// Distributor Bills — what the store owes each newspaper distributor for each
// of its billing weeks (Globe Direct Mon–Sun, Local Publication Sat–Fri, …),
// worked out from the daily sheets. Top: what needs doing; below: history.

const WEEKS = 12

function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const short = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const span = (b) => `${short(b.from)} – ${short(b.to)}`
const errText = (e) => (typeof e?.response?.data?.error === 'string' ? e.response.data.error : 'Save failed')

function status(b, today) {
  if (b.payment) return { key: 'paid', label: 'Paid', cls: 'bg-emerald-100 text-emerald-800' }
  if (b.open) return { key: 'open', label: 'Week in progress', cls: 'bg-sky-100 text-sky-800' }
  if (today > b.payDate) return { key: 'overdue', label: `Overdue since ${short(b.payDate)}`, cls: 'bg-rose-100 text-rose-700' }
  return { key: 'due', label: `Due ${short(b.payDate)}`, cls: 'bg-amber-100 text-amber-800' }
}

function Warnings({ b, onOpenDay }) {
  if (!b.notEntered.length && !b.pendingLines) return null
  return (
    <div className="mt-2 space-y-1">
      {b.notEntered.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap text-[11px] font-bold text-rose-700">
          <AlertTriangle size={11} className="shrink-0" /> Sheet not entered:
          {b.notEntered.map((n) => (
            <button key={n.date} onClick={() => onOpenDay(n.date)} title={`${n.titles.join(', ')} — open this day`}
              className="px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 hover:bg-rose-100">{short(n.date).replace(/,.*/, '')} {n.date.slice(8).replace(/^0/, '')}</button>
          ))}
        </div>
      )}
      {b.pendingLines > 0 && (
        <p className="flex items-center gap-1 text-[11px] font-bold text-amber-700">
          <AlertTriangle size={11} /> Returns not entered on {b.pendingLines} paper{b.pendingLines !== 1 ? 's' : ''} — amount may drop
        </p>
      )}
    </div>
  )
}

function PayForm({ b, onDone }) {
  const qc = useQueryClient()
  const [paid, setPaid] = useState(b.owed.toFixed(2))
  const [bill, setBill] = useState('')
  const [note, setNote] = useState('')
  const pay = useMutation({
    mutationFn: () => payDistributor({
      distributor: b.distributor, periodStart: b.from, periodEnd: b.to, amountDue: b.owed,
      amountPaid: Number(paid) || 0, billAmount: bill === '' ? null : Number(bill), note,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['news', 'payments'] }); onDone() },
  })
  const billDiff = bill === '' ? null : Math.round((Number(bill) - b.owed) * 100) / 100
  const input = 'w-24 px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-extrabold tabular-nums focus:outline-none focus:border-blue-600'
  return (
    <div className="mt-3 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
      <div className="flex items-end gap-2 flex-wrap">
        <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Their bill (optional)
          <input type="number" step="0.01" min="0" value={bill} onChange={(e) => setBill(e.target.value)} placeholder={b.owed.toFixed(2)} className={`${input} block mt-0.5`} />
        </label>
        <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Amount paid
          <input type="number" step="0.01" min="0" value={paid} onChange={(e) => setPaid(e.target.value)} className={`${input} block mt-0.5`} autoFocus />
        </label>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (cash, check #…)"
          className="flex-1 min-w-[140px] px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold focus:outline-none focus:border-blue-600" />
      </div>
      {billDiff != null && billDiff !== 0 && (
        <p className="text-[11px] font-bold text-rose-700">
          Their bill is {fmt(Math.abs(billDiff))} {billDiff > 0 ? 'more' : 'less'} than the sheets — check the statement before paying.
        </p>
      )}
      {billDiff === 0 && <p className="text-[11px] font-bold text-emerald-700">Bill matches the sheets.</p>}
      {pay.isError && <p className="text-[11px] font-bold text-rose-700">{errText(pay.error)}</p>}
      <div className="flex gap-2">
        <button onClick={() => pay.mutate()} disabled={pay.isPending || paid === ''}
          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold disabled:opacity-40">Save as paid</button>
        <button onClick={onDone} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-600">Cancel</button>
      </div>
    </div>
  )
}

function BillCard({ b, today, onOpenDay, onPrint }) {
  const [paying, setPaying] = useState(false)
  const st = status(b, today)
  return (
    <div className={`bg-white rounded-2xl border shadow-sm p-4 ${st.key === 'overdue' ? 'border-rose-200' : 'border-slate-200/90'}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-extrabold text-slate-900">{b.distributor}</p>
          <p className="text-[11px] font-semibold text-slate-500 tabular-nums">{span(b)} · paid {short(b.payDate)}</p>
        </div>
        <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold whitespace-nowrap ${st.cls}`}>{st.label}</span>
      </div>
      <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums mt-2">{fmt(b.owed)}</p>
      <p className="text-[11px] font-semibold text-slate-500 tabular-nums">
        {b.copies} copies {fmt(b.deliveryCost)} − credit {fmt(b.credit)} ({b.returns} returned{b.missing ? ` + ${b.missing} missing` : ''})
        {b.open && ' · so far'}
      </p>
      <Warnings b={b} onOpenDay={onOpenDay} />
      {paying ? <PayForm b={b} onDone={() => setPaying(false)} /> : (
        <div className="flex gap-2 mt-3">
          <button onClick={() => setPaying(true)}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold ${b.open ? 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50' : 'bg-emerald-600 hover:bg-emerald-700 text-white'}`}>
            <CheckCircle2 size={13} className="inline -mt-0.5 mr-1" />Mark paid
          </button>
          <button onClick={() => onPrint(b)} disabled={!b.rows.length}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-40">
            <Printer size={13} className="inline -mt-0.5 mr-1" />Statement
          </button>
        </div>
      )}
    </div>
  )
}

function Statement({ b }) {
  return createPortal(
    <div className="hidden print:block text-black p-6">
      <div className="flex items-start justify-between border-b-2 border-black pb-3 mb-4">
        <div>
          <p className="text-xl font-extrabold">Newspaper Statement</p>
          <p className="text-sm font-semibold mt-1">Distributor: {b.distributor}</p>
        </div>
        <div className="text-right text-sm font-semibold">
          <p>Week {span(b)}</p>
          <p className="text-xs">Pack Lottery store</p>
        </div>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-black text-left">
            <th className="py-1">Date</th><th className="py-1">Paper</th>
            <th className="py-1 text-right">Received</th><th className="py-1 text-right">Cost</th><th className="py-1 text-right">Delivery</th>
            <th className="py-1 text-right">Returned</th><th className="py-1 text-right">Missing</th><th className="py-1 text-right">Credit</th><th className="py-1 text-right">Net</th>
          </tr>
        </thead>
        <tbody>
          {b.rows.map((r, i) => (
            <tr key={i} className="border-b border-gray-300">
              <td className="py-1">{short(r.date)}</td>
              <td className="py-1 font-semibold">{r.title}{r.weekend ? ' (weekend)' : ''}</td>
              <td className="py-1 text-right tabular-nums">{r.received}</td>
              <td className="py-1 text-right tabular-nums">{fmt(r.cost)}</td>
              <td className="py-1 text-right tabular-nums">{fmt(r.deliveryCost)}</td>
              <td className="py-1 text-right tabular-nums">{r.pending ? '—' : r.returns}</td>
              <td className="py-1 text-right tabular-nums">{r.pending ? '—' : r.missing}</td>
              <td className="py-1 text-right tabular-nums">{r.pending ? '—' : fmt(r.credit)}</td>
              <td className="py-1 text-right tabular-nums font-semibold">{fmt(r.deliveryCost - (r.credit || 0))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-black font-extrabold">
            <td className="py-2" colSpan={2}>Total</td>
            <td className="py-2 text-right tabular-nums">{b.copies}</td><td />
            <td className="py-2 text-right tabular-nums">{fmt(b.deliveryCost)}</td>
            <td className="py-2 text-right tabular-nums">{b.returns}</td>
            <td className="py-2 text-right tabular-nums">{b.missing}</td>
            <td className="py-2 text-right tabular-nums">{fmt(b.credit)}</td>
            <td className="py-2 text-right tabular-nums">{fmt(b.owed)}</td>
          </tr>
        </tfoot>
      </table>
      {b.pendingLines > 0 && <p className="text-xs mt-3">Returns not yet entered on {b.pendingLines} line(s) — credit not included.</p>}
    </div>,
    document.body,
  )
}

export default function DistributorBills({ onOpenDay, onOpenSchedule }) {
  const qc = useQueryClient()
  const today = localToday()
  const from = addDays(today, -7 * (WEEKS + 1))
  const to = addDays(today, 6)
  const [filter, setFilter] = useState('all')
  const [printing, setPrinting] = useState(null)

  const { data: distributors = [] } = useQuery({ queryKey: ['news', 'distributors'], queryFn: getDistributors })
  const { data: pubs = [] } = useQuery({ queryKey: ['news', 'publications'], queryFn: getPublications })
  const { data: days = [], isLoading } = useQuery({ queryKey: ['news', 'range', from, to], queryFn: () => getNewsRange(from, to) })
  const { data: payments = [] } = useQuery({ queryKey: ['news', 'payments', from, to], queryFn: () => getNewsPayments(from, to) })
  const undo = useMutation({ mutationFn: undoNewsPayment, onSuccess: () => qc.invalidateQueries({ queryKey: ['news', 'payments'] }) })

  useEffect(() => {
    if (!printing) return
    const t = setTimeout(() => { window.print(); setPrinting(null) }, 50)
    return () => clearTimeout(t)
  }, [printing])

  // Every billing week per distributor, newest first: from its current week
  // back to its first saved delivery or payment (at most WEEKS weeks).
  const bills = useMemo(() => {
    const out = []
    for (const d of distributors) {
      const dates = [
        ...days.filter((day) => day.lines.some((l) => (l.distributor || l.publication?.distributor) === d.name)).map((day) => day.date),
        ...payments.filter((p) => p.distributor === d.name).map((p) => p.periodStart),
      ]
      const first = dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : today
      const lineDates = days.filter((day) => day.lines.some((l) => (l.distributor || l.publication?.distributor) === d.name)).map((day) => day.date)
      const since = lineDates.length ? lineDates[0] : today
      let cycle = cycleFor(today, d.weekStart)
      for (let i = 0; i <= WEEKS && cycle.to >= first; i++) {
        const b = billFor(d.name, cycle, days, pubs, today, since)
        b.payDate = payDateFor(cycle.to, d.payDay)
        b.payment = payments.find((p) => p.distributor === d.name && p.periodStart === cycle.from) || null
        out.push(b)
        cycle = { from: addDays(cycle.from, -7), to: addDays(cycle.to, -7) }
      }
    }
    return out
  }, [distributors, days, pubs, payments, today])

  if (isLoading) return <p className="text-slate-400 text-sm">Loading…</p>
  if (!distributors.length) {
    return (
      <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center">
        <p className="text-sm font-extrabold text-slate-900">No distributors yet</p>
        <p className="text-xs font-semibold text-slate-500 mt-1">Set them up in the standing schedule with each one's billing week.</p>
        <button onClick={onOpenSchedule} className="mt-4 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold">Open standing schedule</button>
      </div>
    )
  }

  // To do: every unpaid finished week with something on it, then each
  // distributor's week in progress.
  const todo = [
    ...bills.filter((b) => !b.payment && !b.open && (b.rows.length || b.notEntered.length)).sort((a, b) => a.to.localeCompare(b.to)),
    ...bills.filter((b) => b.open && !b.payment),
  ]
  const history = bills.filter((b) => (b.rows.length || b.payment) && (filter === 'all' || b.distributor === filter))
    .sort((a, b) => b.to.localeCompare(a.to) || a.distributor.localeCompare(b.distributor))
  const outstanding = bills.filter((b) => !b.payment && !b.open).reduce((t, b) => t + b.owed, 0)

  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold text-slate-500">
          {distributors.map((d) => (
            <span key={d.id} className="px-2 py-1 rounded-lg bg-white border border-slate-200">
              <span className="font-extrabold text-slate-800">{d.name}</span> · {DAY_SHORT[d.weekStart]}–{DAY_SHORT[(d.weekStart + 6) % 7]} · paid {d.payDay == null ? DAY_SHORT[d.weekStart] : DAY_SHORT[d.payDay]}
            </span>
          ))}
          <button onClick={onOpenSchedule} className="flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-slate-100 text-slate-600"><Settings2 size={12} /> Change</button>
        </div>
        {outstanding > 0 && <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-extrabold text-amber-800">Unpaid finished weeks: {fmt(outstanding)}</span>}
      </div>

      <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">To do</p>
      {todo.length === 0 ? (
        <p className="text-xs font-semibold text-slate-400 mb-6">Nothing to pay right now.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 mb-6">
          {todo.map((b) => <BillCard key={`${b.distributor}-${b.from}`} b={b} today={today} onOpenDay={onOpenDay} onPrint={setPrinting} />)}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
          <p className="text-sm font-extrabold text-slate-900">History <span className="text-xs font-semibold text-slate-400">· last {WEEKS} weeks</span></p>
          <div className="flex gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200/90 text-xs">
            {['all', ...distributors.map((d) => d.name)].map((k) => (
              <button key={k} onClick={() => setFilter(k)}
                className={`px-2.5 py-1 rounded-md ${filter === k ? 'bg-white text-slate-900 font-extrabold shadow-sm' : 'text-slate-600 font-bold hover:bg-white/60'}`}>{k === 'all' ? 'All' : k}</button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="px-3 py-2.5 text-left">Distributor</th>
                <th className="px-3 py-2.5 text-left">Week</th>
                <th className="px-3 py-2.5 text-right">Copies</th>
                <th className="px-3 py-2.5 text-right">Delivery</th>
                <th className="px-3 py-2.5 text-right">Credit</th>
                <th className="px-3 py-2.5 text-right">Owed</th>
                <th className="px-3 py-2.5 text-right">Bill</th>
                <th className="px-3 py-2.5 text-right">Paid</th>
                <th className="px-3 py-2.5 text-left">Status</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {history.length === 0 && (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-sm font-semibold text-slate-400">No weeks with deliveries yet.</td></tr>
              )}
              {history.map((b) => {
                const st = status(b, today)
                const p = b.payment
                const changed = p && Math.abs(p.amountDue - b.owed) > 0.004
                const diff = p ? Math.round((p.amountPaid - b.owed) * 100) / 100 : 0
                return (
                  <tr key={`${b.distributor}-${b.from}`} className="border-b border-slate-100">
                    <td className="px-3 py-2.5 text-xs font-extrabold text-slate-900 whitespace-nowrap">{b.distributor}</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-700 whitespace-nowrap tabular-nums">{span(b)}</td>
                    <td className="px-3 py-2.5 text-right text-xs tabular-nums">{b.copies}</td>
                    <td className="px-3 py-2.5 text-right text-xs tabular-nums">{fmt(b.deliveryCost)}</td>
                    <td className="px-3 py-2.5 text-right text-xs tabular-nums text-violet-700">{fmt(b.credit)}</td>
                    <td className="px-3 py-2.5 text-right text-xs font-extrabold tabular-nums">
                      {fmt(b.owed)}
                      {changed && <span className="block text-[10px] font-bold text-amber-700" title="A sheet in this week was edited after it was paid">was {fmt(p.amountDue)} when paid</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right text-xs tabular-nums">{p?.billAmount != null ? fmt(p.billAmount) : '—'}</td>
                    <td className="px-3 py-2.5 text-right text-xs font-extrabold tabular-nums">
                      {p ? fmt(p.amountPaid) : '—'}
                      {p && diff !== 0 && <span className={`block text-[10px] font-bold ${diff > 0 ? 'text-rose-600' : 'text-amber-700'}`}>{diff > 0 ? 'over' : 'short'} {fmt(Math.abs(diff))}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${st.cls}`}>{st.label}</span>
                      {p && <span className="block text-[10px] font-semibold text-slate-400 mt-0.5">{p.paidByName} · {new Date(p.paidAt).toLocaleDateString()}{p.note ? ` · ${p.note}` : ''}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <button onClick={() => setPrinting(b)} title="Print statement" className="p-1 rounded hover:bg-slate-100 text-slate-500"><Printer size={14} /></button>
                      {p && (
                        <button onClick={() => window.confirm(`Undo the payment to ${b.distributor} for ${span(b)}?`) && undo.mutate(p.id)}
                          title="Undo payment" className="p-1 rounded hover:bg-slate-100 text-slate-500"><Undo2 size={14} /></button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {printing && <Statement b={printing} />}
    </div>
  )
}
