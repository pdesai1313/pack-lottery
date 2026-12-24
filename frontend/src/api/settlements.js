import api from './axios'

export const syncSettlements = (force = false) => api.post('/settlements/sync', { force }).then((r) => r.data)
export const getSettlements = (weekEnd) => api.get(`/settlements${weekEnd ? `?weekEnd=${weekEnd}` : ''}`).then((r) => r.data)
export const syncPortalInventory = (force = false) => api.post('/settlements/inventory-sync', { force }).then((r) => r.data)
