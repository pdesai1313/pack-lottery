import api from './axios'

// The store's local calendar date — schedule price changes apply from here on.
function localDate() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const getPublications   = () => api.get('/news/publications').then((r) => r.data)
export const createPublication = (data) => api.post('/news/publications', data).then((r) => r.data)
export const updatePublication = (id, data) => api.put(`/news/publications/${id}`, { ...data, fromDate: localDate() }).then((r) => r.data)
export const addStarterPublications = () => api.post('/news/publications/starter').then((r) => r.data)
export const getNewsDay  = (date) => api.get(`/news/days/${date}`).then((r) => r.data)
export const saveNewsDay = (date, data) => api.put(`/news/days/${date}`, data).then((r) => r.data)
export const getNewsRange = (from, to) => api.get(`/news/range?from=${from}&to=${to}`).then((r) => r.data)
