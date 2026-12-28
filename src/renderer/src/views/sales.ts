// ขายหน้าร้าน — คีย์บิลขาย (POS entry)
//
// Built for typing up hand-written order tickets quickly, Excel-style:
// type a product name/barcode → ↑↓ + Enter to pick → qty → Enter → price →
// Enter opens the next line. Anything not in the catalogue can still be typed
// as free text. Saving is money only unless the owner turned on cutting stock
// from bills (saleStock.ts) — the server decides which lines cut.

import { $, baht, esc, input } from '../format'
import { level, state } from '../state'
import { promptModal, showToast, toastError } from '../ui'
import type { BookNextNumber, ProductView, SalePayMethod, SaleStockResult, SaleView } from '../../../shared/types'
import { money, payLabel, sheetsLabel, splitText, thaiDate, thaiDateTime, todayIso, transferBadge } from './salesCommon'
import { formatPhone } from '../../../shared/phone'
import { initCustomerBoxes, refreshCustomers, refreshPhoneFixBanner, resetTransferLink, syncTransferFromCustomer } from './customers'
import { productForAlias, refreshItemIndex, saleItemForName, searchItems, type Found, type SaleItemEntry } from '../itemSearch'
import { billBadgeHtml, editNote, formCuts, lineWarning, newBillSubtitle, refreshSaleStock, resultText } from './saleStock'
import { openBill } from './salesreport'

interface Line {
  productId: number | null
  description: string
  qty: number
  unitName: string
  unitPrice: number
  // Line total typed or rounded by hand (weighed goods: 25.50 -> 26).
  // null = qty x unitPrice. Changing qty or price drops it again.
  amount: number | null
  note: string
  // Goods brought back and taken off the bill. qty/price/amount stay positive
  // on screen; the line counts negative in the totals (and in the database).
  ret: boolean
  // Which paper ticket the line was written on (1 = the bill's own number).
  sheet: number
}

// v1.6.7: a paper ticket holds 8 lines; a bigger sale runs over several
// tickets with the total carried forward. v1.6.8: 8 is only the default for a
// NUMBERED ticket (staff sometimes squeeze a 9th line into the margin — add it
// with the ticket's own "+" button); a ticket with no number has no limit. Tickets 2..n of the bill being
// keyed — '' = a ticket with no printed number. Ticket 1 is the number box
// at the top of the form.
const LINES_PER_SHEET = 8
let extraSheets: { docNumber: string }[] = []

function sheetCount(): number {
  return extraSheets.length + 1
}

const BOOKS = ['A', 'B', 'C', 'D']
// Pseudo-book for a sale that wasn't written on a printed, numbered ticket.
// The server numbers those itself in their own series (N69-0001).
const NO_TICKET = 'NONE'

let lines: Line[] = []
let editingId: number | null = null
let editingSale: SaleView | null = null // the bill as it was loaded
// v1.6.5: most counter sales are now written on tickets WITHOUT a printed
// number, so every new bill starts as "ไม่มีใบ"; A-D is one click away.
let book = NO_TICKET
let lastPaperBook = 'A' // last paper book used — bare numbers typed go to it
let editingNoTicketNumber = '' // N-number of the no-ticket bill being edited
let pay: SalePayMethod = 'CASH'
let nextNumbers: BookNextNumber[] = []
let dayLocked = false
let goToView: (view: string) => void = () => {}
let stockChanged: () => void = () => {}

/* =========================================================================
   Product search (one floating dropdown shared by every line)
   ========================================================================= */

// v1.6.16: the search itself lives in ../itemSearch (shared with the name
// clean-up page). It finds stock products AND agreed sale items, forgives
// spacing / quotes / common misspellings, and lists best sellers first.

function retailPerBase(p: ProductView): number {
  return p.prices?.RETAIL ?? 0
}

function baseUnit(p: ProductView): { name: string; qtyPerBase: number } | null {
  const u = p.units[p.units.length - 1]
  return u ? { name: u.name, qtyPerBase: u.qtyPerBase } : null
}

let suggestFor = -1 // line index the dropdown belongs to
let suggestItems: Found[] = []
let suggestActive = 0

function suggestBox(): HTMLElement {
  return $('pos-suggest')
}

function closeSuggest(): void {
  suggestBox().classList.remove('open')
  suggestFor = -1
}

function renderSuggest(): void {
  const box = suggestBox()
  const inputEl = document.querySelector<HTMLInputElement>(`.pl-item[data-i="${suggestFor}"]`)
  if (!inputEl) return closeSuggest()
  const typed = inputEl.value.trim()
  if (!typed) return closeSuggest()

  const opts = suggestItems
    .map((f, i) => {
      if (f.kind === 'saleItem') {
        // An agreed name for something sold but not stock-counted (sand, stone ...).
        return `<div class="ps-opt${i === suggestActive ? ' active' : ''}" data-k="${i}">
        <span class="ps-bar ps-sale">ชื่อขาย</span>
        <span class="ps-desc">${esc(f.s.name)}</span>
        <span class="ps-price">${f.s.unitPrice ? money(f.s.unitPrice) : '—'}${f.s.unitName ? ` / ${esc(f.s.unitName)}` : ''}</span>
      </div>`
      }
      const p = f.p
      const price = retailPerBase(p)
      const bu = baseUnit(p)
      return `<div class="ps-opt${i === suggestActive ? ' active' : ''}" data-k="${i}">
        <span class="ps-bar">${esc(p.barcode)}</span>
        <span class="ps-desc">${esc(p.description)}</span>
        <span class="ps-price">${price ? money(price) : '—'}${bu ? ` / ${esc(bu.name)}` : ''}</span>
      </div>`
    })
    .join('')
  const freeIdx = suggestItems.length
  box.innerHTML =
    opts +
    `<div class="ps-opt ps-free${suggestActive === freeIdx ? ' active' : ''}" data-k="${freeIdx}">
       <i class="ti ti-pencil"></i> ใช้ข้อความที่พิมพ์: "${esc(typed)}" (ไม่อยู่ในรายการสินค้า)
     </div>`

  box.classList.add('open')
  positionSuggest()

  box.querySelectorAll<HTMLElement>('.ps-opt').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      pickSuggestion(Number(el.dataset.k))
    })
  })
  box.querySelector('.ps-opt.active')?.scrollIntoView({ block: 'nearest' })
}

// The dropdown is position:fixed, so it has to be moved by hand whenever the
// page scrolls. Near the bottom of the screen it opens UPWARDS instead, and it
// never grows past the edge of the window.
function positionSuggest(): void {
  const box = suggestBox()
  if (!box.classList.contains('open')) return
  const inputEl = document.querySelector<HTMLInputElement>(`.pl-item[data-i="${suggestFor}"]`)
  if (!inputEl) return closeSuggest()
  const r = inputEl.getBoundingClientRect()
  const vh = window.innerHeight
  // Scrolled out of sight — nothing to attach to.
  if (r.bottom < 0 || r.top > vh) return closeSuggest()
  const below = vh - r.bottom - 12
  const above = r.top - 12
  const up = below < 240 && above > below
  box.style.maxHeight = `${Math.round(Math.min(380, Math.max(up ? above : below, 120)))}px`
  box.style.left = `${Math.round(r.left)}px`
  box.style.width = `${Math.max(Math.round(r.width), 460)}px`
  if (up) {
    box.style.top = ''
    box.style.bottom = `${Math.round(vh - r.top + 3)}px`
  } else {
    box.style.bottom = ''
    box.style.top = `${Math.round(r.bottom + 3)}px`
  }
}

function openSuggest(i: number): void {
  const el = document.querySelector<HTMLInputElement>(`.pl-item[data-i="${i}"]`)
  if (!el) return
  suggestFor = i
  suggestItems = searchItems(el.value)
  suggestActive = 0
  renderSuggest()
}

function pickSuggestion(k: number): void {
  const i = suggestFor
  if (i < 0) return
  const f = suggestItems[k]
  closeSuggest()
  if (f?.kind === 'product') applyProduct(i, f.p)
  else if (f?.kind === 'saleItem') applySaleItem(i, f.s)
  else lines[i].productId = null // chose "use the typed text"
  renderRow(i)
  updateTotals()
  focusCell(i, 'pl-qty')
}

// A sale item is not a product: the line stays "typed text" (productId null)
// carrying the agreed name, and the server links it to the sale item on save.
function applySaleItem(i: number, s: SaleItemEntry): void {
  lines[i] = {
    productId: null,
    description: s.name,
    qty: lines[i].qty || 1,
    unitName: s.unitName,
    unitPrice: s.unitPrice,
    amount: null,
    note: lines[i].note,
    ret: lines[i].ret,
    sheet: lines[i].sheet
  }
}

function applyProduct(i: number, p: ProductView): void {
  const bu = baseUnit(p)
  lines[i] = {
    productId: p.id,
    description: p.description,
    qty: lines[i].qty || 1,
    unitName: bu?.name ?? '',
    unitPrice: Math.round(retailPerBase(p) * (bu?.qtyPerBase ?? 1) * 100) / 100,
    amount: null,
    note: lines[i].note,
    ret: lines[i].ret,
    sheet: lines[i].sheet
  }
}

/* =========================================================================
   Line grid
   ========================================================================= */

function emptyLine(ret = false, sheet = 1): Line {
  return { productId: null, description: '', qty: 1, unitName: '', unitPrice: 0, amount: null, note: '', ret, sheet }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function calcAmount(l: Line): number {
  return round2(l.qty * l.unitPrice)
}

function lineAmount(l: Line): number {
  return l.amount ?? calcAmount(l)
}

// What the line does to the bill: a return comes off it.
function signedAmount(l: Line): number {
  return l.ret ? -lineAmount(l) : lineAmount(l)
}

// Under the amount box: what qty x price really came to, once it was changed.
function amountTagHtml(l: Line, i: number): string {
  if (l.amount == null) return ''
  return `คิดจริง ${money(calcAmount(l))} · <a href="#" class="pl-amt-reset" data-i="${i}">คืนค่า</a>`
}

// Under the item box, only while this bill cuts stock: why the line will not.
function stockWarnText(l: Line): string {
  if (!l.description.trim() || !formCuts(editingSale)) return ''
  const p = l.productId ? state.products.find((x) => x.id === l.productId) : productForAlias(l.description)
  return lineWarning(p, l.unitName)
}

function rowHtml(l: Line, i: number): string {
  const p = l.productId ? state.products.find((x) => x.id === l.productId) : undefined
  const known = !p && l.description.trim() ? saleItemForName(l.description) : undefined
  const tag = p
    ? `<div class="pl-tag"><span class="mono">${esc(p.barcode)}</span></div>`
    : known
      ? `<div class="pl-tag">ชื่อขาย${known.name !== l.description.trim() ? ` — จะบันทึกเป็น "${esc(known.name)}"` : ''}</div>`
      : l.description.trim()
        ? '<div class="pl-tag free">ไม่อยู่ในรายการสินค้า — บันทึกเป็นข้อความ</div>'
        : ''
  const unitOpts = (p?.units ?? []).map((u) => `<option value="${esc(u.name)}"></option>`).join('')
  // Numbered within its own ticket, like the paper (1-8 on each).
  const k = lines.filter((x, j) => j <= i && x.sheet === l.sheet).length
  return `<tr data-i="${i}"${l.ret ? ' class="is-return"' : ''}>
    <td class="pl-no">${k}
      <button type="button" class="pl-ret${l.ret ? ' on' : ''}" data-i="${i}" tabindex="-1"
        title="ของที่ลูกค้าเอามาคืน — หักออกจากบิล">คืน</button>
    </td>
    <td class="pl-item-cell">
      <input type="text" class="pl-item" data-i="${i}" value="${esc(l.description)}" placeholder="${l.ret ? 'ของที่ลูกค้าเอามาคืน — พิมพ์ชื่อหรือบาร์โค้ด' : 'พิมพ์ชื่อสินค้า หรือ บาร์โค้ด'}" autocomplete="off">
      ${l.ret ? '<div class="pl-tag ret">↩ คืนของ — หักออกจากบิล (ใส่ราคาที่ตีให้ลูกค้า)</div>' : ''}
      ${tag}
      <div class="pl-tag free pl-stock" data-i="${i}">${esc(stockWarnText(l))}</div>
      <input type="text" class="pl-note" data-i="${i}" value="${esc(l.note)}" placeholder="หมายเหตุรายการนี้ (ถ้ามี)" autocomplete="off">
    </td>
    <td><input type="number" class="pl-qty" data-i="${i}" value="${l.qty || ''}" step="any" min="0"></td>
    <td><input type="text" class="pl-unit" data-i="${i}" value="${esc(l.unitName)}" list="dl-unit-${i}" autocomplete="off"><datalist id="dl-unit-${i}">${unitOpts}</datalist></td>
    <td><input type="number" class="pl-price" data-i="${i}" value="${l.unitPrice ? l.unitPrice : ''}" step="0.01" min="0"></td>
    <td class="pl-amount-cell">
      <div class="pl-amt-wrap">
        <span class="pl-minus">−</span>
        <input type="number" class="pl-amt${l.amount != null ? ' edited' : ''}" data-i="${i}" value="${lineAmount(l) || ''}" step="0.01" min="0" title="แก้ยอดของบรรทัดนี้เองได้">
        <button type="button" class="btn small pl-round" data-i="${i}" title="ปัดเป็นบาทเต็ม (.50 ขึ้นไปปัดขึ้น)" tabindex="-1">ปัด</button>
      </div>
      <div class="pl-tag pl-amt-tag" data-i="${i}">${amountTagHtml(l, i)}</div>
    </td>
    <td><button class="icon-btn pl-del" data-i="${i}" title="ลบบรรทัด" tabindex="-1"><i class="ti ti-trash"></i></button></td>
  </tr>`
}

function renderLines(): void {
  // Every ticket keeps at least one line, and lines stay grouped ticket by
  // ticket (sort is stable, so the order inside a ticket is kept).
  for (let s = 1; s <= sheetCount(); s++) {
    if (!lines.some((l) => l.sheet === s)) lines.push(emptyLine(false, s))
  }
  lines.sort((a, b) => a.sheet - b.sheet)
  const multi = sheetCount() > 1
  let html = ''
  for (let s = 1; s <= sheetCount(); s++) {
    if (multi) html += sheetHeadHtml(s)
    lines.forEach((l, i) => {
      if (l.sheet === s) html += rowHtml(l, i)
    })
    if (multi) html += sheetFootHtml(s)
  }
  $('pos-lines-body').innerHTML = html
  bindRows($('pos-lines-body'))
  bindSheets($('pos-lines-body'))
  updateTotals()
}

/* ---------- several paper tickets in one sale (v1.6.7) ---------- */

function sheetHeadHtml(s: number): string {
  if (s === 1) {
    return `<tr class="pl-sheet-head"><td colspan="7"><div class="ps-head">
      <b>ใบที่ 1</b><span class="mono" id="ps-num-1"></span>
      <span class="field-hint" style="margin:0;">เลขที่ใบนี้อยู่ช่องด้านบน</span></div></td></tr>`
  }
  return `<tr class="pl-sheet-head"><td colspan="7"><div class="ps-head">
    <b>ใบที่ ${s}</b>
    <input type="text" class="ps-doc" data-s="${s}" value="${esc(extraSheets[s - 2]?.docNumber ?? '')}"
      placeholder="เลขที่ใบ — เว้นว่าง = ไม่มีเลข" autocomplete="off">
    <span class="ps-hint" data-s="${s}"></span>
    <span class="ps-carry">ยกยอดมา <b class="mono" id="ps-in-${s}"></b></span>
    <button type="button" class="btn small ps-del" data-s="${s}" tabindex="-1"><i class="ti ti-x"></i>ลบใบนี้</button>
  </div></td></tr>`
}

function sheetFootHtml(s: number): string {
  return `<tr class="pl-sheet-foot"><td colspan="7"><div class="ps-foot">
    <button type="button" class="btn small ps-add" data-s="${s}"><i class="ti ti-plus"></i>เพิ่มบรรทัดในใบนี้</button>
    <span class="ps-cnt" id="ps-cnt-${s}"></span>
    <span class="ps-sum">รวมใบที่ ${s} <b class="mono" id="ps-sub-${s}"></b>
    <span class="ps-out" id="ps-out-${s}"></span></span></div></td></tr>`
}

// Ticket 1 is numbered unless the bill is "ไม่มีใบ"; tickets 2..n when their
// number box is filled in.
function sheetHasNumber(s: number): boolean {
  return s === 1 ? book !== NO_TICKET : !!extraSheets[s - 2]?.docNumber.trim()
}

// Add a line at the END OF THAT TICKET — also to an earlier ticket after
// later ones exist (something was missed on ticket 1).
function addLineToSheet(s: number): void {
  let last = -1
  lines.forEach((l, j) => {
    if (l.sheet === s) last = j
  })
  lines.splice(last + 1, 0, emptyLine(false, s))
  renderLines()
  focusCell(last + 1, 'pl-item')
}

// Live per-ticket totals and carried amounts (items only — delivery and
// discount belong to the whole sale).
function updateSheetSums(): void {
  const n1 = document.getElementById('ps-num-1')
  if (!n1) return
  n1.textContent = book === NO_TICKET ? 'ไม่มีเลข' : input('pos-doc').value || '—'
  let cum = 0
  for (let s = 1; s <= sheetCount(); s++) {
    const sub = round2(lines.filter((l) => l.sheet === s).reduce((t, l) => t + signedAmount(l), 0))
    const inEl = document.getElementById(`ps-in-${s}`)
    if (inEl) inEl.textContent = money(cum)
    cum = round2(cum + sub)
    const subEl = document.getElementById(`ps-sub-${s}`)
    if (subEl) subEl.textContent = money(sub)
    const cntEl = document.getElementById(`ps-cnt-${s}`)
    if (cntEl) {
      const n = lines.filter((l) => l.sheet === s && l.description.trim()).length
      cntEl.textContent = `${n} รายการ${sheetHasNumber(s) ? '' : ' · ไม่มีเลข (ไม่จำกัดจำนวน)'}`
      cntEl.classList.toggle('over', sheetHasNumber(s) && n > LINES_PER_SHEET)
    }
    const outEl = document.getElementById(`ps-out-${s}`)
    if (outEl) {
      outEl.innerHTML =
        s < sheetCount() ? `· ยกยอดไปใบที่ ${s + 1} <b class="mono">${money(cum)}</b>` : `· รวมทุกใบ <b class="mono">${money(cum)}</b>`
    }
  }
}

// "13" / "A13" / "A69-13" -> "A69-0013". A bare number takes the book letter
// of the nearest earlier ticket that has one.
function normalizeSheetDoc(raw: string, s: number): string {
  const t = raw.trim().toUpperCase().replace(/\s+/g, '')
  if (!t) return ''
  if (/^\d{1,5}$/.test(t)) {
    const earlier = [book === NO_TICKET ? '' : input('pos-doc').value, ...extraSheets.slice(0, s - 2).map((x) => x.docNumber)]
    const letter = earlier.reverse().find((d) => /^[A-D]/.test(d))?.[0] ?? lastPaperBook
    return `${letter}${yy()}-${t.padStart(4, '0')}`
  }
  return normalizeDoc(t)
}

// Next number after a ticket's own: A69-0012 -> A69-0013 ('' if none).
function numberAfter(doc: string): string {
  const m = doc.match(/^([A-Z]{1,2}\d{2,4})-(\d{1,5})$/)
  return m ? `${m[1]}-${String(Number(m[2]) + 1).padStart(m[2].length, '0')}` : ''
}

async function checkSheetDoc(s: number): Promise<void> {
  const hint = document.querySelector<HTMLElement>(`.ps-hint[data-s="${s}"]`)
  const doc = extraSheets[s - 2]?.docNumber ?? ''
  if (!hint) return
  hint.className = 'ps-hint'
  hint.textContent = doc ? '' : 'ไม่มีเลข'
  if (!doc) return
  const all = [book === NO_TICKET ? '' : input('pos-doc').value, ...extraSheets.map((x) => x.docNumber)]
  if (all.filter((d) => d === doc).length > 1) {
    hint.className = 'ps-hint bad'
    hint.textContent = 'เลขซ้ำกับใบอื่นในบิลนี้'
    return
  }
  try {
    const found = (await window.api.sales.list({ search: doc, includeVoided: true, limit: 20 })).find(
      (x) => x.id !== editingId && (x.docNumber === doc || (x.sheetNumbers ?? '').split(', ').includes(doc))
    )
    if (found) {
      hint.className = 'ps-hint bad'
      hint.textContent = `คีย์ไปแล้วในบิล ${found.docNumber} (${thaiDate(found.docDate)})`
    }
  } catch {
    // the server checks again on save
  }
}

function addSheet(auto = false): void {
  const prev = extraSheets.length ? extraSheets[extraSheets.length - 1].docNumber : book === NO_TICKET ? '' : normalizeDoc(input('pos-doc').value)
  extraSheets.push({ docNumber: numberAfter(prev) })
  const s = sheetCount()
  lines.push(emptyLine(false, s))
  renderLines()
  void checkSheetDoc(s)
  focusCell(lines.findIndex((l) => l.sheet === s), 'pl-item')
  if (auto) {
    showToast(
      `ใบที่ ${s - 1} ครบ ${LINES_PER_SHEET} รายการ — ขึ้นใบที่ ${s} (ยกยอด) ให้แล้ว · ถ้าใบเดิมยังเขียนต่อ กด "ลบใบนี้" แล้ว "เพิ่มบรรทัดในใบนี้"`
    )
  }
}

function deleteSheet(s: number): void {
  if (lines.some((l) => l.sheet === s && l.description.trim()) && !confirm(`ลบใบที่ ${s} และรายการในใบนี้?`)) return
  lines = lines.filter((l) => l.sheet !== s)
  for (const l of lines) if (l.sheet > s) l.sheet--
  extraSheets.splice(s - 2, 1)
  renderLines()
}

function bindSheets(root: HTMLElement): void {
  root.querySelectorAll<HTMLInputElement>('.ps-doc').forEach((el) => {
    const s = Number(el.dataset.s)
    el.addEventListener('input', () => {
      extraSheets[s - 2].docNumber = el.value
    })
    el.addEventListener('blur', () => {
      el.value = normalizeSheetDoc(el.value, s)
      extraSheets[s - 2].docNumber = el.value
      void checkSheetDoc(s)
    })
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      focusCell(lines.findIndex((l) => l.sheet === s), 'pl-item')
    })
  })
  root.querySelectorAll<HTMLButtonElement>('.ps-del').forEach((btn) =>
    btn.addEventListener('click', () => deleteSheet(Number(btn.dataset.s)))
  )
  root.querySelectorAll<HTMLButtonElement>('.ps-add').forEach((btn) =>
    btn.addEventListener('click', () => addLineToSheet(Number(btn.dataset.s)))
  )
}

// Enter on the last box of a line: next line; at the end of the last
// ticket, a new line — or, once a NUMBERED ticket's 8 lines are full, a new
// ticket. A ticket without a number just keeps growing.
function enterNext(i: number): void {
  const s = lines[i].sheet
  const lastOfSheet = !lines.some((l, j) => j > i && l.sheet === s)
  if (lastOfSheet && s === sheetCount()) {
    if (sheetHasNumber(s) && lines.filter((l) => l.sheet === s).length >= LINES_PER_SHEET) addSheet(true)
    else addLineAndFocus()
  } else {
    focusCell(i + 1, 'pl-item')
  }
}

// Replace one row in place (keeps the other rows' focus/caret untouched).
function renderRow(i: number): void {
  const old = document.querySelector(`#pos-lines-body tr[data-i="${i}"]`)
  if (!old) return renderLines()
  const tmp = document.createElement('tbody')
  tmp.innerHTML = rowHtml(lines[i], i)
  const row = tmp.firstElementChild as HTMLElement
  old.replaceWith(row)
  bindRows(row)
}

function focusCell(i: number, cls: string): void {
  const el = document.querySelector<HTMLInputElement>(`.${cls}[data-i="${i}"]`)
  if (el) {
    el.focus()
    el.select()
  }
}

function addLineAndFocus(): void {
  lines.push(emptyLine(false, sheetCount()))
  renderLines()
  focusCell(lines.length - 1, 'pl-item')
}

function bindRows(root: HTMLElement): void {
  root.querySelectorAll<HTMLInputElement>('.pl-item').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('input', () => {
      lines[i].description = el.value
      // Editing the text of a picked product turns it back into free text.
      const p = lines[i].productId ? state.products.find((x) => x.id === lines[i].productId) : undefined
      if (p && el.value.trim() !== p.description) lines[i].productId = null
      openSuggest(i)
    })
    el.addEventListener('focus', () => {
      if (el.value.trim() && !lines[i].productId) openSuggest(i)
    })
    el.addEventListener('blur', () => setTimeout(() => suggestFor === i && closeSuggest(), 120))
    el.addEventListener('keydown', (e) => {
      const open = suggestBox().classList.contains('open') && suggestFor === i
      if (open && e.key === 'ArrowDown') {
        e.preventDefault()
        suggestActive = Math.min(suggestActive + 1, suggestItems.length)
        renderSuggest()
      } else if (open && e.key === 'ArrowUp') {
        e.preventDefault()
        suggestActive = Math.max(suggestActive - 1, 0)
        renderSuggest()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (open) pickSuggestion(suggestActive)
        else if (el.value.trim()) {
          renderRow(i)
          focusCell(i, 'pl-qty')
        }
      } else if (e.key === 'Escape') {
        closeSuggest()
      } else if (e.key === 'Tab') {
        closeSuggest()
      }
    })
  })

  root.querySelectorAll<HTMLInputElement>('.pl-qty').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('input', () => {
      lines[i].qty = parseFloat(el.value) || 0
      lines[i].amount = null
      refreshAmount(i)
    })
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        focusCell(i, 'pl-price')
      }
    })
  })

  root.querySelectorAll<HTMLInputElement>('.pl-unit').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('change', () => {
      lines[i].unitName = el.value.trim()
      // Catalogue prices are per BASE unit — selling by the box multiplies up.
      const p = lines[i].productId ? state.products.find((x) => x.id === lines[i].productId) : undefined
      const u = p?.units.find((x) => x.name === lines[i].unitName)
      if (p && u && retailPerBase(p) > 0) {
        lines[i].unitPrice = Math.round(retailPerBase(p) * u.qtyPerBase * 100) / 100
        lines[i].amount = null
        const priceEl = document.querySelector<HTMLInputElement>(`.pl-price[data-i="${i}"]`)
        if (priceEl) priceEl.value = String(lines[i].unitPrice)
        refreshAmount(i)
      }
    })
    el.addEventListener('input', () => {
      lines[i].unitName = el.value.trim()
      const warn = document.querySelector(`.pl-stock[data-i="${i}"]`)
      if (warn) warn.textContent = stockWarnText(lines[i])
    })
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        focusCell(i, 'pl-price')
      }
    })
  })

  root.querySelectorAll<HTMLInputElement>('.pl-price').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('input', () => {
      lines[i].unitPrice = parseFloat(el.value) || 0
      lines[i].amount = null
      refreshAmount(i)
    })
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      enterNext(i)
    })
  })

  root.querySelectorAll<HTMLInputElement>('.pl-note').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('input', () => {
      lines[i].note = el.value
    })
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        focusCell(i, 'pl-qty')
      }
    })
  })

  root.querySelectorAll<HTMLInputElement>('.pl-amt').forEach((el) => {
    const i = Number(el.dataset.i)
    el.addEventListener('input', () => {
      const v = el.value.trim() === '' ? null : round2(parseFloat(el.value) || 0)
      // Typing back the computed figure is the same as not overriding it.
      lines[i].amount = v == null || Math.abs(v - calcAmount(lines[i])) < 0.005 ? null : v
      refreshAmount(i, false)
    })
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      enterNext(i)
    })
  })

  root.querySelectorAll<HTMLButtonElement>('.pl-round').forEach((btn) => {
    const i = Number(btn.dataset.i)
    btn.addEventListener('click', () => {
      const rounded = Math.round(lineAmount(lines[i]))
      lines[i].amount = Math.abs(rounded - calcAmount(lines[i])) < 0.005 ? null : rounded
      refreshAmount(i)
    })
  })

  root.querySelectorAll<HTMLButtonElement>('.pl-ret').forEach((btn) => {
    const i = Number(btn.dataset.i)
    btn.addEventListener('click', () => {
      lines[i].ret = !lines[i].ret
      renderRow(i)
      updateTotals()
    })
  })

  root.querySelectorAll<HTMLButtonElement>('.pl-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      lines.splice(Number(btn.dataset.i), 1)
      renderLines()
    })
  })
}

// writeBox=false while the user is typing in the amount box itself, so the
// caret isn't yanked around.
function refreshAmount(i: number, writeBox = true): void {
  const l = lines[i]
  const box = document.querySelector<HTMLInputElement>(`.pl-amt[data-i="${i}"]`)
  if (box) {
    if (writeBox) box.value = lineAmount(l) ? String(lineAmount(l)) : ''
    box.classList.toggle('edited', l.amount != null)
  }
  const tag = document.querySelector<HTMLElement>(`.pl-amt-tag[data-i="${i}"]`)
  if (tag) {
    tag.innerHTML = amountTagHtml(l, i)
  }
  updateTotals()
}

/* =========================================================================
   Totals + payment
   ========================================================================= */

function numVal(id: string): number {
  return parseFloat(input(id).value) || 0
}

function totals(): {
  sold: number
  returned: number
  subtotal: number
  discount: number
  grand: number
  transfer: number
  cashPart: number
} {
  const sold = round2(lines.filter((l) => !l.ret).reduce((s, l) => s + lineAmount(l), 0))
  const returned = round2(lines.filter((l) => l.ret).reduce((s, l) => s + lineAmount(l), 0))
  const subtotal = round2(lines.reduce((s, l) => s + signedAmount(l), 0))
  const discount = round2(Math.max(numVal('pos-discount'), 0))
  const grand = round2(subtotal + Math.max(numVal('pos-delivery'), 0) - discount)
  let transfer = 0
  let cashPart = 0
  if (pay === 'CASH') cashPart = grand
  if (pay === 'TRANSFER') transfer = grand
  if (pay === 'MIXED') {
    transfer = numVal('pos-transfer-amount')
    cashPart = Math.round((grand - transfer) * 100) / 100
  }
  return { sold, returned, subtotal, discount, grand, transfer, cashPart }
}

function updateTotals(): void {
  const t = totals()
  $('pos-subtotal').textContent = baht(t.sold)
  $('pos-return-row').style.display = t.returned > 0 ? 'flex' : 'none'
  $('pos-returned').textContent = `−${money(t.returned)}`
  // More brought back than bought: the customer gets money back.
  const refund = t.grand < 0
  $('pos-grand-row').classList.toggle('refund', refund)
  $('pos-grand-label').textContent = refund ? 'ต้องคืนเงินลูกค้า' : 'รวมเป็นเงิน'
  $('pos-grand').textContent = baht(refund ? -t.grand : t.grand)
  updateSheetSums()

  // Split line under the total — what the drawer / bank should receive.
  const splitRow = $('pos-split-row')
  if (pay === 'MIXED') {
    splitRow.style.display = 'flex'
    $('pos-split-label').textContent = `เงินสด ${money(t.cashPart)} + โอน`
    $('pos-split').textContent = money(t.transfer)
  } else if (pay === 'CREDIT') {
    splitRow.style.display = 'flex'
    $('pos-split-label').textContent = 'ค้างชำระ (เครดิต)'
    $('pos-split').textContent = money(t.grand)
  } else {
    splitRow.style.display = 'none'
  }

  const received = numVal('pos-cash-received')
  const changeRow = $('pos-change-row')
  let change: number | null = null
  if ((pay === 'CASH' || pay === 'MIXED') && received > 0 && t.cashPart > 0) {
    change = Math.round((received - t.cashPart) * 100) / 100
    changeRow.style.display = 'flex'
    changeRow.classList.toggle('short', change < 0)
    $('pos-change').textContent = change < 0 ? `ขาดอีก ${money(-change)}` : baht(change)
  } else {
    changeRow.style.display = 'none'
  }
  updateSumbar(t, change)
}

// The strip pinned to the bottom of the window (v1.6.12) repeats what the
// counter needs while the real box is still below: discount, total, change.
function updateSumbar(t: ReturnType<typeof totals>, change: number | null): void {
  $('psb-disc').textContent = t.discount > 0 ? `−${money(t.discount)}` : '0.00'
  $('psb-disc-btn').classList.toggle('on', t.discount > 0)
  const delivery = round2(Math.max(numVal('pos-delivery'), 0))
  $('psb-delivery-item').style.display = delivery > 0 ? '' : 'none'
  $('psb-delivery').textContent = `+${money(delivery)}`
  $('psb-grand-item').classList.toggle('refund', t.grand < 0)
  $('psb-grand-label').textContent = $('pos-grand-label').textContent
  $('psb-grand').textContent = $('pos-grand').textContent

  let label = 'เงินทอน'
  let value = '—'
  if (pay === 'TRANSFER') {
    label = 'ชำระโดย'
    value = 'โอนทั้งบิล'
  } else if (pay === 'CREDIT') {
    label = 'ค้างชำระ (เครดิต)'
    value = money(t.grand)
  } else if (change != null) {
    label = change < 0 ? 'ขาดอีก' : 'เงินทอน'
    value = change < 0 ? money(-change) : baht(change)
  }
  $('psb-change-label').textContent = label
  $('psb-change').textContent = value
  const chip = $('psb-change-btn') as HTMLButtonElement
  chip.classList.toggle('ok', change != null && change >= 0)
  chip.classList.toggle('short', change != null && change < 0)
  chip.disabled = pay === 'CREDIT'
  chip.title = pay === 'TRANSFER' ? 'กดเพื่อใส่เวลาโอนตามสลิป' : pay === 'CREDIT' ? '' : 'กดเพื่อใส่เงินที่รับมา (หรือกด F2)'
  placeSumbar()
}

// Show the strip only while the bottom of the real total box is still below
// the window (and the form itself is on screen). Once the box is fully on
// screen, or scrolled past, it hides. The strip is position:fixed, so it is
// lined up with the panel's right edge by hand (as wide as its numbers need).
function placeSumbar(): void {
  const view = $('view-sales')
  const bar = $('pos-sumbar')
  const panel = bar.closest('.panel')
  const box = view.querySelector('.pos-total-box')
  if (!panel || !box || !view.classList.contains('active')) return
  const vh = window.innerHeight
  const p = panel.getBoundingClientRect()
  const room = Math.round(p.width - 20)
  bar.style.right = `${Math.round(document.documentElement.clientWidth - p.right + 10)}px`
  bar.style.maxWidth = `${room}px`
  bar.style.minWidth = `${Math.min(420, room)}px`
  bar.classList.toggle('off', !(box.getBoundingClientRect().bottom > vh + 1 && p.top < vh - 160))
}

// Strip buttons: bring the real total box on screen with the cursor in a box.
function jumpToBox(id: string): void {
  const el = input(id)
  el.focus({ preventScroll: true })
  el.select()
  document.querySelector('#view-sales .pos-total-box')?.scrollIntoView({ block: 'nearest' })
  el.scrollIntoView({ block: 'nearest' })
}

// F2 / F3 / F4: pick the payment and jump to the box that comes next.
function payShortcut(m: SalePayMethod): void {
  setPay(m)
  const target = m === 'CASH' ? 'pos-cash-received' : m === 'TRANSFER' ? 'pos-transfer-time' : 'pos-transfer-amount'
  input(target).focus()
  input(target).select()
}

function setPay(m: SalePayMethod): void {
  pay = m
  document.querySelectorAll<HTMLButtonElement>('#pos-pay .pos-pay-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.pay === m)
  })
  const show = (id: string, on: boolean): void => {
    $(id).style.display = on ? '' : 'none'
  }
  show('pos-f-transfer', m === 'MIXED')
  show('pos-f-received', m === 'CASH' || m === 'MIXED')
  show('pos-f-ref', m === 'TRANSFER' || m === 'MIXED')
  show('pos-f-ttime', m === 'TRANSFER' || m === 'MIXED')
  show('pos-f-tphone', m === 'TRANSFER' || m === 'MIXED')
  show('pos-f-tname', m === 'TRANSFER' || m === 'MIXED')
  if (m === 'TRANSFER' || m === 'MIXED') syncTransferFromCustomer()
  $('pos-pay-hint').textContent =
    m === 'TRANSFER'
      ? 'ยอดทั้งบิลเป็นเงินโอน — จะไปอยู่ในหน้า "ตรวจยอดโอน" ให้เช็กกับบัญชีธนาคาร'
      : m === 'MIXED'
        ? 'ใส่ยอดที่โอน ส่วนที่เหลือระบบคิดเป็นเงินสดให้'
        : m === 'CREDIT'
          ? 'ยังไม่ได้รับเงิน — ไม่นับเข้าลิ้นชักวันนี้'
          : 'รับเงินมาเท่าไร ใส่ไว้เพื่อคิดเงินทอน (ไม่ใส่ก็ได้)'
  updateTotals()
}

/* =========================================================================
   Ticket number
   ========================================================================= */

function yy(): string {
  return String((new Date().getFullYear() + 543) % 100).padStart(2, '0')
}

// Accepts what people actually type: "12", "A12", "a-12", "A69-12", "A69-0012"
// → "A69-0012". Old formats (A6907-000) pass through untouched.
function normalizeDoc(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/\s+/g, '')
  if (!s) return ''
  let m = s.match(/^([A-Z])(\d{2})-(\d{1,5})$/)
  if (m) return `${m[1]}${m[2]}-${m[3].padStart(4, '0')}`
  if (/^[A-Z]{1,2}\d{2,4}-\d{1,5}$/.test(s)) return s
  m = s.match(/^([A-Z])-?(\d{1,5})$/)
  if (m) return `${m[1]}${yy()}-${m[2].padStart(4, '0')}`
  m = s.match(/^(\d{1,5})$/)
  if (m) return `${book === NO_TICKET ? lastPaperBook : book}${yy()}-${m[1].padStart(4, '0')}`
  return s
}

function renderBooks(): void {
  $('pos-books').innerHTML =
    BOOKS.map(
      (b) => `<button type="button" class="seg-btn${b === book ? ' active' : ''}" data-book="${b}">${b}</button>`
    ).join('') +
    `<button type="button" class="seg-btn pos-noticket${book === NO_TICKET ? ' active' : ''}" data-book="${NO_TICKET}"
       title="ขายโดยไม่ได้ใช้ใบสั่งสินค้าที่พิมพ์เลขไว้">ไม่มีใบ</button>`
  $('pos-books')
    .querySelectorAll<HTMLButtonElement>('.seg-btn')
    .forEach((btn) =>
      btn.addEventListener('click', () => {
        const wasNoTicket = book === NO_TICKET
        book = btn.dataset.book as string
        if (book !== NO_TICKET) lastPaperBook = book
        renderBooks()
        applyDocMode()
        if (book === NO_TICKET) {
          focusCell(0, 'pl-item')
          return
        }
        // Coming back from "no ticket" while editing: the paper number has to
        // be typed — the old N-number is not a paper ticket.
        if (!editingId) suggestDoc()
        else if (wasNoTicket) input('pos-doc').value = ''
        input('pos-doc').focus()
        input('pos-doc').select()
      })
    )
}

// "ไม่มีใบ" locks the number box — the server hands out the N-series number.
function applyDocMode(): void {
  const el = input('pos-doc')
  const none = book === NO_TICKET
  el.readOnly = none
  el.placeholder = none ? 'ออกเลขให้เอง' : 'A69-0001'
  if (!none) return
  el.value = editingNoTicketNumber
  const hint = $('pos-doc-hint')
  hint.className = 'pos-hint'
  hint.innerHTML =
    '<b>บิลที่ไม่ได้ใช้ใบสั่งสินค้าที่พิมพ์ไว้</b> — ระบบออกเลขชุด <b>N</b> ให้เอง (เช่น N69-0001) ' +
    'ไม่กินเลขของเล่ม A–D และไม่นับเป็นเลขที่ขาดหาย · ควรเขียนเหตุผลไว้ในช่องหมายเหตุ'
}

function suggestDoc(): void {
  if (book === NO_TICKET) return applyDocMode()
  const n = nextNumbers.find((x) => x.book === book)
  input('pos-doc').value = n?.next ?? ''
  void checkDoc()
}

async function refreshNextNumbers(): Promise<void> {
  try {
    nextNumbers = await window.api.sales.nextNumbers()
  } catch {
    nextNumbers = []
  }
}

async function checkDoc(): Promise<void> {
  if (book === NO_TICKET) return
  const hint = $('pos-doc-hint')
  const doc = normalizeDoc(input('pos-doc').value)
  input('pos-doc').value = doc
  const m = doc.match(/^([A-D])/)
  if (m && m[1] !== book) {
    book = m[1]
    renderBooks()
  }
  const n = nextNumbers.find((x) => x.book === book)
  const info = n
    ? `เล่ม ${book}: คีย์ล่าสุด ${n.lastKeyed ?? '— ยังไม่เคยคีย์'} · พิมพ์ฟอร์มไปถึง ${n.lastPrinted ?? '—'}`
    : ''
  hint.className = 'pos-hint'
  hint.textContent = info
  if (!doc) return
  try {
    const found = (await window.api.sales.list({ search: doc, includeVoided: true, limit: 20 })).find(
      (s) => s.id !== editingId && (s.docNumber === doc || (s.sheetNumbers ?? '').split(', ').includes(doc))
    )
    if (found) {
      hint.className = 'pos-hint bad'
      hint.textContent = `เลขที่ ${doc} คีย์ไปแล้วเมื่อวันที่ ${thaiDate(found.docDate)} (${baht(found.grandTotal)}) — ถ้าจะแก้ ให้กด "แก้ไข" ที่บิลนั้น`
    }
  } catch {
    // the server checks duplicates again on save
  }
}

/* =========================================================================
   Form reset / load / save
   ========================================================================= */

function resetForm(keepDate = true): void {
  editingId = null
  editingSale = null
  editingNoTicketNumber = ''
  // Back to the default for the next bill (owner: most bills have no number).
  if (book !== NO_TICKET) {
    book = NO_TICKET
    renderBooks()
  }
  applyDocMode()
  extraSheets = []
  lines = [emptyLine()]
  const date = keepDate && input('pos-date').value ? input('pos-date').value : todayIso()
  input('pos-date').value = date
  input('pos-time').value = ''
  for (const id of ['pos-customer', 'pos-phone', 'pos-contact', 'pos-transfer-amount', 'pos-cash-received', 'pos-transfer-ref', 'pos-transfer-time', 'pos-transfer-phone', 'pos-transfer-name', 'pos-note']) {
    input(id).value = ''
  }
  resetTransferLink()
  input('pos-delivery').value = '0'
  input('pos-discount').value = '0'
  $('pos-title').textContent = 'คีย์บิลขาย'
  $('pos-subtitle').textContent = newBillSubtitle()
  $('pos-btn-cancel-edit').style.display = 'none'
  setPay('CASH')
  renderLines()
  suggestDoc()
}

async function loadForEdit(id: number): Promise<void> {
  try {
    const { sale, lines: saleLines, sheets } = await window.api.sales.get(id)
    if (sale.voided) {
      showToast('บิลนี้ถูกยกเลิกแล้ว แก้ไขไม่ได้', true)
      return
    }
    editingId = sale.id
    editingSale = sale
    lines = saleLines.map((l) => ({
      productId: l.productId,
      description: l.description,
      qty: l.qty ?? 0,
      unitName: l.unitName ?? '',
      unitPrice: l.unitPrice ?? 0,
      // Saved amount that isn't qty x price = it was rounded/changed by hand.
      // Saved negative on a return line — shown positive with the "คืน" flag.
      amount:
        l.amount != null &&
        Math.abs(Math.abs(l.amount) - round2(Math.abs(l.qty ?? 0) * (l.unitPrice ?? 0))) >= 0.005
          ? Math.abs(l.amount)
          : null,
      note: l.note ?? '',
      ret: l.isReturn,
      sheet: l.sheet || 1
    }))
    extraSheets = sheets.map((s) => ({ docNumber: s.docNumber ?? '' }))
    for (const l of lines) l.qty = Math.abs(l.qty)
    editingNoTicketNumber = sale.noTicket ? sale.docNumber : ''
    const m = sale.docNumber.match(/^([A-D])/)
    if (sale.noTicket) book = NO_TICKET
    else if (m) book = lastPaperBook = m[1]
    renderBooks()
    input('pos-doc').value = sale.docNumber
    applyDocMode()
    input('pos-date').value = sale.docDate
    input('pos-time').value = sale.docTime ?? ''
    input('pos-customer').value = sale.customerName ?? ''
    input('pos-phone').value = formatPhone(sale.customerPhone)
    input('pos-contact').value = sale.customerContact ?? ''
    input('pos-delivery').value = String(sale.deliveryFee || 0)
    input('pos-discount').value = String(sale.discount || 0)
    input('pos-transfer-ref').value = sale.transferRef ?? ''
    input('pos-transfer-time').value = sale.transferTime ?? ''
    input('pos-transfer-phone').value = formatPhone(sale.transferPhone)
    input('pos-transfer-name').value = sale.transferName ?? ''
    resetTransferLink()
    input('pos-note').value = sale.note ?? ''
    const method = (['CASH', 'TRANSFER', 'MIXED', 'CREDIT'] as SalePayMethod[]).includes(sale.paymentMethod as SalePayMethod)
      ? (sale.paymentMethod as SalePayMethod)
      : 'CASH'
    input('pos-transfer-amount').value = method === 'MIXED' ? String(sale.transferAmount) : ''
    input('pos-cash-received').value = sale.cashReceived ? String(sale.cashReceived) : ''
    $('pos-title').textContent = `แก้ไขบิล ${sale.docNumber}`
    $('pos-subtitle').textContent =
      (sale.transferStatus === 'VERIFIED'
        ? 'บิลนี้ตรวจยอดโอนแล้ว — ถ้าเปลี่ยนยอดโอน จะกลับไปเป็น "รอตรวจ" อีกครั้ง'
        : 'แก้แล้วกด "บันทึกบิล" เพื่อบันทึกทับ') + editNote(sale)
    $('pos-btn-cancel-edit').style.display = ''
    setPay(method)
    renderLines()
    $('pos-doc-hint').textContent = ''
    window.scrollTo({ top: 0 })
    document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' })
  } catch (err) {
    toastError(err)
  }
}

// Ctrl+Enter held down, or a double click, must not save the same bill twice
// (a no-ticket bill would get two N numbers).
let saving = false

async function save(): Promise<void> {
  if (saving) return
  saving = true
  try {
    await doSave()
  } finally {
    saving = false
  }
}

function noteStock(r: SaleStockResult | null): void {
  if (r?.moves) stockChanged()
}

async function doSave(): Promise<void> {
  if (dayLocked) {
    showToast('วันนี้เจ้าของตรวจยอดแล้ว — แก้ไขหรือเพิ่มบิลไม่ได้', true)
    return
  }
  closeSuggest()
  const noTicket = book === NO_TICKET
  const doc = noTicket ? '' : normalizeDoc(input('pos-doc').value)
  if (!noTicket) input('pos-doc').value = doc
  const filled = lines.filter((l) => l.description.trim())
  if (!noTicket && !doc) {
    showToast('กรุณาใส่เลขที่ใบสั่งสินค้า — ถ้าขายโดยไม่ได้เขียนใบ ให้กดปุ่ม "ไม่มีใบ"', true)
    input('pos-doc').focus()
    return
  }
  if (!filled.length) {
    showToast('กรุณาใส่รายการสินค้าอย่างน้อย 1 รายการ', true)
    focusCell(0, 'pl-item')
    return
  }
  for (let s = 2; s <= sheetCount(); s++) {
    if (!filled.some((l) => l.sheet === s)) {
      showToast(`ใบที่ ${s} ยังไม่มีรายการสินค้า — ใส่รายการ หรือกด "ลบใบนี้"`, true)
      focusCell(lines.findIndex((l) => l.sheet === s), 'pl-item')
      return
    }
  }
  const t = totals()
  if (t.discount > 0 && t.grand < 0) {
    showToast('ส่วนลดมากกว่ายอดของบิล', true)
    input('pos-discount').focus()
    return
  }
  const received = numVal('pos-cash-received')
  if ((pay === 'CASH' || pay === 'MIXED') && received > 0 && received < t.cashPart) {
    showToast(`รับเงินมา ${money(received)} ยังไม่พอ (ต้องจ่ายเงินสด ${money(t.cashPart)})`, true)
    return
  }
  const docTime = input('pos-time').value
  const slipTime = pay === 'TRANSFER' || pay === 'MIXED' ? input('pos-transfer-time').value : ''
  try {
    const wasEditing = editingId != null
    const res = await window.api.sales.save({
      id: editingId ?? undefined,
      docNumber: doc,
      noTicket,
      docDate: input('pos-date').value,
      docTime,
      customerName: input('pos-customer').value,
      customerPhone: input('pos-phone').value,
      customerContact: input('pos-contact').value,
      paymentMethod: pay,
      cashReceived: received > 0 ? received : null,
      transferAmount: pay === 'MIXED' ? numVal('pos-transfer-amount') : null,
      transferRef: input('pos-transfer-ref').value,
      transferTime: slipTime,
      transferPhone: pay === 'TRANSFER' || pay === 'MIXED' ? input('pos-transfer-phone').value : '',
      transferName: pay === 'TRANSFER' || pay === 'MIXED' ? input('pos-transfer-name').value : '',
      deliveryFee: numVal('pos-delivery'),
      discount: t.discount,
      note: input('pos-note').value,
      lines: filled.map((l) => ({
        productId: l.productId,
        description: l.description.trim(),
        qty: l.qty,
        unitName: l.unitName,
        unitPrice: l.unitPrice,
        amount: l.amount,
        note: l.note.trim(),
        isReturn: l.ret,
        sheet: l.sheet
      })),
      sheets: extraSheets.map((x, k) => ({ docNumber: normalizeSheetDoc(x.docNumber, k + 2) }))
    })
    noteStock(res.stock)
    await refreshNextNumbers()
    resetForm(true)
    void refreshCustomers() // the customer just typed is offered on the next bill
    await renderDayList()
    showToast(`${wasEditing ? 'แก้ไข' : 'บันทึก'}บิล ${res.docNumber} แล้ว · ${baht(t.grand)}${resultText(res.stock)}`)
    // Ready for the next bill: no number to type, straight to the first item.
    focusCell(0, 'pl-item')
  } catch (err) {
    toastError(err)
  }
}

/* =========================================================================
   Bills of the selected day
   ========================================================================= */

async function renderDayList(): Promise<void> {
  const date = input('pos-date').value || todayIso()
  $('pos-day-title').textContent = `บิลของวันที่ ${thaiDate(date)}`
  let day
  try {
    day = await window.api.sales.day(date)
  } catch (err) {
    toastError(err)
    return
  }

  dayLocked = day.locked
  $('pos-lock-banner').innerHTML = day.locked
    ? `<div class="alert-banner warn"><i class="ti ti-lock alert-icon"></i>
         <div class="alert-text"><b>เจ้าของตรวจยอดของวันที่ ${thaiDate(date)} แล้ว</b> — เพิ่ม/แก้ไข/ยกเลิกบิลของวันนี้ไม่ได้
         (ถ้าต้องแก้ ให้เจ้าของกด "ยกเลิกการตรวจ" ที่หน้าปิดยอดประจำวัน)</div></div>`
    : ''
  ;($('pos-btn-save') as HTMLButtonElement).disabled = day.locked

  $('pos-day-sum').innerHTML = `
    <span>บิล <b>${day.billCount}</b> ใบ${day.voidCount ? ` (ยกเลิก ${day.voidCount})` : ''}</span>
    <span>รวม <b>${baht(day.grandTotal)}</b></span>
    <span>เงินสด <b>${baht(day.cashTotal)}</b></span>
    <span>โอน <b>${baht(day.transferTotal)}</b></span>
    <span>เครดิต <b>${baht(day.creditTotal)}</b></span>`

  const rows = [...day.sales].reverse()
  dayRows = rows
  // A locked day can't give bills away; another day's list keeps no ticks.
  for (const id of [...daySelected]) if (day.locked || !rows.some((r) => r.id === id)) daySelected.delete(id)
  $('pd-check-all').style.visibility = day.locked || !rows.length ? 'hidden' : ''
  $('pos-day-sub').style.display = !rows.length ? 'none' : ''
  $('pos-day-sub').textContent = day.locked
    ? 'วันนี้เจ้าของตรวจยอดแล้ว — ถ้าจะย้ายบิลไปวันอื่น ให้กด "ยกเลิกการตรวจ" ที่หน้าปิดยอดประจำวันก่อน'
    : 'คีย์ผิดวัน? ติ๊กเลือกบิล แล้วกด "ย้ายวันที่" — ย้ายได้ทีละหลายใบ (กด Shift ค้างแล้วติ๊ก = เลือกเป็นช่วง)'
  $('pos-day-body').innerHTML = rows.length
    ? rows.map(dayRowHtml).join('')
    : `<tr><td colspan="10"><div class="empty-state"><i class="ti ti-receipt-off"></i>ยังไม่มีบิลของวันนี้</div></td></tr>`

  const body = $('pos-day-body')
  const checks = [...body.querySelectorAll<HTMLInputElement>('.pd-check')]
  let lastTick = -1
  checks.forEach((cb, i) =>
    cb.addEventListener('click', (e) => {
      // Shift-click ticks/unticks the whole run since the last tick.
      const from = e.shiftKey && lastTick >= 0 ? Math.min(lastTick, i) : i
      const to = e.shiftKey && lastTick >= 0 ? Math.max(lastTick, i) : i
      for (let k = from; k <= to; k++) {
        checks[k].checked = cb.checked
        const id = Number(checks[k].dataset.id)
        if (cb.checked) daySelected.add(id)
        else daySelected.delete(id)
      }
      lastTick = i
      renderDaySelection()
    })
  )
  renderDaySelection()
  body.querySelectorAll<HTMLButtonElement>('.pd-edit').forEach((b) =>
    b.addEventListener('click', () => void loadForEdit(Number(b.dataset.id)))
  )
  body.querySelectorAll<HTMLButtonElement>('.pd-stock').forEach((b) =>
    b.addEventListener('click', () => void openBill(Number(b.dataset.id)))
  )
  body.querySelectorAll<HTMLButtonElement>('.pd-void').forEach((b) =>
    b.addEventListener('click', () => void voidSale(Number(b.dataset.id), b.dataset.doc as string))
  )
  body.querySelectorAll<HTMLButtonElement>('.pd-restore').forEach((b) =>
    b.addEventListener('click', () => void restoreSale(Number(b.dataset.id)))
  )
}

function dayRowHtml(s: SaleView): string {
  const actions = s.voided
    ? level() >= 2 && !dayLocked
      ? `<button class="btn small pd-restore" data-id="${s.id}">คืนสถานะ</button>`
      : ''
    : dayLocked
      ? ''
      : `<button class="btn small pd-edit" data-id="${s.id}">แก้ไข</button>
         <button class="btn small pd-void" data-id="${s.id}" data-doc="${esc(s.docNumber)}">ยกเลิก</button>`
  const tick = dayLocked
    ? ''
    : `<input type="checkbox" class="row-check pd-check" data-id="${s.id}"${daySelected.has(s.id) ? ' checked' : ''}>`
  return `<tr class="${s.voided ? 'is-void' : ''}">
    <td>${tick}</td>
    <td class="mono"><b>${esc(s.docNumber)}</b>${s.noTicket ? '<div class="pl-tag no-strike"><span class="badge muted">ไม่มีใบ</span></div>' : ''}${
       s.sheetCount > 1 ? `<div class="pl-tag no-strike">${esc(sheetsLabel(s))}</div>` : ''
     }</td>
    <td>${esc(s.docTime ?? '')}</td>
    <td>${esc(s.customerName ?? '')}${s.customerPhone ? `<div class="pl-tag mono no-strike">${esc(formatPhone(s.customerPhone))}</div>` : ''}${s.voided ? `<div class="pl-tag no-strike" style="color:var(--danger);">ยกเลิก: ${esc(s.voidReason ?? '')}</div>` : ''}</td>
    <td class="num">${s.lineCount}${billBadgeHtml(s)}</td>
    <td class="num"><b>${money(s.grandTotal)}</b></td>
    <td>${esc(payLabel(s.paymentMethod))}<div class="pl-tag">${esc(splitText(s))}</div></td>
    <td>${transferBadge(s.transferStatus)}</td>
    <td style="font-size:13px;">${esc(s.createdBy ?? '')}<div class="pl-tag">${thaiDateTime(s.createdAt)}</div></td>
    <td class="nowrap" style="white-space:nowrap;">${actions}</td>
  </tr>`
}

/* ---------- move ticked bills to another day (v1.6.13) ---------- */

// Bills keyed while the date box still showed the wrong day.
const daySelected = new Set<number>()
let dayRows: SaleView[] = []

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + days)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function renderDaySelection(): void {
  const picked = dayRows.filter((r) => daySelected.has(r.id))
  const live = picked.filter((r) => !r.voided)
  const voided = picked.length - live.length
  $('pd-bulk').classList.toggle('show', picked.length > 0)
  $('pd-sel').innerHTML =
    `เลือก <b>${picked.length}</b> บิล · รวม <b class="mono">${baht(live.reduce((s, r) => s + r.grandTotal, 0))}</b>` +
    (voided ? ` <span class="text-muted">(รวมบิลที่ยกเลิก ${voided} ใบ)</span>` : '')
  const all = $('pd-check-all') as HTMLInputElement
  all.checked = dayRows.length > 0 && picked.length === dayRows.length
  all.indeterminate = picked.length > 0 && picked.length < dayRows.length
}

async function moveSelectedBills(): Promise<void> {
  const ids = dayRows.filter((r) => daySelected.has(r.id)).map((r) => r.id)
  if (!ids.length) return
  const from = input('pos-date').value || todayIso()
  // Bills on an old day were usually today's, keyed while the box still showed
  // that day (the owner's case: 19/10 -> today). On today's list they are
  // usually yesterday's tickets keyed today.
  const today = todayIso()
  const suggest = from === today ? shiftIso(from, -1) : today
  const v = await promptModal(
    `ย้ายบิล ${ids.length} ใบ ไปวันที่ถูกต้อง`,
    [{ key: 'date', type: 'date', label: `ตอนนี้อยู่วันที่ ${thaiDate(from)} — ย้ายไปวันที่`, value: suggest }],
    (vals) => (!vals.date ? 'กรุณาเลือกวันที่' : vals.date === from ? 'บิลอยู่วันที่นี้อยู่แล้ว — เลือกวันอื่น' : null)
  )
  if (!v) return
  try {
    const res = await window.api.sales.moveDate({ ids, date: v.date })
    stockChanged() // a bill moved past a stocktake or the start day may cut or give back
    // The form would save the bill straight back to the old day.
    if (editingId != null && ids.includes(editingId)) resetForm(true)
    daySelected.clear()
    await renderDayList()
    const stale = res.closedDays.length
      ? ` · วันที่ ${res.closedDays.map(thaiDate).join(', ')} ปิดยอดไว้แล้ว ต้องบันทึกปิดยอดใหม่`
      : ''
    showToast(`ย้ายบิล ${res.moved} ใบไปวันที่ ${thaiDate(v.date)} แล้ว${stale}`)
  } catch (err) {
    toastError(err)
  }
}

async function voidSale(id: number, doc: string): Promise<void> {
  const v = await promptModal(
    `ยกเลิกบิล ${doc}`,
    [{ key: 'reason', label: 'เหตุผลที่ยกเลิก (จะแสดงในใบสรุปให้เจ้าของเห็น)', placeholder: 'เช่น เขียนผิด ลูกค้าไม่เอา' }],
    (vals) => (vals.reason?.trim() ? null : 'กรุณาระบุเหตุผล')
  )
  if (!v) return
  try {
    const stock = await window.api.sales.void({ id, reason: v.reason })
    noteStock(stock)
    if (editingId === id) resetForm(true)
    await renderDayList()
    showToast(`ยกเลิกบิล ${doc} แล้ว${stock ? (stock.moves ? ` · คืนยอดสต๊อก ${stock.moves} รายการ` : ' · ไม่มียอดสต๊อกต้องคืน') : ''}`)
  } catch (err) {
    toastError(err)
  }
}

async function restoreSale(id: number): Promise<void> {
  try {
    const stock = await window.api.sales.restore(id)
    noteStock(stock)
    await renderDayList()
    showToast(`คืนสถานะบิลแล้ว${resultText(stock)}`)
  } catch (err) {
    toastError(err)
  }
}

/* =========================================================================
   Entry points
   ========================================================================= */

// From the sales report: open one bill in this form for editing (v1.6.8).
export async function openSaleForEdit(id: number): Promise<void> {
  await loadForEdit(id)
  await renderDayList()
}

export async function renderSalesView(): Promise<void> {
  await refreshSaleStock()
  if (!editingId) $('pos-subtitle').textContent = newBillSubtitle()
  void refreshItemIndex() // agreed names + best sellers for the item search
  void refreshCustomers() // customers from past bills, for the name / phone box
  void refreshPhoneFixBanner(() => void renderSalesView())
  await refreshNextNumbers()
  if (!editingId && !lines.some((l) => l.description.trim())) suggestDoc()
  await renderDayList()
}

export function initSales(navigate: (view: string) => void, onStockChanged: () => void): void {
  goToView = navigate
  stockChanged = onStockChanged
  renderBooks()
  input('pos-date').value = todayIso()

  input('pos-doc').addEventListener('blur', () => void checkDoc())
  input('pos-doc').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void checkDoc()
      focusCell(0, 'pl-item')
    }
  })
  input('pos-date').addEventListener('change', () => void renderDayList())
  // Enter walks name -> phone -> address -> first item (customers.ts).
  initCustomerBoxes(() => focusCell(0, 'pl-item'))

  document.querySelectorAll<HTMLButtonElement>('#pos-pay .pos-pay-btn').forEach((b) =>
    b.addEventListener('click', () => setPay(b.dataset.pay as SalePayMethod))
  )
  // Enter walks through the transfer boxes: time -> phone -> name -> account.
  const walk: [string, string][] = [
    ['pos-time', 'pos-customer'],
    ['pos-transfer-time', 'pos-transfer-phone'],
    ['pos-transfer-phone', 'pos-transfer-name'],
    ['pos-transfer-name', 'pos-transfer-ref']
  ]
  for (const [from, to] of walk) {
    input(from).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      input(to).focus()
    })
  }
  // F2 cash · F3 transfer · F4 cash + transfer — only on this page.
  document.addEventListener('keydown', (e) => {
    if (!$('view-sales').classList.contains('active')) return
    const m = ({ F2: 'CASH', F3: 'TRANSFER', F4: 'MIXED' } as Record<string, SalePayMethod>)[e.key]
    if (!m) return
    const target = e.target as HTMLElement
    if (target !== document.body && !target.closest('#view-sales')) return
    e.preventDefault()
    payShortcut(m)
  })
  for (const id of ['pos-delivery', 'pos-discount', 'pos-transfer-amount', 'pos-cash-received']) {
    input(id).addEventListener('input', updateTotals)
  }
  $('pos-btn-exact').addEventListener('click', () => {
    input('pos-cash-received').value = String(Math.max(totals().cashPart, 0))
    updateTotals()
  })
  $('psb-disc-btn').addEventListener('click', () => jumpToBox('pos-discount'))
  $('psb-change-btn').addEventListener('click', () =>
    jumpToBox(pay === 'TRANSFER' ? 'pos-transfer-time' : 'pos-cash-received')
  )
  // Re-check the strip whenever anything scrolls (capture: scroll events don't
  // bubble), the window changes size, or the form grows/shrinks (lines added,
  // page opened — display:none -> block).
  window.addEventListener('scroll', placeSumbar, { capture: true, passive: true })
  window.addEventListener('resize', placeSumbar)
  new ResizeObserver(placeSumbar).observe($('view-sales'))
  $('pos-btn-add-line').addEventListener('click', addLineAndFocus)
  $('pos-btn-add-sheet').addEventListener('click', () => addSheet())
  input('pos-doc').addEventListener('input', updateSheetSums)
  $('pos-btn-add-return').addEventListener('click', () => {
    lines.push(emptyLine(true))
    renderLines()
    focusCell(lines.length - 1, 'pl-item')
  })
  // "คืนค่า" under a hand-changed amount — delegated, rows are re-rendered often.
  $('pos-lines-body').addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('.pl-amt-reset')
    if (!a) return
    e.preventDefault()
    const i = Number(a.dataset.i)
    lines[i].amount = null
    refreshAmount(i)
  })
  $('pos-btn-save').addEventListener('click', () => void save())
  $('pos-btn-clear').addEventListener('click', () => resetForm(true))
  $('pos-btn-cancel-edit').addEventListener('click', () => resetForm(true))
  $('pos-btn-goto-cashup').addEventListener('click', () => goToView('cashup'))
  ;($('pd-check-all') as HTMLInputElement).addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked
    daySelected.clear()
    if (on && !dayLocked) for (const r of dayRows) daySelected.add(r.id)
    $('pos-day-body')
      .querySelectorAll<HTMLInputElement>('.pd-check')
      .forEach((cb) => (cb.checked = daySelected.has(Number(cb.dataset.id))))
    renderDaySelection()
  })
  $('pd-btn-move').addEventListener('click', () => void moveSelectedBills())
  $('pd-btn-clear').addEventListener('click', () => {
    daySelected.clear()
    $('pos-day-body')
      .querySelectorAll<HTMLInputElement>('.pd-check')
      .forEach((cb) => (cb.checked = false))
    renderDaySelection()
  })

  // Ctrl+Enter (or Ctrl+S) saves the bill from any box — only while this page
  // is on screen and not from a dialog on top of it. Capture phase so it wins
  // over the boxes' own Enter handling (which would open a new line).
  document.addEventListener(
    'keydown',
    (e) => {
      if (!$('view-sales').classList.contains('active')) return
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.key !== 'Enter' && e.key.toLowerCase() !== 's') return
      const target = e.target as HTMLElement
      if (target !== document.body && !target.closest('#view-sales')) return
      e.preventDefault()
      e.stopPropagation()
      void save()
    },
    true
  )
  // The dropdown is position:fixed — keep it glued to its box whichever
  // element scrolls (the window, .content, a table). Capture phase, because
  // scroll events don't bubble. Scrolling the list itself is ignored.
  window.addEventListener(
    'scroll',
    (e) => {
      if (e.target !== suggestBox()) positionSuggest()
    },
    { capture: true, passive: true }
  )
  window.addEventListener('resize', positionSuggest)

  resetForm(false)
  input('pos-time').value = ''
}
