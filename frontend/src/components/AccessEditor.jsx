import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Lock, ShieldCheck, X, RotateCcw, Check } from 'lucide-react'
import { getPermissionCatalog, updateUser } from '../api/users'

// Settings → Users & Access: tick what a user may see and do. Admins always
// have everything; admin-only items are shown locked so it's clear why they
// can't be ticked. The server enforces every one of these.

const ROLE_LABEL = { ADMIN: 'Admin', REVIEWER: 'Reviewer', OPERATOR: 'Operator' }

export function useCatalog() {
  return useQuery({ queryKey: ['permission-catalog'], queryFn: getPermissionCatalog, staleTime: Infinity })
}

// Compact chips for a user row.
export function AccessSummary({ user, catalog }) {
  if (user.role === 'ADMIN') {
    return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[11px] font-extrabold text-indigo-800"><ShieldCheck size={11} /> Full access</span>
  }
  const label = (k) => (catalog?.grantable.find((p) => p.key === k)?.label || k).replace('Reports · ', '')
  return (
    <span className="flex flex-wrap gap-1 justify-end">
      {user.permissions.length === 0 && <span className="text-[11px] font-semibold text-slate-400">Dashboard & Newspapers only</span>}
      {user.permissions.map((k) => (
        <span key={k} className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${k.startsWith('shift.') ? 'bg-blue-50 text-blue-800' : 'bg-slate-100 text-slate-700'}`}>{label(k)}</span>
      ))}
      <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${user.customAccess ? 'bg-amber-100 text-amber-900' : 'bg-emerald-50 text-emerald-700'}`}>
        {user.customAccess ? 'Custom' : 'Role defaults'}
      </span>
    </span>
  )
}

export default function AccessEditor({ user, onClose }) {
  const qc = useQueryClient()
  const { data: catalog } = useCatalog()
  const [selected, setSelected] = useState(new Set(user.permissions))
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const save = useMutation({
    mutationFn: (permissions) => updateUser(user.id, { permissions }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); onClose() },
    onError: (e) => setError(e.response?.data?.error ? JSON.stringify(e.response.data.error) : 'Save failed'),
  })

  if (!catalog) return null
  const isAdmin = user.role === 'ADMIN'
  const defaults = new Set(catalog.roleDefaults[user.role] || [])
  const groups = [...new Set(catalog.grantable.map((p) => p.group))]
  const toggle = (k) => setSelected((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })
  const same = (a, b) => a.size === b.size && [...a].every((k) => b.has(k))
  const matchesDefaults = same(selected, defaults)

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-start justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl mt-10 overflow-hidden">
        <div className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
        <div className="flex items-start justify-between px-5 py-4 border-b border-slate-100">
          <div>
            <p className="text-lg font-extrabold text-slate-900">Access for {user.name}</p>
            <p className="text-xs font-semibold text-slate-500">{user.email} · {ROLE_LABEL[user.role]}</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Close"><X size={18} /></button>
        </div>

        <div className="px-5 py-4 space-y-5 max-h-[65vh] overflow-y-auto">
          <section>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">Always on for everyone</p>
            <div className="flex flex-wrap gap-1.5">
              {['Dashboard', 'Newspapers'].map((l) => (
                <span key={l} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800"><Check size={12} strokeWidth={3} /> {l}</span>
              ))}
            </div>
          </section>

          {isAdmin ? (
            <div className="rounded-xl bg-indigo-50 border border-indigo-200 px-4 py-3 text-sm font-semibold text-indigo-900">
              Admins always have full access, including the admin-only items below. To limit this person, change their role to Reviewer or Operator first.
            </div>
          ) : groups.map((g) => (
            <section key={g}>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">{g}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {catalog.grantable.filter((p) => p.group === g).map((p) => {
                  const on = selected.has(p.key)
                  return (
                    <label key={p.key} className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border cursor-pointer transition-colors ${on ? 'bg-blue-50 border-blue-300' : 'bg-white border-slate-200 hover:bg-slate-50'}`}>
                      <input type="checkbox" checked={on} onChange={() => toggle(p.key)} className="mt-0.5 h-4 w-4 accent-blue-600" />
                      <span>
                        <span className="block text-sm font-extrabold text-slate-900">{p.label}</span>
                        {p.hint && <span className="block text-[11px] font-semibold text-slate-500">{p.hint}</span>}
                        {defaults.has(p.key) && <span className="block text-[10px] font-bold text-emerald-700 mt-0.5">{ROLE_LABEL[user.role]} default</span>}
                      </span>
                    </label>
                  )
                })}
              </div>
            </section>
          ))}

          <section>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">Admin only — can’t be granted</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {catalog.adminOnly.map((p) => (
                <div key={p.key} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-500">
                  <Lock size={12} /> {p.label}
                </div>
              ))}
            </div>
          </section>
        </div>

        {!isAdmin && (
          <div className="flex items-center justify-between gap-2 flex-wrap px-5 py-3 border-t border-slate-100 bg-slate-50/60">
            <button onClick={() => setSelected(new Set(defaults))} disabled={matchesDefaults}
              className="flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 disabled:opacity-40">
              <RotateCcw size={13} /> Reset to {ROLE_LABEL[user.role]} defaults
            </button>
            <div className="flex items-center gap-2">
              {error && <span className="text-xs font-bold text-rose-600">{error}</span>}
              <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button onClick={() => save.mutate(matchesDefaults ? null : [...selected])} disabled={save.isPending || same(selected, new Set(user.permissions))}
                className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-40">
                {save.isPending ? 'Saving…' : 'Save access'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
