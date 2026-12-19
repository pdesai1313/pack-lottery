import { shiftName, SHIFT_KIND_STYLES } from '../lib/shiftName'

// Clean, colour-coded shift name. The saved name is shown on hover when it differs.
export default function ShiftNameBadge({ tag, className = 'px-2 py-0.5 text-xs' }) {
  const { kind, label } = shiftName(tag)
  return (
    <span title={label !== tag ? `Saved as “${tag}”` : undefined}
      className={`inline-flex items-center rounded-md border font-bold whitespace-nowrap ${className} ${SHIFT_KIND_STYLES[kind]}`}>
      {label}
    </span>
  )
}
