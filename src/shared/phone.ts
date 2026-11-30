// Phone numbers (v1.6.17) — one place for how they are stored, shown and found.
// Used by both the main process and the renderer, like textMatch.ts.
//
//  * STORED as digits only ("0812345678"). Two numbers for one customer are
//    joined with "/" ("0943876544/0626486277").
//  * SHOWN the way the shop writes them on paper: 0XX-XXX-XXXX.
//  * Nothing here rejects a number — an odd length is kept as typed (digits
//    only) so a bill can never fail to save because of the phone box.

// A Thai number as people type it: 0 + 8 or 9 more digits, with optional
// dashes / spaces / dots between the groups. Not preceded or followed by
// another digit, so it never bites a piece out of a longer number.
const PHONE_RE = /(?<!\d)0\d{1,2}[-. ]?\d{3}[-. ]?\d{3,4}(?!\d)/g

/** One number -> digits only. */
function digits(s: string): string {
  return s.replace(/\D/g, '')
}

/** What goes in the database: digits only, several numbers joined by "/". */
export function phoneDigits(raw: string | null | undefined): string {
  const src = String(raw ?? '')
  // Two complete numbers with only a space between them ("081-234-5678 089-111-2222").
  const whole = src.match(PHONE_RE)
  if (whole && whole.length > 1 && digits(src).length === whole.map(digits).join('').length) {
    return whole.map(digits).join('/')
  }
  return src
    .split(/[/,;]|\s{2,}/)
    .map(digits)
    .filter(Boolean)
    .join('/')
}

function formatOne(d: string): string {
  if (d.length === 10 && d[0] === '0') return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`
  // Bangkok landline 02-XXX-XXXX; other provinces 0XX-XXX-XXX.
  if (d.length === 9 && d.startsWith('02')) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`
  if (d.length === 9 && d[0] === '0') return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`
  return d
}

/** What people see: 0XX-XXX-XXXX (several numbers joined by " / "). */
export function formatPhone(raw: string | null | undefined): string {
  return phoneDigits(raw)
    .split('/')
    .filter(Boolean)
    .map(formatOne)
    .join(' / ')
}

/**
 * Formatting while the number is still being typed: dashes appear as soon as
 * a group is complete ("081" -> "081", "0812" -> "081-2", ...). A second
 * number after "/" is handled the same way.
 */
export function formatPhoneTyping(raw: string): string {
  const parts = raw.split('/')
  return parts
    .map((part) => {
      const d = digits(part)
      if (!d) return ''
      if (d[0] !== '0' || d.length > 10) return d
      if (d.length <= 3) return d
      if (d.length <= 6) return `${d.slice(0, 3)}-${d.slice(3)}`
      return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`
    })
    .join(parts.length > 1 ? ' / ' : '')
}

export interface PhoneSplit {
  text: string // what is left of the text once the numbers are taken out
  phone: string // digits, "/"-joined; '' when the text held no number
}

/**
 * Take phone numbers out of a free-text box ("ช่างมงคล 099-052-4775").
 * Separators left dangling at either end ("คุณมนตรี-") are trimmed.
 */
export function splitPhone(raw: string | null | undefined): PhoneSplit {
  const src = String(raw ?? '')
  const found = src.match(PHONE_RE)
  if (!found) return { text: src.trim(), phone: '' }
  const text = src
    .replace(PHONE_RE, ' ')
    .replace(/\s*\/\s*(?=\s|$)/g, ' ') // the "/" that sat between two numbers
    .replace(/(โทร|tel)\.?\s*:?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-/,.:]+|[\s\-/,.:]+$/g, '')
  return { text, phone: [...new Set(found.map(digits))].join('/') }
}
