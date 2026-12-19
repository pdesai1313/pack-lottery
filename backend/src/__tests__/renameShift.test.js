// PUT /shifts/:id/name against an in-memory fake database (no real DB).
const shifts = {
  1: { id: 1, date: '2026-12-18', shiftTag: 'MORNING sHIFT', status: 'OPEN' },
  2: { id: 2, date: '2026-12-17', shiftTag: 'Full Day Shift', status: 'CLOSED' },
}
const audits = []
jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn().mockImplementation(() => ({
    shift: {
      findUnique: async ({ where }) => (shifts[where.id] ? { ...shifts[where.id] } : null),
      update: async ({ where, data }) => Object.assign(shifts[where.id], data),
    },
    auditLog: { create: async ({ data }) => audits.push(data) },
  })),
}))
jest.mock('../middleware/auth', () => {
  const pass = (req, res, next) => { req.user = { id: 7 }; next() }
  return { verifyAccessToken: pass, requireRole: () => pass, requirePermission: () => pass }
})

const express = require('express')
let base, server
beforeAll((done) => {
  const app = express(); app.use(express.json()); app.use('/shifts', require('../routes/shifts'))
  server = app.listen(0, () => { base = `http://localhost:${server.address().port}/shifts`; done() })
})
afterAll((done) => { server.close(done) })
const put = async (id, body) => {
  const r = await fetch(`${base}/${id}/name`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() }
}

test('renames an open shift, trims, and audits old → new', async () => {
  const r = await put(1, { shiftName: '  Morning Shift  ' })
  expect(r).toEqual({ status: 200, body: { id: 1, shiftTag: 'Morning Shift' } })
  expect(shifts[1].shiftTag).toBe('Morning Shift')
  expect(audits.pop()).toMatchObject({ userId: 7, action: 'UPDATE', entityId: '1', description: 'Renamed shift 2026-12-18: MORNING sHIFT → Morning Shift' })
})

test('same name is a no-op (no audit entry)', async () => {
  const n = audits.length
  expect((await put(1, { shiftName: 'Morning Shift' })).status).toBe(200)
  expect(audits.length).toBe(n)
})

test('blank name is rejected', async () => {
  expect(await put(1, { shiftName: '   ' })).toEqual({ status: 400, body: { error: 'Name is required' } })
})

test('committed shift cannot be renamed', async () => {
  const r = await put(2, { shiftName: 'Other' })
  expect(r.status).toBe(409)
  expect(shifts[2].shiftTag).toBe('Full Day Shift')
})

test('unknown shift → 404', async () => {
  expect((await put(99, { shiftName: 'X' })).status).toBe(404)
})
