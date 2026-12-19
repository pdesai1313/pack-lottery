// Role-based access (agreed 2026-12-18).
//
// • Always on for every user: Dashboard, Newspapers (view + edit).
// • Admin only, never grantable: Settings (users & access), POS, editing
//   start tickets, reopening and deleting shifts.
// • Everything below is ticked per user by an Admin. A user with no saved
//   choice gets their role's defaults — which reproduce the access each role
//   had before this existed, so nothing changed on release.

const GRANTABLE = [
  { key: 'shifts',             group: 'Modules', label: 'Shifts',                          hint: 'See shifts and scan tickets' },
  { key: 'reports.sales',      group: 'Modules', label: 'Reports · Sales & Reconciliation', hint: 'Includes the Dashboard sales tiles' },
  { key: 'reports.activated',  group: 'Modules', label: 'Reports · Activated Books' },
  { key: 'reports.settlement', group: 'Modules', label: 'Reports · Instant Settlement',     hint: 'Includes fetching the latest settlements' },
  { key: 'reports.deposits',   group: 'Modules', label: 'Reports · Bank Deposits',          hint: 'Mark deposits and enter ATM money' },
  { key: 'commission',         group: 'Modules', label: 'Commission' },
  { key: 'packs',              group: 'Modules', label: 'Packs',                            hint: 'Add, edit and remove bins' },
  { key: 'audit',              group: 'Modules', label: 'Audit log' },
  { key: 'shift.create',       group: 'Shift actions', label: 'Create shifts' },
  { key: 'shift.commit',       group: 'Shift actions', label: 'Commit shifts',              hint: 'Review & Commit, and the exceptions page' },
]
const GRANTABLE_KEYS = GRANTABLE.map((p) => p.key)

const ADMIN_ONLY = [
  { key: 'settings',        label: 'Settings — users & access' },
  { key: 'pos',             label: 'POS' },
  { key: 'shift.editStart', label: 'Edit start tickets (open shifts only)' },
  { key: 'shift.reopen',    label: 'Reopen committed shifts' },
  { key: 'shift.delete',    label: 'Delete shifts' },
]

const ROLE_DEFAULTS = {
  REVIEWER: ['shifts', 'shift.create', 'shift.commit', 'reports.sales', 'reports.activated', 'reports.settlement', 'commission'],
  OPERATOR: ['shifts', 'shift.create'], // create added 2026-12-18 at the user's request
}

function parseStored(raw) {
  if (raw == null) return null
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list.filter((k) => GRANTABLE_KEYS.includes(k)) : null
  } catch { return null }
}

// The permission keys a user actually has.
function effectivePermissions(user) {
  if (!user) return []
  if (user.role === 'ADMIN') return [...GRANTABLE_KEYS, ...ADMIN_ONLY.map((p) => p.key)]
  return parseStored(user.permissions) ?? ROLE_DEFAULTS[user.role] ?? []
}

module.exports = { GRANTABLE, GRANTABLE_KEYS, ADMIN_ONLY, ROLE_DEFAULTS, effectivePermissions, parseStored }
