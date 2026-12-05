import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Receipt, BadgeDollarSign, Boxes, PieChart, CheckCircle2 } from 'lucide-react'
import { getSettlements, syncSettlements } from '../api/settlements'
import { useAuth } from '../context/AuthContext'

// Reports → Instant Settlement. Every book the Mass Lottery settled (billed in
// full, pack value − commission), fetched weekly from the portal, with where
// each book is now according to the shift scans. Settled ≠ sold out: a
// settled book can still be on sale in a bin — that stock is already paid for.

function fmt(n) {
  if (n == null) return '—'
  const abs = Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(n) < 0 ? '-$' : '$') + abs
}
const pretty = (d, opts = { month: 'short', day: 'numeric' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })
const weekRange = (weekEnd) => {
  const d = new Date(`${weekEnd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 6)
  return `${pretty(d.toISOString().slice(0, 10))} – ${pretty(weekEnd)}`
}
const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/(\d)x\b/g, '$1X') // "200x" → "200X"

function denomCls(v) {
  if (v >= 50) return 'bg-amber-100 text-amber-900 border-amber-300'
  if (v === 30) return 'bg-violet-100 text-violet-900 border-violet-300'
  if (v === 20) return 'bg-emerald-100 text-emerald-900 border-emerald-300'
  if (v === 10) return 'bg-sky-100 text-sky-900 border-sky-300'
  if (v === 5) return 'bg-orange-100 text-orange-900 border-orange-300'
  return 'bg-slate-100 text-slate-800 border-slate-300'
}

const WHERE = {
  in_bin:     { label: 'Still selling', cls: 'bg-teal-100 text-teal-800 border-teal-200' },
  sold_out:   { label: 'Sold out', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  sold_whole: { label: 'Sold whole', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  untracked:  { label: 'Not tracked', cls: 'bg-white text-slate-400 border-slate-200 border-dashed' },
}

function Kpi({ icon, accent, label, value, sub, children }) {
  return (
    <div className="h-full flex flex-col bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
      <div className={`h-1.5 w-full ${accent}`} />
      <div className="flex-1 flex flex-col gap-2 p-4">
        <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">{icon} {label}</p>
        {value != null && <p className="text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">{value}</p>}
        {sub && <p className="text-xs font-semibold text-slate-500">{sub}</p>}
        {children}
      </div>
    </div>
  )
}

export default function InstantSettlement() {
  const qc = useQueryClient()
  const { user } = useAuth()
  const canRefresh = ['ADMIN', 'REVIEWER'].includes(user?.role)
  const [weekEnd, setWeekEnd] = useState(undefined) // undefined = latest week with settlements
  const [where, setWhere] = useState('all')
  const { data, isLoading, isError } = useQuery({ queryKey: ['settlements', weekEnd ?? 'latest'], queryFn: () => getSettlements(weekEnd) })
  const refresh = useMutation({
    mutationFn: () => syncSettlements(true),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settlements'] }); qc.invalidateQueries({ queryKey: ['reports'] }) },
  })

  if (isLoading) return <p className="text-slate-400 text-sm">Loading…</p>
  if (isError) return <p className="text-rose-600 text-sm font-semibold">Could not load settlements.</p>

  const books = data.books
  const inBin = books.filter((b) => b.location.status === 'in_bin')
  const billed = books.reduce((t, b) => t + b.packValue, 0)
  const commission = books.reduce((t, b) => t + b.commission, 0)
  const ticketsLeft = inBin.reduce((t, b) => t + b.location.remaining, 0)
  const stockValue = inBin.reduce((t, b) => t + b.location.remainingValue, 0)
  const reasons = Object.entries(books.reduce((m, b) => ({ ...m, [b.reason]: (m[b.reason] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])
  const counts = { all: books.length, in_bin: inBin.length, sold_out: books.filter((b) => b.location.status === 'sold_out').length,
    sold_whole: books.filter((b) => b.location.status === 'sold_whole').length, untracked: books.filter((b) => b.location.status === 'untracked').length }
  const rows = where === 'all' ? books : books.filter((b) => b.location.status === where)
  const th = 'px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider whitespace-nowrap'
  const td = 'px-3 py-2.5 text-xs tabular-nums whitespace-nowrap'

  return (
    <div className="space-y-4">
      {/* Week picker + refresh */}
      <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 rounded-2xl bg-white border border-slate-200/90 shadow-sm">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mr-1">Settled in week</span>
          <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs flex-wrap">
            {data.weeks.slice(0, 6).map((w) => {
              const active = data.weekEnd === w.weekEnd
              return (
                <button key={w.weekEnd} onClick={() => setWeekEnd(w.weekEnd)}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg ${active ? 'bg-teal-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'}`}>
                  {weekRange(w.weekEnd)}
                  <span className={`px-1.5 rounded-md text-[11px] font-extrabold tabular-nums ${active ? 'bg-white/25' : 'bg-slate-200 text-slate-700'}`}>{w.count}</span>
                </button>
              )
            })}
            <button onClick={() => setWeekEnd('all')}
              className={`px-3 py-1 rounded-lg ${data.weekEnd === 'all' ? 'bg-teal-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'}`}>
              All weeks
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-500 text-right">
            New settlements every Sunday
            {data.lastFetchedAt && <><br />Fetched {new Date(data.lastFetchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</>}
          </span>
          {canRefresh && (
            <button onClick={() => refresh.mutate()} disabled={refresh.isPending}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-60">
              <RefreshCw size={13} strokeWidth={2.5} className={refresh.isPending ? 'animate-spin' : ''} /> {refresh.isPending ? 'Fetching…' : 'Fetch latest'}
            </button>
          )}
        </div>
      </div>
      {refresh.isError && <p className="text-xs font-bold text-rose-600">Couldn’t reach the lottery portal: {refresh.error?.response?.data?.error || 'try again later'}</p>}
      {refresh.isSuccess && <p className="text-xs font-bold text-teal-700">{refresh.data.books ? `Fetched ${refresh.data.books} settled book${refresh.data.books !== 1 ? 's' : ''} across ${refresh.data.weeks} week${refresh.data.weeks !== 1 ? 's' : ''}.` : 'Up to date — nothing new from the portal.'}</p>}

      {data.weeks.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center">
          <p className="text-sm font-extrabold text-slate-900">No settlement data yet</p>
          <p className="text-xs font-semibold text-slate-500 mt-1">{canRefresh ? 'Click Fetch latest to pull the last 12 weeks from the lottery portal.' : 'An admin can fetch it from the lottery portal.'}</p>
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 items-stretch">
            <Kpi icon={<Receipt size={13} />} accent="bg-gradient-to-r from-teal-500 to-emerald-500" label="Books settled"
              value={books.length} sub={`Billed ${fmt(billed)} in pack value`} />
            <Kpi icon={<BadgeDollarSign size={13} />} accent="bg-gradient-to-r from-emerald-500 to-lime-500" label="Commission earned"
              value={fmt(commission)} sub={billed ? `${((commission / billed) * 100).toFixed(1)}% of pack value` : null} />
            <Kpi icon={<Boxes size={13} />} accent="bg-gradient-to-r from-sky-500 to-indigo-500" label="Settled stock in bins"
              value={fmt(stockValue)} sub={`${ticketsLeft.toLocaleString()} tickets left in ${inBin.length} book${inBin.length !== 1 ? 's' : ''} — already paid for`} />
            <Kpi icon={<PieChart size={13} />} accent="bg-gradient-to-r from-violet-500 to-fuchsia-500" label="Why they settled" value={reasons.length ? null : '—'}>
              <ul className="space-y-2 mt-1">
                {reasons.map(([r, n]) => (
                  <li key={r}>
                    <div className="flex justify-between text-xs"><span className="font-bold text-slate-700">{r}</span><span className="font-extrabold text-slate-900 tabular-nums">{n}</span></div>
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mt-0.5"><div className="h-1.5 bg-violet-500" style={{ width: `${(n / books.length) * 100}%` }} /></div>
                  </li>
                ))}
              </ul>
            </Kpi>
          </div>

          {/* Table */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
            <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-100">
              <div>
                <p className="text-sm font-extrabold text-slate-900">Settled books</p>
                <p className="text-[11px] font-semibold text-slate-500">Where each book is now, from the shift scans</p>
              </div>
              <div className="flex gap-0.5 bg-slate-100 p-1 rounded-xl border border-slate-200/90 text-xs flex-wrap">
                {[['all', 'All'], ['in_bin', 'Still selling'], ['sold_out', 'Sold out'], ['sold_whole', 'Sold whole'], ['untracked', 'Not tracked']].map(([k, l]) => (
                  <button key={k} onClick={() => setWhere(k)}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-lg ${where === k ? 'bg-teal-600 text-white font-extrabold shadow-sm' : 'text-slate-700 font-bold hover:bg-white'}`}>
                    {l}<span className={`px-1.5 rounded-md text-[11px] font-extrabold tabular-nums ${where === k ? 'bg-white/25' : 'bg-slate-200 text-slate-700'}`}>{counts[k]}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gradient-to-r from-slate-100 via-teal-50/60 to-slate-100 border-b-2 border-slate-200 text-slate-700">
                  <tr>
                    <th className={`${th} text-left border-l-4 border-l-transparent`}>Settled</th>
                    <th className={`${th} text-left`}>Game</th>
                    <th className={`${th} text-left`}>Book #</th>
                    <th className={`${th} text-center`}>Price</th>
                    <th className={`${th} text-right`}>Pack value</th>
                    <th className={`${th} text-right`}>Commission</th>
                    <th className={`${th} text-left`}>Reason</th>
                    <th className={`${th} text-left`}>Where now</th>
                    <th className={`${th} text-left`}>Tickets left</th>
                    <th className={`${th} text-right`}>Left value</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={10} className="px-4 py-10 text-center text-xs font-semibold text-slate-400">No settled books match this filter.</td></tr>}
                  {rows.map((b) => {
                    const loc = b.location
                    const w = WHERE[loc.status]
                    const size = b.pricePoint ? Math.round(b.packValue / b.pricePoint) : null
                    return (
                      <tr key={b.id} className={`border-b border-slate-100 ${loc.status === 'in_bin' ? 'bg-teal-50/60 hover:bg-teal-50' : 'hover:bg-slate-50/60'}`}>
                        <td className={`${td} font-extrabold text-slate-900 border-l-4 ${loc.status === 'in_bin' ? 'border-l-teal-500' : loc.status === 'untracked' ? 'border-l-slate-200' : 'border-l-emerald-400'}`}>{pretty(b.settleDate)}</td>
                        <td className="px-3 py-2.5">
                          <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-xs font-extrabold tabular-nums">{b.gameNumber}</span>
                          <p className="text-[11px] font-semibold text-slate-600 mt-0.5 max-w-[200px] truncate" title={b.gameName}>{titleCase(b.gameName)}</p>
                        </td>
                        <td className={`${td} font-bold text-slate-700 tracking-wide`}>{b.packNumber}</td>
                        <td className="px-3 py-2.5 text-center">
                          <span className={`inline-flex items-center justify-center min-w-[46px] px-2 py-0.5 rounded-lg text-xs font-extrabold border tabular-nums ${denomCls(b.pricePoint)}`}>${b.pricePoint.toFixed(0)}</span>
                        </td>
                        <td className={`${td} text-right font-bold text-slate-900`}>{fmt(b.packValue)}</td>
                        <td className={`${td} text-right font-bold text-emerald-700`}>{fmt(b.commission)}</td>
                        <td className="px-3 py-2.5"><span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-800 border border-violet-200 text-[11px] font-bold whitespace-nowrap">{b.reason}</span></td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-extrabold ${w.cls}`}
                            title={loc.status === 'untracked' ? 'Never scanned — it left its bin before barcodes were being saved (Nov 28), or was never in a bin' : undefined}>
                            {w.label}
                          </span>
                          {loc.bin && <p className="text-[11px] font-bold text-slate-600 mt-0.5">{loc.bin} <span className="font-semibold text-slate-400">· last scan {pretty(loc.lastScanDate)}</span></p>}
                          {loc.status === 'sold_whole' && <p className="text-[11px] font-semibold text-slate-500 mt-0.5">on {pretty(loc.date)}</p>}
                        </td>
                        <td className="px-3 py-2.5 min-w-[130px]">
                          {loc.status === 'in_bin' ? (
                            <div>
                              <span className="text-xs font-extrabold text-teal-800 tabular-nums">{loc.remaining}{size ? <span className="font-semibold text-slate-400"> / {size}</span> : null}</span>
                              {size && <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mt-1 w-28"><div className="h-1.5 bg-teal-500" style={{ width: `${Math.min(100, (loc.remaining / size) * 100)}%` }} /></div>}
                            </div>
                          ) : loc.status === 'sold_out' || loc.status === 'sold_whole' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500"><CheckCircle2 size={11} /> 0</span>
                          ) : <span className="text-xs font-bold text-slate-300">—</span>}
                        </td>
                        <td className={`${td} text-right font-extrabold ${loc.status === 'in_bin' ? 'text-teal-800' : 'text-slate-300'}`}>{loc.status === 'in_bin' ? fmt(loc.remainingValue) : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
                {rows.length > 0 && (
                  <tfoot className="bg-slate-900 text-white">
                    <tr>
                      <td colSpan={4} className="px-3 py-3 text-[11px] font-extrabold uppercase tracking-wider border-l-4 border-l-transparent">Total · {rows.length} book{rows.length !== 1 ? 's' : ''}</td>
                      <td className={`${td} py-3 text-right font-extrabold`}>{fmt(rows.reduce((t, b) => t + b.packValue, 0))}</td>
                      <td className={`${td} py-3 text-right font-extrabold text-emerald-300`}>{fmt(rows.reduce((t, b) => t + b.commission, 0))}</td>
                      <td colSpan={2} />
                      <td className={`${td} py-3 font-extrabold text-teal-300`}>{rows.filter((b) => b.location.status === 'in_bin').reduce((t, b) => t + b.location.remaining, 0).toLocaleString()} left</td>
                      <td className={`${td} py-3 text-right font-extrabold text-teal-300`}>{fmt(rows.filter((b) => b.location.status === 'in_bin').reduce((t, b) => t + b.location.remainingValue, 0))}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
