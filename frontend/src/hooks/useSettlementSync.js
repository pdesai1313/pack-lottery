import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { syncSettlements } from '../api/settlements'

// Settlements are published weekly (Sunday). Pages that show them ask the
// server to pick up anything new — throttled server-side, so this is cheap —
// and refresh their data only if something actually arrived.
export default function useSettlementSync(queryKeys) {
  const qc = useQueryClient()
  useEffect(() => {
    let cancelled = false
    syncSettlements(false)
      .then((r) => {
        if (!cancelled && r && (r.books > 0 || r.weeks > 0)) queryKeys.forEach((k) => qc.invalidateQueries({ queryKey: k }))
      })
      .catch(() => {}) // portal unavailable — settlement info just stays as stored
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}
