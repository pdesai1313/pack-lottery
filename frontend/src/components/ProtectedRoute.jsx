import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

// perm: a permission key or list (any of them grants access); admin: Admin only.
export default function ProtectedRoute({ children, perm, admin = false }) {
  const { user, isLoading, can } = useAuth()

  if (isLoading) {
    return <div className="flex h-screen items-center justify-center text-gray-400">Loading…</div>
  }

  if (!user) return <Navigate to="/login" replace />

  const allowed = admin ? user.role === 'ADMIN' : perm ? can(perm) : true
  if (!allowed) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <div className="text-center">
          <p className="text-slate-900 font-extrabold">You don’t have access to this page</p>
          <p className="text-slate-500 text-xs font-semibold mt-1">Ask an admin to turn it on for you in Settings → Users & Access.</p>
        </div>
      </div>
    )
  }

  return children
}
