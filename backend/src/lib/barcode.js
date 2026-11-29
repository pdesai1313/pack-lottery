// Mass Lottery instant-ticket barcode, as read by the store's scanner:
//
//   521 0077351 099 10 100 80000000078
//   │   │       │   │  └── book size (tickets)
//   │   │       │   └───── ticket price ($)
//   │   │       └───────── ticket number (what the shift math uses)
//   │   └───────────────── book number
//   └───────────────────── game number
//
// Verified against the 84 bins' setup barcodes on 2026-11-28. Only the ticket
// number feeds shift calculations (via extractTicketNumber in delta.js); the
// rest is informational, used to record activated books.

function parseTicketBarcode(raw) {
  const b = String(raw || '').trim()
  if (!/^\d{13,}$/.test(b)) return null
  const num = (s) => (s.length && /^\d+$/.test(s) ? parseInt(s, 10) : null)
  return {
    gameNumber: b.slice(0, 3),
    bookNumber: b.slice(3, 10),
    ticketNumber: num(b.slice(10, 13)),
    ticketPrice: b.length >= 15 ? num(b.slice(13, 15)) : null,
    bookSize: b.length >= 18 ? num(b.slice(15, 18)) : null,
  }
}

module.exports = { parseTicketBarcode }
