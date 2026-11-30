import { Fragment, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Landmark, ShoppingBasket, Ticket, CheckCircle2, AlertTriangle, Plus, Undo2, X, ChevronRight, Banknote } from 'lucide-react'
import { getDeposits, addAtm, updateAtm, deleteAtm, markDeposited, unmarkDeposited, localToday } from '../api/deposits'

// Reports → Bank Deposits.
//   Top    — "To do": deposits ready to mark, and ATM money (add / mark fed).
//   Bottom — "Deposit history": one compact row per Sunday–Saturday week.
// Amounts come from the server; this page only records the admin's actions.

function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
const pretty = (d, opts = { month: 'short', day: 'numeric' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })
const weekLabel = (w) => `${pretty(w.weekStart)} – ${pretty(w.weekEnd)}`
function weekRangeOf(date) {
  const d = new Date(`${date}T00:00:00Z`)
  const start = new Date(d); start.setUTCDate(d.getUTCDate() - d.getUTCDay())
  const end = new Date(start); end.setUTCDate(start.getUTCDate() + 6)
  return `${pretty(start.toISOString().slice(0, 10))} – ${pretty(end.toISOString().slice(0, 10))}`
}
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ queryKey: ['deposits'] }) }

// A button that asks for a date, then calls onSave(date).
function DatedAction({ label, confirmLabel = 'Confirm', onSave, busy, tone = 'primary', small = false }) {
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(localToday())
  const btn = tone === 'amber'
    ? 'bg-amber-100 hover:bg-amber-200 text-amber-900'
    : 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-sm'
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className={`${small ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1.5 text-xs'} rounded-lg font-extrabold whitespace-nowrap ${btn}`}>
        {label}
      </button>
    )
  }
  return (
    <span className="inline-flex items-center gap-1">
      <input type="date" value={date} onChange={(e) => setDate(e.target.value)} autoFocus
        className="px-1.5 py-1 rounded-lg border border-slate-200 text-[11px] font-bold tabular-nums focus:outline-none focus:border-blue-600" />
      <button onClick={() => { onSave(date); setOpen(false) }} disabled={!date || busy}
        className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold disabled:opacity-40">{confirmLabel}</button>
      <button onClick={() => setOpen(false)} className="p-0.5 text-slate-400 hover:text-slate-700" title="Cancel"><X size={13} /></button>
    </span>
  )
}

function MarkDeposit({ week, kind, amount, small }) {
  const refresh = useRefresh()
  const m = useMutation({ mutationFn: (depositedOn) => markDeposited({ weekStart: week.weekStart, kind, depositedOn }), onSuccess: refresh })
  return <DatedAction label={small ? 'Mark deposited' : `Mark ${fmt(amount)} deposited`} confirmLabel="Deposited" onSave={(d) => m.mutate(d)} busy={m.isPending} small={small} />
}

function StatusPill({ week, part }) {
  const d = part.deposit
  if (d) {
    const changed = Math.abs(d.amountAtMark - part.amount) >= 0.01
    return (
      <span className="inline-flex items-center gap-1">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold whitespace-nowrap">
          <CheckCircle2 size={11} strokeWidth={2.5} /> {pretty(d.depositedOn)}
        </span>
        {changed && <span title={`Marked at ${fmt(d.amountAtMark)} — figures have changed since`} className="text-amber-600"><AlertTriangle size={13} strokeWidth={2.5} /></span>}
      </span>
    )
  }
  return week.complete
    ? <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-extrabold whitespace-nowrap">Ready</span>
    : <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-extrabold whitespace-nowrap">In progress</span>
}

// ── To do ────────────────────────────────────────────────────────────────────

function ReadyToDeposit({ weeks }) {
  const items = weeks.filter((w) => w.complete).flatMap((w) => [
    !w.grocery.deposit && { w, kind: 'GROCERY', part: w.grocery },
    !w.lottery.deposit && { w, kind: 'LOTTERY', part: w.lottery },
  ].filter(Boolean))
  const total = items.reduce((t, i) => t + i.part.amount, 0)
  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden flex flex-col">
      <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100">
        <p className="flex items-center gap-2 text-sm font-extrabold text-slate-900"><Landmark size={16} className="text-indigo-600" strokeWidth={2.5} /> Ready to deposit</p>
        {items.length > 0 && <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-extrabold text-amber-900 tabular-nums">{fmt(total)} waiting</span>}
      </div>
      {items.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-1 py-8 text-center">
          <CheckCircle2 size={24} className="text-emerald-500" />
          <p className="text-sm font-extrabold text-slate-800">All caught up</p>
          <p className="text-[11px] font-semibold text-slate-500">Every finished week is marked deposited.</p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {items.map(({ w, kind, part }) => (
            <li key={`${w.weekStart}-${kind}`} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className={`p-1.5 rounded-lg ${kind === 'GROCERY' ? 'bg-emerald-50 text-emerald-600' : 'bg-indigo-50 text-indigo-600'}`}>
                  {kind === 'GROCERY' ? <ShoppingBasket size={14} strokeWidth={2.5} /> : <Ticket size={14} strokeWidth={2.5} />}
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-slate-900">{kind === 'GROCERY' ? 'Grocery' : 'Lottery'} · week of {weekLabel(w)}</p>
                  <p className="text-[11px] font-semibold text-slate-500 tabular-nums">
                    {kind === 'LOTTERY' && part.atmTotal > 0 ? `${fmt(part.cashOnHand)} − ${fmt(part.atmTotal)} ATM` : `${part.daysWithData}/7 days`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-base font-extrabold text-slate-900 tabular-nums">{fmt(part.amount)}</span>
                <MarkDeposit week={w} kind={kind} amount={part.amount} small />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function AtmPanel({ weeks }) {
  const refresh = useRefresh()
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(localToday())
  const add = useMutation({ mutationFn: () => addAtm({ date, amount: parseFloat(amount) }), onSuccess: () => { setAmount(''); refresh() } })
  const fed = useMutation({ mutationFn: ({ id, fedDate }) => updateAtm(id, { fedDate }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id) => deleteAtm(id), onSuccess: refresh })
  const unfed = weeks.flatMap((w) => w.atm).filter((a) => !a.fedDate).sort((a, b) => a.date.localeCompare(b.date))

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden flex flex-col">
      <div className="h-1.5 w-full bg-gradient-to-r from-amber-400 to-orange-500" />
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100">
        <p className="flex items-center gap-2 text-sm font-extrabold text-slate-900"><Banknote size={16} className="text-amber-600" strokeWidth={2.5} /> ATM money</p>
        <span className="text-[11px] font-semibold text-slate-500">Taken out of that week’s lottery deposit</span>
      </div>
      <div className="px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative w-32">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">$</span>
            <input type="number" min="0" step="1" placeholder="2500" value={amount} onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && parseFloat(amount) > 0 && date) add.mutate() }}
              className="w-full pl-6 pr-2 py-1.5 rounded-xl border border-slate-200 text-sm font-extrabold tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20" />
          </div>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-500/20" />
          <button onClick={() => add.mutate()} disabled={!(parseFloat(amount) > 0) || !date || add.isPending}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-extrabold disabled:opacity-40">
            <Plus size={13} strokeWidth={3} /> Set aside
          </button>
        </div>
        {date && <p className="text-[11px] font-semibold text-slate-500 mt-1.5">Counts toward the week of <span className="font-extrabold text-slate-700">{weekRangeOf(date)}</span></p>}
        {add.isError && <p className="text-[11px] font-bold text-rose-600 mt-1">Could not save — check connection</p>}
      </div>
      <div className="flex-1">
        <p className="px-4 pt-2.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Waiting to be fed</p>
        {unfed.length === 0 ? (
          <p className="px-4 py-3 text-xs font-semibold text-slate-400">Nothing waiting — all ATM money has been fed.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {unfed.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 px-4 py-2">
                <div>
                  <p className="text-sm font-extrabold text-slate-900 tabular-nums">{fmt(a.amount)}</p>
                  <p className="text-[11px] font-semibold text-slate-500">Set aside {pretty(a.date)} · week of {weekRangeOf(a.date)}</p>
                </div>
                <span className="flex items-center gap-1.5">
                  <DatedAction label="Mark fed" confirmLabel="Fed" tone="amber" small onSave={(fedDate) => fed.mutate({ id: a.id, fedDate })} busy={fed.isPending} />
                  <button onClick={() => remove.mutate(a.id)} className="text-slate-300 hover:text-rose-500" title="Remove"><X size={14} /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// ── Deposit history ──────────────────────────────────────────────────────────

function WeekDetail({ week }) {
  const refresh = useRefresh()
  const undo = useMutation({ mutationFn: (id) => unmarkDeposited(id), onSuccess: refresh })
  const fed = useMutation({ mutationFn: ({ id, fedDate }) => updateAtm(id, { fedDate }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id) => deleteAtm(id), onSuccess: refresh })
  const Part = ({ title, icon, part, kind, lines }) => (
    <div className="bg-white rounded-xl border border-slate-200 p-3">
      <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5">{icon} {title}</p>
      <div className="space-y-0.5 text-xs tabular-nums">
        {lines.map(([l, v]) => <div key={l} className="flex justify-between"><span className="font-semibold text-slate-500">{l}</span><span className="font-bold text-slate-800">{v}</span></div>)}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        {part.deposit ? (
          <>
            <span className="text-[11px] font-bold text-emerald-700">Deposited {pretty(part.deposit.depositedOn)} · marked at {fmt(part.deposit.amountAtMark)}</span>
            <button onClick={() => undo.mutate(part.deposit.id)} className="flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800"><Undo2 size={12} /> Undo</button>
          </>
        ) : week.complete ? <MarkDeposit week={week} kind={kind} amount={part.amount} small /> : <span className="text-[11px] font-semibold text-slate-400">Scheduled Saturday {pretty(week.weekEnd)}</span>}
      </div>
    </div>
  )
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 px-4 py-3">
      <Part title="Grocery" icon={<ShoppingBasket size={12} />} part={week.grocery} kind="GROCERY"
        lines={[['POS cash on hand', fmt(week.grocery.amount)], ['Days with POS data', `${week.grocery.daysWithData}/7`]]} />
      <Part title="Lottery" icon={<Ticket size={12} />} part={week.lottery} kind="LOTTERY"
        lines={[['Act. COH', fmt(week.lottery.cashOnHand)], ['− ATM money', fmt(week.lottery.atmTotal)], ['Deposit', fmt(week.lottery.amount)], ['Days with lottery data', `${week.lottery.daysWithData}/7`]]} />
      <div className="bg-white rounded-xl border border-slate-200 p-3">
        <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5"><Banknote size={12} /> ATM money this week</p>
        {week.atm.length === 0 ? <p className="text-xs font-semibold text-slate-400">None</p> : week.atm.map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-2 py-0.5 text-xs">
            <span className="font-extrabold text-slate-900 tabular-nums">{fmt(a.amount)} <span className="font-semibold text-slate-500">· {pretty(a.date)}</span></span>
            <span className="flex items-center gap-1">
              {a.fedDate ? (
                <button onClick={() => fed.mutate({ id: a.id, fedDate: null })} title="Clear the fed date"
                  className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">Fed {pretty(a.fedDate)}</button>
              ) : (
                <DatedAction label="Mark fed" confirmLabel="Fed" tone="amber" small onSave={(fedDate) => fed.mutate({ id: a.id, fedDate })} />
              )}
              <button onClick={() => remove.mutate(a.id)} className="text-slate-300 hover:text-rose-500" title="Remove"><X size={13} /></button>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function History({ weeks }) {
  const [filter, setFilter] = useState('all') // all | waiting | deposited
  const [open, setOpen] = useState({})
  const [pageSize, setPageSize] = useState(8)
  const [page, setPage] = useState(1)
  const waiting = (w) => w.complete && (!w.grocery.deposit || !w.lottery.deposit)
  const deposited = (w) => w.grocery.deposit && w.lottery.deposit
  const rows = weeks.filter((w) => filter === 'all' || (filter === 'waiting' ? waiting(w) : deposited(w)))
  const size = pageSize === 'all' ? Math.max(rows.length, 1) : pageSize
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const shown = rows.slice((page - 1) * size, page * size)
  const total = (k, f) => rows.reduce((t, w) => t + w[k][f], 0)
  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'
  const td = 'px-3 py-2.5 text-xs text-right tabular-nums whitespace-nowrap'
  const counts = { all: weeks.length, waiting: weeks.filter(waiting).length, deposited: weeks.filter(deposited).length }

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
        <div>
          <p className="text-sm font-extrabold text-slate-900">Deposit history</p>
          <p className="text-[11px] font-semibold text-slate-500">One row per week, Sunday – Saturday · click a row for details</p>
        </div>
        <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs">
          {[['all', 'All'], ['waiting', 'Waiting'], ['deposited', 'Deposited']].map(([k, l]) => (
            <button key={k} onClick={() => { setFilter(k); setPage(1) }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-lg ${filter === k ? `${k === 'waiting' ? 'bg-amber-500' : k === 'deposited' ? 'bg-emerald-600' : 'bg-blue-600'} text-white font-extrabold shadow-sm` : 'text-slate-700 font-bold hover:bg-white'}`}>
              {l}<span className={`px-1.5 rounded-md text-[11px] font-extrabold tabular-nums ${filter === k ? 'bg-white/25' : 'bg-slate-200 text-slate-700'}`}>{counts[k]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gradient-to-r from-slate-100 via-indigo-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
            <tr>
              <th className={`${th} text-left border-l-4 border-l-transparent`}>Week</th>
              <th className={`${th} text-right`}>Grocery deposit</th>
              <th className={`${th} text-left`}>Status</th>
              <th className={`${th} text-right border-l border-slate-200`}>Lottery Act. COH</th>
              <th className={`${th} text-right`}>− ATM</th>
              <th className={`${th} text-right`}>Lottery deposit</th>
              <th className={`${th} text-left`}>Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-xs font-semibold text-slate-400">No weeks match this filter.</td></tr>
            )}
            {shown.map((w) => {
              const isOpen = !!open[w.weekStart]
              const accent = !w.complete ? 'border-l-blue-400' : deposited(w) ? 'border-l-emerald-500' : 'border-l-amber-400'
              const short = (n) => n < 7 && <span className="ml-1 text-[10px] font-extrabold text-amber-700" title={`${7 - n} day(s) without data`}>{n}/7</span>
              return (
                <Fragment key={w.weekStart}>
                  <tr className="border-b border-slate-100 cursor-pointer hover:bg-blue-50/40" onClick={() => setOpen((p) => ({ ...p, [w.weekStart]: !p[w.weekStart] }))}>
                    <td className={`px-3 py-2.5 text-xs font-extrabold text-slate-900 whitespace-nowrap border-l-4 ${accent}`}>
                      <span className="flex items-center gap-1.5">
                        <ChevronRight size={13} strokeWidth={2.5} className={`text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                        {weekLabel(w)}
                        {!w.complete && <span className="text-[10px] font-bold text-blue-700">this week</span>}
                      </span>
                    </td>
                    <td className={`${td} font-extrabold text-slate-900`}>{fmt(w.grocery.amount)}{short(w.grocery.daysWithData)}</td>
                    <td className="px-3 py-2.5"><StatusPill week={w} part={w.grocery} /></td>
                    <td className={`${td} text-slate-700 border-l border-slate-100`}>{fmt(w.lottery.cashOnHand)}{short(w.lottery.daysWithData)}</td>
                    <td className={`${td} ${w.lottery.atmTotal ? 'text-amber-800 font-bold' : 'text-slate-300'}`}>{w.lottery.atmTotal ? fmt(w.lottery.atmTotal) : '—'}</td>
                    <td className={`${td} font-extrabold text-slate-900`}>{fmt(w.lottery.amount)}</td>
                    <td className="px-3 py-2.5"><StatusPill week={w} part={w.lottery} /></td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-slate-50/80 border-b border-slate-200">
                      <td colSpan={7} className="p-0"><WeekDetail week={w} /></td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot className="bg-slate-900 text-white">
              <tr>
                <td className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider border-l-4 border-l-transparent">Total · {rows.length} week{rows.length !== 1 ? 's' : ''}</td>
                <td className={`${td} py-3 font-extrabold`}>{fmt(total('grocery', 'amount'))}</td>
                <td />
                <td className={`${td} py-3 font-bold`}>{fmt(total('lottery', 'cashOnHand'))}</td>
                <td className={`${td} py-3 font-bold text-amber-300`}>{fmt(total('lottery', 'atmTotal'))}</td>
                <td className={`${td} py-3 font-extrabold`}>{fmt(total('lottery', 'amount'))}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {rows.length > 0 && (
        <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-t border-slate-100">
          <span className="text-xs font-semibold text-slate-500 tabular-nums">Weeks {(page - 1) * size + 1}–{Math.min(page * size, rows.length)} of {rows.length}</span>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              Rows
              <select value={pageSize} onChange={(e) => { setPageSize(e.target.value === 'all' ? 'all' : Number(e.target.value)); setPage(1) }}
                className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-600">
                <option value={8}>8</option><option value={16}>16</option><option value="all">All</option>
              </select>
            </label>
            {pages > 1 && (
              <div className="flex items-center gap-1">
                <button onClick={() => setPage((p) => p - 1)} disabled={page === 1} className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">←</button>
                <span className="px-2 text-xs font-bold text-slate-600 tabular-nums">{page} / {pages}</span>
                <button onClick={() => setPage((p) => p + 1)} disabled={page === pages} className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">→</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function BankDeposits() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['deposits'], queryFn: getDeposits })
  if (isLoading) return <p className="text-slate-400 text-sm">Loading…</p>
  if (isError) return <p className="text-rose-600 text-sm font-semibold">Could not load deposits.</p>
  return (
    <div className="space-y-5">
      <div>
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">To do</p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-stretch">
          <ReadyToDeposit weeks={data.weeks} />
          <AtmPanel weeks={data.weeks} />
        </div>
      </div>
      <History weeks={data.weeks} />
    </div>
  )
}
