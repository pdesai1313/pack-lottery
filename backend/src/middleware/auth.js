const jwt = require('jsonwebtoken')

function verifyAccessToken(req, res, next) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Not authenticated' })
  const token = header.slice(7)
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET)
    next()
  } catch {
    return res.status(401).json({ error: 'Token expired or invalid' })
  }
}

function requireRole(...roles) {
  const allowed = roles.flat()
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({ error: `Requires role: ${allowed.join(' or ')}` })
    }
    next()
  }
}

// Permission checks read the user's current access from the database (cached
// briefly), so changes an Admin makes apply on the next request — no re-login.
const { PrismaClient } = require('@prisma/client')
const { effectivePermissions } = require('../lib/permissions')
const prisma = new PrismaClient()
const CACHE_MS = 15000
const cache = new Map() // userId → { at, user }

async function currentUser(id) {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, active: true, permissions: true } })
  cache.set(id, { at: Date.now(), user })
  return user
}
function forgetUser(id) { cache.delete(id) }

// requirePermission('a', 'b') — allowed if the user has ANY of the keys.
function requirePermission(...keys) {
  const wanted = keys.flat()
  return async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
    try {
      const user = await currentUser(req.user.id)
      if (!user || !user.active) return res.status(401).json({ error: 'User not found' })
      const perms = effectivePermissions(user)
      if (!wanted.some((k) => perms.includes(k))) return res.status(403).json({ error: 'You don’t have access to this. Ask an admin.' })
      req.perms = perms
      next()
    } catch (e) { next(e) }
  }
}

module.exports = { verifyAccessToken, requireRole, requirePermission, forgetUser }
