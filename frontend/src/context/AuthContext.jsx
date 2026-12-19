import { createContext, useContext, useEffect, useState } from 'react'
import { getMe, login as apiLogin, logout as apiLogout } from '../api/auth'
import { setTokens, clearTokens, getAccessToken } from '../api/axios'

const AuthContext = createContext(null)

// Access check used across the app (permission keys from lib/permissions.js).
// Admins can do everything; others need ANY of the given keys. The server
// enforces the same rules — this only decides what to show.
export function canAccess(user, keys) {
  if (!user) return false
  if (user.role === 'ADMIN') return true
  const list = keys.flat()
  return list.some((k) => (user.permissions || []).includes(k))
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined) // undefined = loading, null = unauthenticated

  useEffect(() => {
    if (!getAccessToken()) { setUser(null); return }
    getMe()
      .then(setUser)
      .catch(() => { clearTokens(); setUser(null) })
  }, [])

  // Pick up access changes an Admin made while this person is logged in.
  useEffect(() => {
    const refresh = () => { if (getAccessToken()) getMe().then(setUser).catch(() => {}) }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  async function login(email, password) {
    const data = await apiLogin(email, password)
    setTokens(data.accessToken, data.refreshToken)
    setUser(data.user)
    return data.user
  }

  async function logout() {
    await apiLogout().catch(() => {})
    clearTokens()
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, login, logout, isLoading: user === undefined, can: (...keys) => canAccess(user, keys) }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
