// ลูกค้าในบิล (v1.6.17) — the customer boxes on the คีย์บิลขาย page:
//
//  * phone boxes that put the dashes in while typing (0XX-XXX-XXXX)
//  * a dropdown of customers from past bills under the name / phone box —
//    picking one fills name, phone and address together
//  * a phone typed into the name / address box is moved to the phone box
//  * the one-time review screen that moves the phones typed into the name /
//    address boxes of OLD bills (level 2+; a person ticks and may edit first)
//
// The dropdown never picks for you: Enter on a freshly typed name just moves
// on. A row is only taken after the arrow keys or a click chose it.

import { $, esc, input } from '../format'
import { level } from '../state'
import { showToast, toastError } from '../ui'
import { formatPhone, formatPhoneTyping, phoneDigits, splitPhone } from '../../../shared/phone'
import { normText } from '../../../shared/textMatch'
import type { CustomerEntry, PhoneFix } from '../../../shared/types'
import { thaiDate } from './salesCommon'

let customers: (CustomerEntry & { key: string })[] = []
let shown: CustomerEntry[] = []
let active = -1
let anchor: HTMLInputElement | null = null
let afterBoxes: () => void = () => {}
let afterFix: () => void = () => {}

export async function refreshCustomers(): Promise<void> {
  try {
    customers = (await window.api.customers.list()).map((c) => ({ ...c, key: normText(c.name) }))
  } catch {
    customers = [] // the bill page still works without the remembered list
  }
}

/* ---------------------------------------------------------------- dropdown */

function box(): HTMLElement {
  return $('cust-suggest')
}

function closeBox(): void {
  box().classList.remove('open')
  anchor = null
  active = -1
}

function find(el: HTMLInputElement): CustomerEntry[] {
  const byPhone = el.id === 'pos-phone'
  if (byPhone) {
    const d = phoneDigits(el.value).replace(/\//g, '')
    if (d.length < 3) return []
    return customers.filter((c) => c.phone.includes(d)).slice(0, 8)
  }
  const q = normText(el.value)
  if (!q) return []
  const starts: CustomerEntry[] = []
  const rest: CustomerEntry[] = []
  for (const c of customers) {
    const at = c.key.indexOf(q)
    if (at === 0) starts.push(c)
    else if (at > 0) rest.push(c)
  }
  return [...starts, ...rest].slice(0, 8)
}

function place(): void {
  if (!anchor) return
  const r = anchor.getBoundingClientRect()
  if (r.bottom < 0 || r.top > window.innerHeight) return closeBox()
  const b = box()
  const width = Math.min(Math.max(Math.round(r.width), 420), window.innerWidth - 16)
  b.style.left = `${Math.max(8, Math.min(Math.round(r.left), window.innerWidth - width - 8))}px`
  b.style.width = `${width}px`
  b.style.top = `${Math.round(r.bottom + 3)}px`
  b.style.maxHeight = `${Math.max(140, Math.min(380, window.innerHeight - r.bottom - 12))}px`
}

function render(): void {
  const b = box()
  if (!anchor || !shown.length) return closeBox()
  b.innerHTML =
    shown
      .map(
        (c, i) => `<div class="ps-opt${i === active ? ' active' : ''}" data-k="${i}">
          <span class="ps-desc">${esc(c.name)}${c.contact ? `<span class="cs-addr"> · ${esc(c.contact)}</span>` : ''}</span>
          <span class="ps-price">${esc(formatPhone(c.phone))}</span>
          <span class="cs-uses">${c.uses} บิล</span>
        </div>`
      )
      .join('') + `<div class="cs-hint">กด ↓ แล้ว Enter หรือคลิก เพื่อใช้ลูกค้าเดิม · Enter เฉยๆ = ใช้ที่พิมพ์</div>`
  b.classList.add('open')
  place()
  b.querySelectorAll<HTMLElement>('.ps-opt').forEach((el) =>
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      pick(Number(el.dataset.k))
    })
  )
  b.querySelector('.ps-opt.active')?.scrollIntoView({ block: 'nearest' })
}

function open(el: HTMLInputElement): void {
  anchor = el
  shown = find(el)
  active = -1
  render()
}

function pick(k: number): void {
  const c = shown[k]
  if (!c) return
  input('pos-customer').value = c.name
  input('pos-phone').value = formatPhone(c.phone)
  input('pos-contact').value = c.contact
  closeBox()
  syncTransferFromCustomer()
  afterBoxes()
}

/* ------------------------------------- transfer boxes follow the customer */

// The person who transfers is nearly always the customer on the bill, so the
// "who transferred" boxes copy the customer's name and phone. A box keeps
// following only while it still holds what was copied into it (or is empty):
// once someone types a different payer there, it is left alone.
const TRANSFER_LINK: [from: string, to: string][] = [
  ['pos-customer', 'pos-transfer-name'],
  ['pos-phone', 'pos-transfer-phone']
]
const copied: Record<string, string> = {}

function customerValue(from: string): string {
  const v = input(from).value
  return from === 'pos-phone' ? formatPhone(v) || v.trim() : splitPhone(v).text
}

export function syncTransferFromCustomer(): void {
  for (const [from, to] of TRANSFER_LINK) {
    const box = input(to)
    if (box.value.trim() && box.value !== (copied[to] ?? '')) continue
    box.value = copied[to] = customerValue(from)
  }
}

/** New bill / bill opened for editing: follow only the boxes that match the customer now. */
export function resetTransferLink(): void {
  for (const [from, to] of TRANSFER_LINK) copied[to] = customerValue(from)
}

/* ------------------------------------------------------------- phone boxes */

function bindPhoneBox(id: string): void {
  const el = input(id)
  el.addEventListener('input', () => {
    // Only tidy while typing at the end — rewriting the text with the caret in
    // the middle would throw the caret to the end.
    if (el.selectionStart === el.value.length) el.value = formatPhoneTyping(el.value)
  })
  el.addEventListener('blur', () => {
    if (el.value.trim()) el.value = formatPhone(el.value) || el.value.trim()
  })
}

// A phone typed where the name or the address goes is moved to its own box.
function movePhoneOut(id: string): void {
  const el = input(id)
  const s = splitPhone(el.value)
  if (!s.phone) return
  const phoneBox = input('pos-phone')
  const have = phoneDigits(phoneBox.value)
  const all = [...new Set([...have.split('/'), ...s.phone.split('/')].filter(Boolean))]
  phoneBox.value = formatPhone(all.join('/'))
  el.value = s.text
  showToast('ย้ายเบอร์โทรไปไว้ในช่อง "เบอร์โทร" ให้แล้ว')
}

export function initCustomerBoxes(onDone: () => void): void {
  afterBoxes = onDone
  bindPhoneBox('pos-phone')
  bindPhoneBox('pos-transfer-phone')

  const order = ['pos-customer', 'pos-phone', 'pos-contact']
  for (const id of order) {
    const el = input(id)
    if (id !== 'pos-contact') {
      el.addEventListener('input', () => {
        open(el)
        syncTransferFromCustomer()
      })
      el.addEventListener('focus', () => el.value.trim() && open(el))
    }
    el.addEventListener('blur', () => {
      setTimeout(() => anchor === el && closeBox(), 120)
      if (id !== 'pos-phone') movePhoneOut(id)
      syncTransferFromCustomer()
    })
    el.addEventListener('keydown', (e) => {
      const isOpen = anchor === el && box().classList.contains('open')
      if (isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault()
        const n = shown.length
        active = e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n
        return render()
      }
      if (isOpen && e.key === 'Escape') {
        e.preventDefault()
        return closeBox()
      }
      if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      if (isOpen && active >= 0) return pick(active)
      closeBox()
      const next = order[order.indexOf(id) + 1]
      if (next) input(next).focus()
      else onDone()
    })
  }
  // A copied value is selected on focus, so typing a different payer replaces it.
  for (const [, to] of TRANSFER_LINK) {
    const el = input(to)
    el.addEventListener('focus', () => {
      if (el.value && el.value === copied[to]) el.select()
    })
  }
  window.addEventListener('scroll', place, { capture: true, passive: true })
  window.addEventListener('resize', place)

  $('phonefix-close').addEventListener('click', closeFix)
  $('phonefix-cancel').addEventListener('click', closeFix)
  $('phonefix-apply').addEventListener('click', () => void applyFix())
  input('phonefix-all').addEventListener('change', () => {
    const on = input('phonefix-all').checked
    document.querySelectorAll<HTMLInputElement>('#phonefix-body .pf-tick').forEach((t) => (t.checked = on))
    countFix()
  })
}

/* --------------------------------------------- old bills: review and move */

let fixes: PhoneFix[] = []

/** Banner on the bill page (level 2+) while old bills still hold phones in the wrong box. */
export async function refreshPhoneFixBanner(onFixed: () => void): Promise<void> {
  afterFix = onFixed
  const slot = $('pos-phonefix-banner')
  if (level() < 2) {
    slot.innerHTML = ''
    return
  }
  try {
    fixes = await window.api.customers.phoneFixes()
  } catch {
    fixes = []
  }
  slot.innerHTML = fixes.length
    ? `<div class="alert-banner warn"><i class="ti ti-phone alert-icon"></i>
         <div class="alert-text"><b>มีเบอร์โทรอยู่ในช่องชื่อ / ที่อยู่ของบิลเก่า ${fixes.length} บิล</b> —
         ย้ายไปไว้ในช่องเบอร์โทรได้ (ดูรายการและแก้ก่อนยืนยัน · ยอดเงินของบิลไม่เปลี่ยน)</div>
         <button class="btn small" id="pos-btn-phonefix"><i class="ti ti-arrows-exchange"></i>ตรวจและย้าย</button></div>`
    : ''
  document.getElementById('pos-btn-phonefix')?.addEventListener('click', openFix)
}

function countFix(): void {
  const n = document.querySelectorAll('#phonefix-body .pf-tick:checked').length
  $('phonefix-count').textContent = `เลือกไว้ ${n} จาก ${fixes.length} บิล`
  ;($('phonefix-apply') as HTMLButtonElement).disabled = n === 0
}

function openFix(): void {
  $('phonefix-body').innerHTML = fixes
    .map(
      (f) => `<tr data-id="${f.id}">
        <td><input type="checkbox" class="pf-tick" checked aria-label="เลือกบิล ${esc(f.docNumber)}"></td>
        <td class="mono"><b>${esc(f.docNumber)}</b><div class="pl-tag">${thaiDate(f.docDate)}</div></td>
        <td class="pf-old">${esc(f.oldName) || '—'}${f.oldContact ? `<div class="pl-tag">${esc(f.oldContact)}</div>` : ''}</td>
        <td><input type="text" class="pf-name" value="${esc(f.name)}" aria-label="ชื่อลูกค้า"></td>
        <td><input type="text" class="pf-phone mono" value="${esc(formatPhone(f.phone))}" aria-label="เบอร์โทร"></td>
        <td><input type="text" class="pf-contact" value="${esc(f.contact)}" aria-label="ที่อยู่"></td>
      </tr>`
    )
    .join('')
  input('phonefix-all').checked = true
  document.querySelectorAll<HTMLInputElement>('#phonefix-body .pf-tick').forEach((t) => t.addEventListener('change', countFix))
  document.querySelectorAll<HTMLInputElement>('#phonefix-body .pf-phone').forEach((p) =>
    p.addEventListener('blur', () => (p.value = formatPhone(p.value) || p.value.trim()))
  )
  countFix()
  $('phonefix-modal').classList.add('active')
}

function closeFix(): void {
  $('phonefix-modal').classList.remove('active')
}

async function applyFix(): Promise<void> {
  const rows = [...document.querySelectorAll<HTMLTableRowElement>('#phonefix-body tr')].filter(
    (tr) => tr.querySelector<HTMLInputElement>('.pf-tick')!.checked
  )
  const payload = rows.map((tr) => ({
    id: Number(tr.dataset.id),
    name: tr.querySelector<HTMLInputElement>('.pf-name')!.value,
    phone: tr.querySelector<HTMLInputElement>('.pf-phone')!.value,
    contact: tr.querySelector<HTMLInputElement>('.pf-contact')!.value
  }))
  const btn = $('phonefix-apply') as HTMLButtonElement
  btn.disabled = true
  try {
    const { bills } = await window.api.customers.applyPhoneFixes({ fixes: payload })
    closeFix()
    showToast(`ย้ายเบอร์โทรแล้ว ${bills} บิล`)
    await refreshCustomers()
    afterFix()
  } catch (err) {
    toastError(err)
    btn.disabled = false
  }
}
