// A calendar date (YYYY-MM-DD) followed by its short weekday, as the POS
// page shows it: "2026-12-19 Sat". Dates are store-local calendar days, so
// the weekday is computed at noon local to avoid any timezone roll-over.
const weekdayOf = (date) =>
  date ? new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' }) : ''

export default function DayDate({ date, className = '' }) {
  if (!date) return null
  return (
    <span className={`tabular-nums whitespace-nowrap ${className}`}>
      {date} <span className="font-semibold text-slate-400">{weekdayOf(date)}</span>
    </span>
  )
}
