import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getSettings, updateSettings } from '../api/settings'
import { getUsers, createUser, updateUser } from '../api/users'
import { getLotterySettings, updateLotterySettings, testLotteryConnection } from '../api/lottery'
import { Link } from 'react-router-dom'
import { getDummies, saveDummyBooks } from '../api/settings_dummies'
import AccessEditor, { AccessSummary, useCatalog } from '../components/AccessEditor'

function SettingsPanel() {
  const qc = useQueryClient()
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: getSettings })
  const [tolerance, setTolerance] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => { if (settings) setTolerance(String(settings.toleranceTickets)) }, [settings])

  const mutation = useMutation({
    mutationFn: () => updateSettings({ toleranceTickets: Number(tolerance) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); setSaved(true); setTimeout(() => setSaved(false), 2000) },
  })

  return (
    <div className="card mb-6">
      <h3 className="font-medium mb-3">App Settings</h3>
      <div className="flex items-end gap-3">
        <div className="flex-1 max-w-xs">
          <label className="label">Mismatch Tolerance (tickets)</label>
          <input className="input" type="number" min="0" max="100" value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
          <p className="text-gray-400 text-xs mt-1">Mismatches within this threshold show as warning, not error.</p>
        </div>
        <button className="btn-primary btn-sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
          {saved ? '✓ Saved' : 'Save'}
        </button>
      </div>
    </div>
  )
}

// Empty-bin dummies. Game-000 cards (printable) are recognised automatically;
// dummies cut from real tickets are registered here by scanning them once.
function DummyBarcodesPanel() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['dummies'], queryFn: getDummies })
  const [scan, setScan] = useState('')
  const [label, setLabel] = useState('')
  const [msg, setMsg] = useState(null) // { ok, text }
  const registered = data?.registered || []

  const save = useMutation({
    mutationFn: (list) => saveDummyBooks(list),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dummies'] }),
    onError: () => setMsg({ ok: false, text: 'Save failed — check connection' }),
  })

  function add() {
    const digits = scan.trim()
    if (!/^\d{13,}$/.test(digits)) return setMsg({ ok: false, text: 'That doesn’t look like a ticket barcode — scan the card into this box.' })
    const key = digits.slice(0, 10)
    if (key.startsWith('000')) return setMsg({ ok: true, text: 'Game 000 cards are already recognised — no need to register.' })
    if (registered.some((d) => d.key === key)) return setMsg({ ok: true, text: 'This dummy is already registered.' })
    save.mutate([...registered, { key, label: label.trim() }], {
      onSuccess: () => { setScan(''); setLabel(''); setMsg({ ok: true, text: `Registered game ${key.slice(0, 3)} · book ${key.slice(3)}.` }) },
    })
  }

  return (
    <div className="card mb-6">
      <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
        <div>
          <h3 className="font-medium">Empty-bin dummy barcodes</h3>
          <p className="text-gray-400 text-xs mt-0.5 max-w-xl">
            Scanned into bins that have no book. Dummies never count as activated books, and a real book replacing one is still caught.
          </p>
        </div>
        <Link to="/dummy-barcodes" className="btn-primary btn-sm">Open printable sheet</Link>
      </div>

      <p className="text-xs font-semibold text-gray-600 mb-1.5">Printable cards (game 000) — recognised automatically</p>
      <div className="flex flex-wrap gap-1.5 mb-4">
        {(data?.builtIn || []).map((d) => (
          <span key={d.code} className="px-2 py-1 rounded-lg bg-gray-100 text-xs font-semibold text-gray-700">
            {d.bins} · ends {d.endNumber}
          </span>
        ))}
      </div>

      <p className="text-xs font-semibold text-gray-600 mb-1.5">Your own dummy cards (cut from real tickets)</p>
      {registered.length === 0 ? (
        <p className="text-xs text-gray-400 mb-2">None registered yet.</p>
      ) : (
        <ul className="mb-2 divide-y divide-gray-100 border border-gray-100 rounded-lg">
          {registered.map((d) => (
            <li key={d.key} className="flex items-center justify-between px-3 py-1.5 text-xs">
              <span>
                <span className="font-semibold text-gray-800 tabular-nums">Game {d.key.slice(0, 3)} · book {d.key.slice(3)}</span>
                {d.label && <span className="text-gray-500"> — {d.label}</span>}
              </span>
              <button onClick={() => save.mutate(registered.filter((x) => x.key !== d.key))}
                className="text-gray-400 hover:text-red-600 px-1" title="Remove">✕</button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-2 flex-wrap">
        <div className="flex-1 min-w-[220px]">
          <label className="label">Scan a dummy card</label>
          <input className="input" value={scan} placeholder="Scan barcode here…" onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
        </div>
        <div className="w-56">
          <label className="label">Label (optional)</label>
          <input className="input" value={label} placeholder="e.g. $10 / $20 bins" onChange={(e) => setLabel(e.target.value)} />
        </div>
        <button className="btn-secondary btn-sm" onClick={add} disabled={!scan.trim() || save.isPending}>Register</button>
      </div>
      {msg && <p className={`text-xs mt-2 ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
    </div>
  )
}

function PosSettingsPanel() {
  const qc = useQueryClient()
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: getSettings })
  const [token, setToken] = useState('')
  const [storeId, setStoreId] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (settings) {
      setToken(settings.posApiToken || '')
      setStoreId(settings.posStoreId || '')
    }
  }, [settings])

  const mutation = useMutation({
    mutationFn: () => updateSettings({ posApiToken: token, posStoreId: storeId }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); setSaved(true); setTimeout(() => setSaved(false), 2000) },
  })

  return (
    <div className="card mb-6">
      <h3 className="font-medium mb-3">POS Integration</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <div>
          <label className="label">API Token</label>
          <input
            className="input"
            type="text"
            placeholder="u53770-..."
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <p className="text-gray-400 text-xs mt-1">Token from NRS POS URL (long-lived, paste once)</p>
        </div>
        <div>
          <label className="label">Store ID</label>
          <input
            className="input"
            type="text"
            placeholder="65302"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          />
          <p className="text-gray-400 text-xs mt-1">Your store ID from the POS URL</p>
        </div>
      </div>
      <button className="btn-primary btn-sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
        {saved ? '✓ Saved' : 'Save'}
      </button>
    </div>
  )
}

function LotterySettingsPanel() {
  const qc = useQueryClient()
  const { data: settings } = useQuery({ queryKey: ['lottery-settings'], queryFn: getLotterySettings })
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [saved, setSaved] = useState(false)
  const [testResult, setTestResult] = useState(null)

  useEffect(() => { if (settings) setUsername(settings.username || '') }, [settings])

  const saveMutation = useMutation({
    // Blank password means "keep the one already stored".
    mutationFn: () => updateLotterySettings(password ? { username, password } : { username }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lottery-settings'] })
      setPassword('')
      setTestResult(null)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    },
  })

  const testMutation = useMutation({
    mutationFn: testLotteryConnection,
    onSuccess: (data) => {
      setTestResult(data)
      qc.invalidateQueries({ queryKey: ['lottery-settings'] })
    },
    onError: (e) => setTestResult({ ok: false, steps: [{ step: 'request', ok: false, error: e.response?.data?.error || 'Connection failed' }] }),
  })

  return (
    <div className="card mb-6">
      <h3 className="font-medium mb-3">Mass Lottery Portal</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <div>
          <label className="label">Username</label>
          <input
            className="input"
            type="text"
            autoComplete="off"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div>
          <label className="label">Password</label>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder={settings?.hasPassword ? '•••••••• (saved)' : 'Enter password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="text-gray-400 text-xs mt-1">
            {settings?.hasPassword ? 'Leave blank to keep the saved password.' : 'Stored encrypted; used to refresh the portal token.'}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          className="btn-primary btn-sm"
          onClick={() => saveMutation.mutate()}
          disabled={!username.trim() || saveMutation.isPending}
        >
          {saved ? '✓ Saved' : 'Save'}
        </button>
        <button
          className="btn-secondary btn-sm"
          onClick={() => { setTestResult(null); testMutation.mutate() }}
          disabled={!settings?.hasPassword || testMutation.isPending}
        >
          {testMutation.isPending ? 'Testing…' : 'Test Connection'}
        </button>
      </div>

      {testResult && (
        <div className={`mt-3 p-3 rounded-lg border ${testResult.ok ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
          <p className={`text-sm font-semibold ${testResult.ok ? 'text-green-700' : 'text-red-600'}`}>
            {testResult.ok ? '✓ Connected to Mass Lottery' : '✗ Connection failed'}
          </p>
          <div className="mt-2 space-y-1">
            {(testResult.steps || []).map((s) => (
              <div key={s.step} className="text-xs">
                <span className={s.ok ? 'text-green-600' : 'text-red-600'}>{s.ok ? '✓' : '✗'}</span>
                <span className="ml-1.5 font-medium text-gray-600">{s.step}</span>
                {s.ok && s.reachedApp && <span className="text-gray-400"> — portal reachable from this server (HTTP {s.status})</span>}
                {s.ok && s.locationId && <span className="text-gray-400"> — location {s.locationId}, cookies: {s.cookies?.join(', ')}</span>}
                {s.ok && s.weeksReturned != null && <span className="text-gray-400"> — {s.weeksReturned} weeks for {s.endDate}</span>}
                {!s.ok && <span className="text-gray-500"> — {s.error}</span>}
                {s.primedCookies?.length > 0 && <span className="text-gray-400"> (sent: {s.primedCookies.join(', ')})</span>}
                {!s.ok && s.detail && <pre className="text-[10px] text-gray-400 mt-0.5 whitespace-pre-wrap">{s.detail}</pre>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

const ROLES = ['ADMIN', 'REVIEWER', 'OPERATOR']

// Create and edit share a dialog because they differ in only two ways: email
// is fixed once set, and an existing user's password is only overwritten when
// a new one is typed.
function UserModal({ initial, onClose }) {
  const qc = useQueryClient()
  const isEdit = Boolean(initial)
  const [form, setForm] = useState(
    initial
      ? { name: initial.name, role: initial.role, password: '', active: initial.active }
      : { name: '', email: '', password: '', role: 'OPERATOR' }
  )
  const [error, setError] = useState('')
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const mutation = useMutation({
    mutationFn: (data) => (isEdit ? updateUser(initial.id, data) : createUser(data)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); onClose() },
    onError: (e) => setError(e.response?.data?.error || 'Failed to save'),
  })

  function handleSubmit(e) {
    e.preventDefault()
    const data = { ...form }
    if (isEdit && !data.password) delete data.password
    mutation.mutate(data)
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="font-semibold text-gray-900">{isEdit ? `Edit ${initial.name}` : 'Add User'}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-3">
          <div>
            <label className="label">Name *</label>
            <input className="input" value={form.name} onChange={set('name')} required />
          </div>
          {!isEdit && (
            <div>
              <label className="label">Email *</label>
              <input className="input" type="email" value={form.email} onChange={set('email')} required />
            </div>
          )}
          <div>
            <label className="label">{isEdit ? 'New Password (leave blank to keep)' : 'Password *'}</label>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={set('password')}
              required={!isEdit}
              minLength={6}
            />
          </div>
          <div>
            <label className="label">Role *</label>
            <select className="input" value={form.role} onChange={set('role')}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          {isEdit && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.active} onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
              <span className="text-sm text-gray-700">Active</span>
            </label>
          )}
          {error && <p className="text-red-600 text-xs">{error}</p>}
          <div className="flex gap-2 pt-1">
            <button type="submit" className="btn-primary btn-sm" disabled={mutation.isPending}>
              {mutation.isPending ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function UsersPanel() {
  const qc = useQueryClient()
  const { data: users = [], isLoading } = useQuery({ queryKey: ['users'], queryFn: getUsers })
  // null = closed, 'create' = new user, otherwise the user being edited.
  const [modal, setModal] = useState(null)
  const [accessFor, setAccessFor] = useState(null)
  const { data: catalog } = useCatalog()

  const toggleMutation = useMutation({
    mutationFn: ({ id, active }) => updateUser(id, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  })

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="font-medium">Users &amp; Access</h3>
          <p className="text-gray-400 text-xs mt-0.5">Choose what each person can see and do. Admins always have full access.</p>
        </div>
        <button className="btn-primary btn-sm" onClick={() => setModal('create')}>+ Add User</button>
      </div>

      {modal && <UserModal initial={modal === 'create' ? null : modal} onClose={() => setModal(null)} />}
      {accessFor && <AccessEditor user={accessFor} onClose={() => setAccessFor(null)} />}

      {isLoading ? <p className="text-gray-400 text-xs">Loading…</p> : (
        <div className="divide-y divide-gray-50">
          {users.map((u) => (
            <div key={u.id} className={`flex items-center justify-between gap-4 py-2.5 ${!u.active ? 'opacity-50' : ''}`}>
              <div className="min-w-0">
                <p className="font-medium text-sm">{u.name}</p>
                <p className="text-gray-400 text-xs">{u.email}</p>
              </div>
              <div className="flex-1 min-w-0 hidden md:block"><AccessSummary user={u} catalog={catalog} /></div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`badge ${u.role === 'ADMIN' ? 'badge-red' : u.role === 'REVIEWER' ? 'badge-blue' : 'badge-green'}`}>{u.role}</span>
                <button className="btn-primary btn-sm" onClick={() => setAccessFor(u)}>Access</button>
                <button className="btn-secondary btn-sm" onClick={() => setModal(u)}>Edit</button>
                <button
                  className={`btn-sm ${u.active ? 'btn-secondary' : 'btn-primary'}`}
                  onClick={() => toggleMutation.mutate({ id: u.id, active: !u.active })}
                >
                  {u.active ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Settings() {
  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">Settings &amp; Users</h2>
      <SettingsPanel />
      <DummyBarcodesPanel />
      <PosSettingsPanel />
      <LotterySettingsPanel />
      <UsersPanel />
    </div>
  )
}
