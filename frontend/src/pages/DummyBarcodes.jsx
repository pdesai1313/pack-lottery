import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import QRCode from 'qrcode'
import { Printer } from 'lucide-react'
import { getDummies } from '../api/settings_dummies'

// One card per book size, colour-matched to the app's price badges so a clerk
// can find the right one at a glance.
const THEME = {
  49:  { band: 'bg-amber-400',  ring: 'border-amber-400',  chip: 'bg-amber-100 text-amber-900',   prices: ['$50', '$30'] },
  99:  { band: 'bg-sky-500',    ring: 'border-sky-500',    chip: 'bg-sky-100 text-sky-900',       prices: ['$10', '$20'] },
  149: { band: 'bg-orange-500', ring: 'border-orange-500', chip: 'bg-orange-100 text-orange-900', prices: ['$1', '$5', '$2 Cashword'] },
  199: { band: 'bg-slate-600',  ring: 'border-slate-600',  chip: 'bg-slate-100 text-slate-800',   prices: ['$2 non-Cashword'] },
}

// QR, like the 2D code on a real ticket: the scanner types the same 29 digits
// it reads from a real ticket's code. Margin 4 is the quiet zone scanners need.
function QR({ code }) {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    QRCode.toString(code, { type: 'svg', errorCorrectionLevel: 'M', margin: 4, color: { dark: '#000000', light: '#ffffff' } })
      .then(setSvg)
  }, [code])
  return <div className="w-40 h-40 shrink-0 [&>svg]:w-full [&>svg]:h-full" data-qr={code} dangerouslySetInnerHTML={{ __html: svg }} />
}

function Card({ d }) {
  const t = THEME[d.endNumber] || THEME[199]
  return (
    <div className={`break-inside-avoid rounded-2xl border-4 ${t.ring} bg-white overflow-hidden print:rounded-none print:border-2`}>
      <div className={`${t.band} px-4 py-2 flex items-center justify-between`}>
        <span className="text-white text-sm font-extrabold tracking-widest">EMPTY BIN</span>
        <span className="text-white text-xs font-bold">Dummy · not a real book</span>
      </div>
      <div className="p-4 flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap gap-1.5 mb-2">
            {t.prices.map((p) => (
              <span key={p} className={`px-2.5 py-1 rounded-lg text-lg font-extrabold ${t.chip}`}>{p}</span>
            ))}
          </div>
          <p className="text-sm font-bold text-slate-700">For {d.bins} bins</p>
          <p className="text-xs font-semibold text-slate-500">{d.bookSize}-ticket books</p>
          <p className="text-xs font-semibold text-slate-500 mb-3">Records end ticket <span className="text-base font-extrabold text-slate-900">{d.endNumber}</span></p>
          <p className="text-[11px] font-semibold text-slate-500">Scan only into a bin with <span className="font-extrabold">no book</span>.</p>
          <p className="text-[9px] font-mono text-slate-400 mt-1 break-all">{d.code}</p>
        </div>
        <QR code={d.code} />
      </div>
    </div>
  )
}

export default function DummyBarcodes() {
  const { data, isLoading } = useQuery({ queryKey: ['dummies'], queryFn: getDummies })
  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-5 print:hidden">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-7 rounded-full bg-gradient-to-b from-blue-600 to-indigo-600" />
            <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">Empty-Bin Barcodes</h2>
          </div>
          <p className="text-slate-500 text-xs font-semibold mt-1 ml-[22px] max-w-xl">
            Print, cut and keep these at the counter. When a bin has no book, scan the card that matches the bin’s price.
            The app recognises them automatically — they are never counted as activated books.
          </p>
        </div>
        <button onClick={() => window.print()}
          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-sm font-extrabold shadow-sm">
          <Printer size={15} /> Print sheet
        </button>
      </div>
      <div className="mb-4 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800 print:hidden">
        Tip: test-scan one card into the Scan box of an open shift before cutting them all out — the End column should show the card’s end ticket.
      </div>
      {isLoading ? <p className="text-slate-400 text-sm">Loading…</p> : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 print:grid-cols-2 print:gap-6">
          {data.builtIn.map((d) => <Card key={d.code} d={d} />)}
        </div>
      )}
    </div>
  )
}
