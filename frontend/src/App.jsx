import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import ProtectedRoute from './components/ProtectedRoute'
import Layout from './components/Layout'
import Login from './pages/Login'
import ForgotPassword from './pages/ForgotPassword'
import ResetPassword from './pages/ResetPassword'
import Shifts from './pages/Shifts'
import LiveScan from './pages/LiveScan'
import CommitShift from './pages/CommitShift'
import Exceptions from './pages/Exceptions'
import PackManagement from './pages/PackManagement'
import Settings from './pages/Settings'
import Reports from './pages/Reports'
import AuditLog from './pages/AuditLog'
import Dashboard from './pages/Dashboard'
import PosImport from './pages/PosImport'
import LotteryCommission from './pages/LotteryCommission'
import Newspapers from './pages/Newspapers'
import DummyBarcodes from './pages/DummyBarcodes'

function AuthRedirect() {
  const { user, isLoading } = useAuth()
  if (isLoading) return null
  return user ? <Navigate to="/shifts" replace /> : <Navigate to="/login" replace />
}

export default function App() {
  return (
    <Routes>
      <Route path="/login"           element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password"  element={<ResetPassword />} />
      <Route path="/" element={<AuthRedirect />} />

      <Route path="/dashboard" element={<ProtectedRoute><Layout><Dashboard /></Layout></ProtectedRoute>} />
      <Route path="/shifts" element={<ProtectedRoute><Layout><Shifts /></Layout></ProtectedRoute>} />
      <Route path="/shifts/:id/scan" element={<ProtectedRoute><Layout><LiveScan /></Layout></ProtectedRoute>} />
      <Route path="/shifts/:id/commit" element={<ProtectedRoute roles={['ADMIN','REVIEWER']}><Layout><CommitShift /></Layout></ProtectedRoute>} />
      <Route path="/shifts/:id/exceptions" element={<ProtectedRoute roles={['ADMIN','REVIEWER']}><Layout><Exceptions /></Layout></ProtectedRoute>} />
      <Route path="/packs" element={<ProtectedRoute roles={['ADMIN']}><Layout><PackManagement /></Layout></ProtectedRoute>} />
      <Route path="/dummy-barcodes" element={<ProtectedRoute roles={['ADMIN','REVIEWER']}><Layout><DummyBarcodes /></Layout></ProtectedRoute>} />
      <Route path="/settings" element={<ProtectedRoute roles={['ADMIN']}><Layout><Settings /></Layout></ProtectedRoute>} />
      <Route path="/reports" element={<ProtectedRoute roles={['ADMIN','REVIEWER']}><Layout><Reports /></Layout></ProtectedRoute>} />
      <Route path="/audit" element={<ProtectedRoute roles={['ADMIN']}><Layout><AuditLog /></Layout></ProtectedRoute>} />
      <Route path="/pos" element={<ProtectedRoute roles={['ADMIN']}><Layout><PosImport /></Layout></ProtectedRoute>} />
      <Route path="/newspapers" element={<ProtectedRoute><Layout><Newspapers /></Layout></ProtectedRoute>} />
      <Route path="/lottery" element={<ProtectedRoute roles={['ADMIN','REVIEWER']}><Layout><LotteryCommission /></Layout></ProtectedRoute>} />

      {/* User management moved into Settings; keep old links working. */}
      <Route path="/users" element={<Navigate to="/settings" replace />} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
