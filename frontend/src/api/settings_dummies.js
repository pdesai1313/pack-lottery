import api from './axios'

export const getDummies = () => api.get('/settings/dummies').then((r) => r.data)
export const saveDummyBooks = (dummyBooks) => api.put('/settings', { dummyBooks }).then((r) => r.data)
