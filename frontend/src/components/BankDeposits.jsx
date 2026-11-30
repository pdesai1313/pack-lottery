import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Landmark, ShoppingBasket, Ticket, CheckCircle2, AlertTriangle, Plus, Undo2, X } from 'lucide-react'
import { getDeposits, addAtm, updateAtm, deleteAtm, markDeposited, unmarkDeposited, localToday } from '../api/deposits'

// Reports → Bank Deposits. Weeks run Sunday–Saturday; once Saturday is
// reached a week's two deposits are "scheduled" and get marked by hand once
// the money is in the bank.

function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
const pretty = (d, opts = { month: 'short', day: 'numeric' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })
function weekOf(date) {
  const d = new Date(`${date}T00:00:00Z`)
  const start = new Date(d); start.setUTCDate(d.getUTCDate() - d.getUTCDay())
  const end = new Date(start); end.setUTCDate(start.getUTCDate() + 6)
  const iso = (x) => x.toISOString().slice(0, 10)
  return `${pretty(iso(start))} – ${pretty(iso(end))}`
}

// "Mark fed" asks for the date the ATM was actually loaded (today by default).
function FedButton({ onSave }) {
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(localToday())
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} title="Record when the ATM was loaded"
        className="px-2 py-0.5 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-extrabold">
        Mark fed
      </button>
    )
  }
  return (
    <span className="flex items-center gap-1">
      <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
        className="px-1.5 py-0.5 rounded-md border border-slate-200 text-[11px] font-bold tabular-nums focus:outline-none focus:border-blue-600" />
      <button onClick={() => { onSave(date); setOpen(false) }} disabled={!date}
        className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[11px] font-extrabold disabled:opacity-40">Fed</button>
    </span>
  )
}

function DaysBadge({ n }) {
  return (
    <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded-md tabular-nums ${n === 7 ? 'bg-slate-100 text-slate-500' : 'bg-amber-100 text-amber-800'}`}
      title={n === 7 ? 'All 7 days have data' : `${7 - n} day(s) have no data yet`}>
      {n}/7 days
    </span>
  )
}

function DepositStatus({ week, kind, deposit, amount }) {
  const qc = useQueryClient()
  const [picking, setPicking] = useState(false)
  const [date, setDate] = useState(localToday())
  const refresh = () => qc.invalidateQueries({ queryKey: ['deposits'] })
  const mark = useMutation({ mutationFn: () => markDeposited({ weekStart: week.weekStart, kind, depositedOn: date }), onSuccess: () => { setPicking(false); refresh() } })
  const undo = useMutation({ mutationFn: () => unmarkDeposited(deposit.id), onSuccess: refresh })

  if (deposit) {
    const changed = Math.abs(deposit.amountAtMark - amount) >= 0.01
    return (
      <div className="mt-auto">
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200">
          <span className="flex items-center gap-1.5 text-xs font-extrabold text-emerald-800">
            <CheckCircle2 size={14} strokeWidth={2.5} /> Deposited {pretty(deposit.depositedOn)}
          </span>
          <button onClick={() => undo.mutate()} disabled={undo.isPending} title="Undo — mark as not deposited"
            className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-900">
            <Undo2 size={12} /> Undo
          </button>
        </div>
        {changed && (
          <p className="flex items-center gap-1 text-[11px] font-bold text-amber-800 mt-1.5">
            <AlertTriangle size={12} /> Marked at {fmt(deposit.amountAtMark)} — figures have changed since
          </p>
        )}
      </div>
    )
  }
  if (!week.complete) {
    return <p className="mt-auto text-[11px] font-semibold text-slate-400">Week in progress — scheduled on Saturday {pretty(week.weekEnd)}</p>
  }
  if (picking) {
    return (
      <div className="mt-auto flex items-center gap-1.5 flex-wrap">
        <span className="text-[11px] font-bold text-slate-600">Deposited on</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
          className="px-2 py-1 rounded-lg border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600" />
        <button onClick={() => mark.mutate()} disabled={!date || mark.isPending}
          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold disabled:opacity-40">Confirm</button>
        <button onClick={() => setPicking(false)} className="p-1 text-slate-400 hover:text-slate-700" title="Cancel"><X size={14} /></button>
      </div>
    )
  }
  return (
    <button onClick={() => setPicking(true)}
      className="mt-auto w-full py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-extrabold shadow-sm">
      Mark {fmt(amount)} as deposited
    </button>
  )
}

function AtmMoney({ week }) {
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(week.weekStart <= localToday() && localToday() <= week.weekEnd ? localToday() : week.weekStart)
  const [error, setError] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['deposits'] })
  const add = useMutation({
    mutationFn: () => addAtm({ date, amount: parseFloat(amount) }),
    onSuccess: () => {
      setAdding(false); setAmount(''); setError('')
      refresh()
    },
    onError: () => setError('Could not save'),
  })
  const fed = useMutation({ mutationFn: ({ id, fedDate }) => updateAtm(id, { fedDate }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id) => deleteAtm(id), onSuccess: refresh })
  const outsideWeek = date && (date < week.weekStart || date > week.weekEnd)

  return (
    <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">ATM money set aside</p>
        {!adding && (
          <button onClick={() => setAdding(true)} className="flex items-center gap-0.5 text-[11px] font-extrabold text-blue-700 hover:text-blue-900">
            <Plus size={12} strokeWidth={3} /> Add
          </button>
        )}
      </div>
      {week.atm.length === 0 && !adding && <p className="text-[11px] font-semibold text-slate-400 mt-1">None this week</p>}
      {week.atm.map((a) => (
        <div key={a.id} className="flex items-center justify-between gap-2 mt-1.5 text-xs">
          <span className="font-extrabold text-slate-900 tabular-nums">{fmt(a.amount)} <span className="font-semibold text-slate-500">· set aside {pretty(a.date)}</span></span>
          <span className="flex items-center gap-1.5">
            {a.fedDate ? (
              <button onClick={() => fed.mutate({ id: a.id, fedDate: null })} title="Click to clear the fed date"
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
                <CheckCircle2 size={11} strokeWidth={2.5} /> Fed {pretty(a.fedDate)}
              </button>
            ) : (
              <FedButton onSave={(fedDate) => fed.mutate({ id: a.id, fedDate })} />
            )}
            <button onClick={() => remove.mutate(a.id)} className="text-slate-300 hover:text-rose-500" title="Remove"><X size={13} /></button>
          </span>
        </div>
      ))}
      {adding && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div className="relative w-28">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">$</span>
              <input type="number" min="0" step="1" autoFocus placeholder="2500" value={amount} onChange={(e) => setAmount(e.target.value)}
                className="w-full pl-5 pr-2 py-1 rounded-lg border border-slate-200 text-xs font-extrabold tabular-nums focus:outline-none focus:border-blue-600" />
            </div>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 text-xs font-bold tabular-nums focus:outline-none focus:border-blue-600" />
            <button onClick={() => add.mutate()} disabled={!(parseFloat(amount) > 0) || !date || add.isPending}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold disabled:opacity-40">Save</button>
            <button onClick={() => { setAdding(false); setError('') }} className="text-slate-400 hover:text-slate-700" title="Cancel"><X size={14} /></button>
          </div>
          {outsideWeek && <p className="text-[11px] font-bold text-amber-800">That date is outside this week — it will count toward the week of {weekOf(date)}.</p>}
          {error && <p className="text-[11px] font-bold text-rose-600">{error}</p>}
        </div>
      )}
    </div>
  )
}

function WeekCard({ week, isCurrent }) {
  const both = week.grocery.deposit && week.lottery.deposit
  const status = !week.complete ? { label: 'In progress', cls: 'bg-blue-100 text-blue-800' }
    : both ? { label: 'Both deposited', cls: 'bg-emerald-100 text-emerald-800' }
    : { label: 'Ready to deposit', cls: 'bg-amber-100 text-amber-900' }
  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-100">
        <div>
          <p className="text-sm font-extrabold text-slate-900">
            Week of {pretty(week.weekStart)} – {pretty(week.weekEnd, { month: 'short', day: 'numeric', year: 'numeric' })}
          </p>
          <p className="text-[11px] font-semibold text-slate-500">Sunday – Saturday{isCurrent ? ' · this week' : ''}</p>
        </div>
        <span className={`text-[11px] font-extrabold px-2.5 py-1 rounded-full ${status.cls}`}>{status.label}</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-100">
        {/* Grocery */}
        <div className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-700">
              <ShoppingBasket size={14} strokeWidth={2.5} /> Grocery deposit
            </p>
            <DaysBadge n={week.grocery.daysWithData} />
          </div>
          <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(week.grocery.amount)}</p>
          <p className="text-[11px] font-semibold text-slate-500">POS cash on hand, Sunday – Saturday</p>
          <DepositStatus week={week} kind="GROCERY" deposit={week.grocery.deposit} amount={week.grocery.amount} />
        </div>
        {/* Lottery */}
        <div className="p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-indigo-700">
              <Ticket size={14} strokeWidth={2.5} /> Lottery deposit
            </p>
            <DaysBadge n={week.lottery.daysWithData} />
          </div>
          <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{fmt(week.lottery.amount)}</p>
          <div className="text-[11px] font-semibold text-slate-500 tabular-nums space-y-0.5">
            <div className="flex justify-between"><span>Lottery cash on hand (Act. COH)</span><span className="font-bold text-slate-800">{fmt(week.lottery.cashOnHand)}</span></div>
            <div className="flex justify-between"><span>− ATM money set aside</span><span className="font-bold text-slate-800">{fmt(week.lottery.atmTotal)}</span></div>
          </div>
          <AtmMoney week={week} />
          <DepositStatus week={week} kind="LOTTERY" deposit={week.lottery.deposit} amount={week.lottery.amount} />
        </div>
      </div>
    </div>
  )
}

export default function BankDeposits() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['deposits'], queryFn: getDeposits })
  if (isLoading) return <p className="text-slate-400 text-sm">Loading…</p>
  if (isError) return <p className="text-rose-600 text-sm font-semibold">Could not load deposits.</p>

  const pending = data.weeks.filter((w) => w.complete)
  const pendingGrocery = pending.filter((w) => !w.grocery.deposit)
  const pendingLottery = pending.filter((w) => !w.lottery.deposit)
  const sum = (ws, k) => ws.reduce((t, w) => t + w[k].amount, 0)

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap px-4 py-3 rounded-2xl bg-white border border-slate-200/90 shadow-sm">
        <span className="p-2 rounded-xl bg-indigo-50 text-indigo-600"><Landmark size={18} strokeWidth={2.5} /></span>
        <div className="flex-1 min-w-[200px]">
          <p className="text-sm font-extrabold text-slate-900">Waiting to be deposited</p>
          <p className="text-[11px] font-semibold text-slate-500">Weeks that have ended but aren’t marked deposited yet</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <span className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-extrabold text-emerald-800 tabular-nums">
            Grocery {fmt(sum(pendingGrocery, 'grocery'))} <span className="font-semibold">· {pendingGrocery.length} wk</span>
          </span>
          <span className="px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-extrabold text-indigo-800 tabular-nums">
            Lottery {fmt(sum(pendingLottery, 'lottery'))} <span className="font-semibold">· {pendingLottery.length} wk</span>
          </span>
        </div>
      </div>
      {data.weeks.map((w, i) => <WeekCard key={w.weekStart} week={w} isCurrent={i === 0} />)}
    </div>
  )
}
