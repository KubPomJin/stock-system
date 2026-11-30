// ลูกค้าในบิล (v1.6.17) — phone box, remembered customers, and the one-time
// tidy-up of phone numbers that were typed into the name / address boxes.
//
// There is NO customers table. A "customer" is simply what was typed on past
// bills (order_docs.customer_name / customer_phone / customer_contact); the
// list offered while typing is built from those rows every time. That keeps
// one source of truth and means nothing has to be kept in sync.
//
//  * customer_phone is digits only ("/"-joined when there are two numbers) —
//    see src/shared/phone.ts. Shown as 0XX-XXX-XXXX everywhere.
//  * The tidy-up only PROPOSES; a person ticks and may edit each row first.
//    It changes the three customer boxes of a bill and nothing else — no
//    amount, date, number or line — so it is allowed on owner-checked days,
//    exactly like the item-name tidy-up.
//  * Nothing here touches stock.

import { getDb } from '../database'
import { getSession } from '../session'
import { handle } from './helpers'
import { phoneDigits, splitPhone } from '../../shared/phone'
import type { CustomerEntry, PhoneFix, PhoneFixPayload } from '../../shared/types'

const DAY = `COALESCE(o.doc_date, date(o.created_at, 'localtime'))`

/** Customers typed on past bills, most used first. */
function listCustomers(): CustomerEntry[] {
  const rows = getDb()
    .prepare(
      `SELECT TRIM(o.customer_name)              AS name,
              COALESCE(o.customer_phone, '')     AS phone,
              COALESCE(TRIM(o.customer_contact), '') AS contact,
              COUNT(*)                           AS uses,
              MAX(${DAY})                        AS lastDate
         FROM order_docs o
        WHERE o.voided = 0 AND TRIM(COALESCE(o.customer_name, '')) <> ''
        GROUP BY 1, 2, 3
        ORDER BY lastDate DESC`
    )
    .all() as { name: string; phone: string; contact: string; uses: number; lastDate: string }[]

  // One entry per name + phone. The same person is often typed once with the
  // phone and later without it, so a row with no phone joins the entry of the
  // same name when there is exactly one — otherwise it stays on its own.
  const byName = new Map<string, CustomerEntry[]>()
  const out: CustomerEntry[] = []
  const withPhone = rows.filter((r) => r.phone)
  const noPhone = rows.filter((r) => !r.phone)
  for (const r of [...withPhone, ...noPhone]) {
    const list = byName.get(r.name) ?? []
    let e = list.find((x) => x.phone === r.phone)
    if (!e && !r.phone && list.length === 1) e = list[0]
    if (!e) {
      e = { name: r.name, phone: r.phone, contact: '', uses: 0, lastDate: r.lastDate }
      list.push(e)
      byName.set(r.name, list)
      out.push(e)
    }
    e.uses += r.uses
    // Rows arrive newest first, so the first address seen is the latest one.
    if (!e.contact && r.contact) e.contact = r.contact
    if (r.lastDate > e.lastDate) e.lastDate = r.lastDate
  }
  return out.sort((a, b) => b.uses - a.uses || (a.lastDate < b.lastDate ? 1 : -1))
}

/** Bills whose name / address box holds a phone number, with the proposed split. */
function phoneFixes(): PhoneFix[] {
  const rows = getDb()
    .prepare(
      `SELECT o.id, o.doc_number AS docNumber, ${DAY} AS docDate,
              o.customer_name AS name, o.customer_contact AS contact, o.customer_phone AS phone
         FROM order_docs o
        WHERE (o.customer_name GLOB '*[0-9][0-9][0-9]*' OR o.customer_contact GLOB '*[0-9][0-9][0-9]*')
        ORDER BY ${DAY}, o.id`
    )
    .all() as { id: number; docNumber: string; docDate: string; name: string | null; contact: string | null; phone: string | null }[]

  const out: PhoneFix[] = []
  for (const r of rows) {
    const n = splitPhone(r.name)
    const c = splitPhone(r.contact)
    if (!n.phone && !c.phone) continue
    const all = [r.phone ?? '', n.phone, c.phone].join('/').split('/').filter(Boolean)
    out.push({
      id: r.id,
      docNumber: r.docNumber,
      docDate: r.docDate,
      oldName: r.name ?? '',
      oldContact: r.contact ?? '',
      name: n.text,
      phone: [...new Set(all)].join('/'),
      contact: c.text
    })
  }
  return out
}

function applyPhoneFixes(p: PhoneFixPayload): { bills: number } {
  const user = getSession()!
  const fixes = Array.isArray(p?.fixes) ? p.fixes : []
  if (!fixes.length) throw new Error('ยังไม่ได้เลือกบิล')
  const db = getDb()
  const upd = db.prepare(
    `UPDATE order_docs
        SET customer_name = ?, customer_phone = ?, customer_contact = ?,
            updated_at = CURRENT_TIMESTAMP, updated_by = ?
      WHERE id = ?`
  )
  const run = db.transaction(() => {
    let bills = 0
    for (const f of fixes) {
      const phone = phoneDigits(f.phone)
      if (!phone) throw new Error('มีบิลที่ช่องเบอร์โทรว่าง — ใส่เบอร์ หรือเอาเครื่องหมายถูกออก')
      bills += upd.run(String(f.name ?? '').trim() || null, phone, String(f.contact ?? '').trim() || null, user.id, Number(f.id)).changes
    }
    return { bills }
  })
  return run()
}

export function registerCustomerHandlers(): void {
  // Staff type these on bills anyway, so the remembered list is level 1.
  handle('customers:list', 1, () => listCustomers())
  handle('customers:phoneFixes', 2, () => phoneFixes())
  handle('customers:applyPhoneFixes', 2, (p: PhoneFixPayload) => applyPhoneFixes(p))
}
