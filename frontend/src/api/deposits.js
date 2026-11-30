import api from './axios'

const localToday = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export { localToday }
export const getDeposits = () => api.get(`/deposits?today=${localToday()}`).then((r) => r.data)
export const addAtm = (data) => api.post('/deposits/atm', data).then((r) => r.data)
export const updateAtm = (id, data) => api.put(`/deposits/atm/${id}`, data).then((r) => r.data)
export const deleteAtm = (id) => api.delete(`/deposits/atm/${id}`).then((r) => r.data)
export const markDeposited = (data) => api.post('/deposits/mark', data).then((r) => r.data)
export const unmarkDeposited = (id) => api.delete(`/deposits/mark/${id}`).then((r) => r.data)
