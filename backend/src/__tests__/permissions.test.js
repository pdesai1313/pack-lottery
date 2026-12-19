const { effectivePermissions, ADMIN_ONLY, GRANTABLE_KEYS } = require('../lib/permissions')

const adminOnly = ADMIN_ONLY.map((p) => p.key)

describe('effectivePermissions', () => {
  test('admins have everything, including admin-only items', () => {
    const p = effectivePermissions({ role: 'ADMIN', permissions: '[]' })
    for (const k of [...GRANTABLE_KEYS, ...adminOnly]) expect(p).toContain(k)
  })

  test('role defaults: reviewers as before; operators can scan and create shifts', () => {
    expect(effectivePermissions({ role: 'REVIEWER', permissions: null }).sort()).toEqual(
      ['commission', 'reports.activated', 'reports.sales', 'reports.settlement', 'shift.commit', 'shift.create', 'shifts'])
    expect(effectivePermissions({ role: 'OPERATOR', permissions: null })).toEqual(['shifts', 'shift.create'])
  })

  test('a per-user selection replaces the role defaults', () => {
    expect(effectivePermissions({ role: 'OPERATOR', permissions: JSON.stringify(['shifts', 'shift.create', 'shift.commit']) }))
      .toEqual(['shifts', 'shift.create', 'shift.commit'])
    expect(effectivePermissions({ role: 'REVIEWER', permissions: '[]' })).toEqual([])
  })

  test('admin-only items and unknown keys can never be granted', () => {
    const p = effectivePermissions({ role: 'REVIEWER', permissions: JSON.stringify(['shifts', 'shift.editStart', 'shift.reopen', 'pos', 'settings', 'bogus']) })
    expect(p).toEqual(['shifts'])
  })

  test('corrupt stored value falls back to role defaults', () => {
    expect(effectivePermissions({ role: 'OPERATOR', permissions: 'not json' })).toEqual(['shifts', 'shift.create'])
  })
})
