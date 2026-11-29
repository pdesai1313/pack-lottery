const { publicSettings } = require('../routes/settings')

const row = {
  id: 1, toleranceTickets: 2, posApiToken: 'pos-secret', posStoreId: '123', dummyBooks: '[]',
  lotteryUsername: 'store', lotteryPasswordEnc: 'enc', lotteryToken: 'tok', lotteryTokenExpiresAt: new Date(), updatedAt: new Date(),
}

describe('publicSettings', () => {
  test('lottery password and session token never leave the server', () => {
    for (const role of ['ADMIN', 'REVIEWER', 'OPERATOR']) {
      const out = publicSettings(row, role)
      expect(out).not.toHaveProperty('lotteryPasswordEnc')
      expect(out).not.toHaveProperty('lotteryToken')
      expect(out).not.toHaveProperty('lotteryTokenExpiresAt')
    }
  })
  test('POS credentials only for admins', () => {
    expect(publicSettings(row, 'ADMIN')).toMatchObject({ posApiToken: 'pos-secret', posStoreId: '123' })
    expect(publicSettings(row, 'OPERATOR')).not.toHaveProperty('posApiToken')
    expect(publicSettings(row, 'REVIEWER')).not.toHaveProperty('posApiToken')
  })
  test('everyone still gets the non-secret settings', () => {
    expect(publicSettings(row, 'OPERATOR')).toMatchObject({ toleranceTickets: 2, dummyBooks: '[]' })
  })
})
