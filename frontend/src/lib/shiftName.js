// Shift names are typed freely ("MORNING sHIFT", "morning", "fullday", "Full
// Day report"). This gives the clean display name and colour group; the stored
// name is never changed.

export const SHIFT_KIND_STYLES = {
  morning: 'bg-amber-50 text-amber-800 border-amber-200',
  mid:     'bg-sky-50 text-sky-800 border-sky-200',
  fullday: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  other:   'bg-slate-50 text-slate-700 border-slate-200',
}

export function shiftName(tag = '') {
  const t = tag.toLowerCase().replace(/\s+/g, ' ').trim()
  if (/full ?day/.test(t)) return { kind: 'fullday', label: 'Full Day Shift' }
  if (/\bmid\b|midday/.test(t)) return { kind: 'mid', label: 'Mid Shift' }
  if (/morning/.test(t)) return { kind: 'morning', label: 'Morning Shift' }
  const label = t.replace(/\b\w/g, (c) => c.toUpperCase()) || 'Shift'
  return { kind: 'other', label }
}
