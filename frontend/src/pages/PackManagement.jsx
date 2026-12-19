import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getPacks, createPack, updatePack, deletePack } from '../api/packs'
import StatusPill from '../components/StatusPill'

const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

// The book in the bin right now, from its last committed scan (server-derived).
function CurrentBook({ book }) {
  if (!book) return <span className="text-xs text-gray-300">No scan yet</span>
  if (book.empty) {
    return (
      <div className="leading-tight">
        <span className="inline-flex px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-extrabold">Empty</span>
        <span className="text-[11px] text-gray-500 ml-1.5">since {shortDate(book.since)}</span>
        {book.wasGameNumber && <p className="text-[11px] text-gray-400 mt-0.5">was {book.wasName || `Game ${book.wasGameNumber}`}</p>}
      </div>
    )
  }
  return (
    <div className="leading-tight">
      <p className="text-xs font-bold text-gray-900">
        {book.name || `Game ${book.gameNumber}`}
        <span className="ml-1.5 px-1.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-extrabold tabular-nums">{book.gameNumber}</span>
      </p>
      <p className="text-[11px] text-gray-500 tabular-nums mt-0.5">
        book {book.bookNumber}{book.ticketPrice ? ` · $${book.ticketPrice} × ${book.bookSize}` : ''} · since {shortDate(book.since)}
      </p>
    </div>
  )
}

function PackForm({ initial, onSave, onCancel, loading, error }) {
  const [form, setForm] = useState(initial || { packId: '', packSize: '', ticketValue: '', gameName: '' })
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  function handleSubmit(e) {
    e.preventDefault()
    // Scanner # is retired; never send it.
    const { packId, gameName, packSize, ticketValue } = form
    onSave({ packId, gameName, packSize: Number(packSize), ticketValue: Number(ticketValue) })
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className="label">Pack ID *</label>
          <input className="input" value={form.packId} onChange={set('packId')} placeholder="PACK-001" required disabled={!!initial} />
        </div>
        <div>
          <label className="label">Pack Size *</label>
          <input className="input" type="number" min="1" value={form.packSize} onChange={set('packSize')} placeholder="50" required />
        </div>
        <div>
          <label className="label">Ticket Value ($) *</label>
          <input className="input" type="number" min="0.01" step="0.01" value={form.ticketValue} onChange={set('ticketValue')} placeholder="2.00" required />
        </div>
        <div className="col-span-2">
          <label className="label">Bin label</label>
          <input className="input" value={form.gameName || ''} onChange={set('gameName')} placeholder="$10 Pack" />
          <p className="text-[11px] text-gray-400 mt-1">The real game in the bin is read from scans automatically; size and price also update when a new book is committed.</p>
        </div>
      </div>
      {error && <p className="text-red-600 text-xs">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary btn-sm" disabled={loading}>
          {loading ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function PackModal({ title, initial, onSave, onClose, loading, error }) {
  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="font-semibold text-gray-900">{title}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
        </div>
        <div className="p-5">
          <PackForm initial={initial} onSave={onSave} onCancel={onClose} loading={loading} error={error} />
        </div>
      </div>
    </div>
  )
}

function DeleteConfirmModal({ pack, onConfirm, onClose, isPending }) {
  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full">
        <h3 className="font-bold text-lg mb-1">Delete {pack.packId}?</h3>
        <p className="text-gray-500 text-sm mb-5">
          This will permanently remove the pack and all its scan history from every shift. This cannot be undone.
        </p>
        <div className="flex gap-3">
          <button className="btn-secondary flex-1" onClick={onClose} disabled={isPending}>Cancel</button>
          <button className="btn-danger flex-1" onClick={onConfirm} disabled={isPending}>
            {isPending ? 'Deleting…' : 'Yes, Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function PackManagement() {
  const qc = useQueryClient()
  const [modal, setModal] = useState(null)       // null | 'create' | pack object
  const [confirmDelete, setConfirmDelete] = useState(null) // null | pack object
  const [formError, setFormError] = useState('')

  const { data: packs = [], isLoading } = useQuery({ queryKey: ['packs'], queryFn: getPacks })

  const createMutation = useMutation({
    mutationFn: createPack,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['packs'] }); setModal(null) },
    onError: (e) => setFormError(e.response?.data?.error || 'Failed to create pack'),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, data }) => updatePack(id, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['packs'] }); setModal(null) },
    onError: (e) => setFormError(e.response?.data?.error || 'Failed to update pack'),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, active }) => updatePack(id, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['packs'] }),
  })

  const deleteMutation = useMutation({
    mutationFn: (id) => deletePack(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['packs'] }); setConfirmDelete(null) },
  })

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold">Pack Management</h2>
        <button className="btn-primary btn-sm" onClick={() => { setModal('create'); setFormError('') }}>
          + Add Pack
        </button>
      </div>

      {modal && (
        <PackModal
          title={modal === 'create' ? 'Add Pack' : `Edit ${modal.packId}`}
          initial={modal === 'create' ? null : modal}
          onSave={(data) =>
            modal === 'create'
              ? createMutation.mutate(data)
              : updateMutation.mutate({ id: modal.id, data })
          }
          onClose={() => setModal(null)}
          loading={createMutation.isPending || updateMutation.isPending}
          error={formError}
        />
      )}

      {confirmDelete && (
        <DeleteConfirmModal
          pack={confirmDelete}
          onConfirm={() => deleteMutation.mutate(confirmDelete.id)}
          onClose={() => setConfirmDelete(null)}
          isPending={deleteMutation.isPending}
        />
      )}

      {isLoading ? (
        <p className="text-gray-400">Loading…</p>
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-100">
              <tr>
                {['Pack ID', 'Bin label', 'Current book', 'Size', 'Value', 'Last Ticket', 'Status', ''].map((h) => (
                  <th key={h} className="text-left px-4 py-2 text-xs font-medium text-gray-500">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {packs.map((p) => (
                <tr key={p.id} className={!p.active ? 'opacity-50' : ''}>
                  <td className="px-4 py-2 font-mono font-medium">{p.packId}</td>
                  <td className="px-4 py-2 text-gray-500">{p.gameName || '—'}</td>
                  <td className="px-4 py-2"><CurrentBook book={p.currentBook} /></td>
                  <td className="px-4 py-2">{p.packSize}</td>
                  <td className="px-4 py-2">${p.ticketValue.toFixed(2)}</td>
                  <td className="px-4 py-2 font-mono">{p.scannerState?.lastCommittedTicket ?? 0}</td>
                  <td className="px-4 py-2">
                    <StatusPill status={p.active ? 'ACTIVE' : 'INACTIVE'} />
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex gap-1">
                      <button
                        className="btn-secondary btn-sm"
                        onClick={() => { setModal(p); setFormError('') }}
                      >
                        Edit
                      </button>
                      <button
                        className={`btn-sm ${p.active ? 'btn-secondary' : 'btn-secondary'}`}
                        onClick={() => toggleMutation.mutate({ id: p.id, active: !p.active })}
                        disabled={toggleMutation.isPending}
                      >
                        {p.active ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        className="btn-sm btn-danger"
                        onClick={() => setConfirmDelete(p)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
