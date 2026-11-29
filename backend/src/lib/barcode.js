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

// ── Empty-bin dummy barcodes ─────────────────────────────────────────────────
// An empty bin is scanned with a dummy so the shift still records an end
// ticket. Dummies never count as activated books. Two kinds are recognised:
//   • game 000 — the four printable dummies below (one per book size), whose
//     ticket number is the top ticket of that size, same as the store's
//     existing dummies, so shift math is unchanged;
//   • barcodes registered in Settings (game + book), for dummies cut from
//     real tickets.
const DUMMY_GAME = '000'

function dummyCode(n, top, size) {
  return `${DUMMY_GAME}${String(n).padStart(7, '0')}${String(top).padStart(3, '0')}00${String(size).padStart(3, '0')}00000000000`
}

const DUMMY_BARCODES = [
  { code: dummyCode(1, 49, 50),   endNumber: 49,  bookSize: 50,  bins: '$50 and $30' },
  { code: dummyCode(2, 99, 100),  endNumber: 99,  bookSize: 100, bins: '$10 and $20' },
  { code: dummyCode(3, 149, 150), endNumber: 149, bookSize: 150, bins: '$1, $5 and $2 Cashword' },
  { code: dummyCode(4, 199, 200), endNumber: 199, bookSize: 200, bins: '$2 non-Cashword' },
]

// Game + book identifies a physical book (or dummy card).
const bookKey = (bc) => (bc ? `${bc.gameNumber}${bc.bookNumber}` : null)

function isDummy(bc, registeredKeys = []) {
  if (!bc) return false
  return bc.gameNumber === DUMMY_GAME || registeredKeys.includes(bookKey(bc))
}

module.exports.DUMMY_BARCODES = DUMMY_BARCODES
module.exports.isDummy = isDummy
module.exports.bookKey = bookKey
