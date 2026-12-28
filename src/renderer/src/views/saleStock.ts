// ตัดสต๊อกจากบิลขาย — the setting (หน้าผู้ใช้งาน) and the words the bill page and
// the bill detail use for it. The rules are in src/main/ipc/saleStock.ts.

import { $, esc, input, select } from '../format'
import { level, state } from '../state'
import { showToast, toastError } from '../ui'
import type { LineStockStatus, ProductView, SaleStockResult, SaleStockSettings, SaleView } from '../../../shared/types'
import { thaiDate, todayIso } from './salesCommon'

let cfg: SaleStockSettings = { enabled: false, locationId: 0, locationName: '', from: null }

export async function refreshSaleStock(): Promise<void> {
  try {
    cfg = await window.api.saleStock.get()
  } catch {
    // Keep what we had; the server decides what is really cut.
  }
}

export function newBillSubtitle(): string {
  return cfg.enabled
    ? `พิมพ์ตามใบสั่งสินค้าที่เขียนด้วยมือ — ตัดสต๊อกจาก "${cfg.locationName}" (บิลที่ขายตั้งแต่ ${thaiDate(cfg.from)})`
    : 'พิมพ์ตามใบสั่งสินค้าที่เขียนด้วยมือ — บันทึกยอดเงินอย่างเดียว ไม่ตัดสต๊อก'
}

// Does the bill on the form cut? A new bill follows the setting, a saved one
// keeps what it was created with.
export function formCuts(editing: SaleView | null): boolean {
  return editing ? !!editing.stockFrom : cfg.enabled
}

export function editNote(s: SaleView): string {
  if (s.stockFrom) return ` · ตัดสต๊อกจาก "${s.stockLocation ?? ''}" — ระบบปรับเฉพาะส่วนต่าง`
  return cfg.enabled ? ' · บิลนี้ไม่ได้ตัดสต๊อกตั้งแต่แรก แก้แล้วก็ไม่ตัด' : ''
}

// Why a line on the form will not cut; '' when it will.
export function lineWarning(p: ProductView | undefined, unitName: string): string {
  if (!p) return 'ไม่ตัดสต๊อก'
  if (p.units.some((u) => u.name.trim() === unitName.trim())) return ''
  return `หน่วย "${unitName.trim() || 'ว่าง'}" ไม่ตรงกับสินค้า (${p.units.map((u) => u.name).join(' / ')}) — ไม่ตัดสต๊อก`
}

const STATUS: Record<LineStockStatus, { label: string; cls: string }> = {
  CUT: { label: 'ตัดสต๊อกแล้ว', cls: 'ok' },
  COUNTED: { label: 'ไม่ตัดซ้ำ — ตรวจนับหลังขายแล้ว', cls: 'muted' },
  TYPED: { label: 'ข้าม — พิมพ์ชื่อเอง ไม่ได้ผูกสินค้า', cls: 'warn' },
  UNIT: { label: 'ข้าม — หน่วยไม่ตรงกับสินค้า', cls: 'warn' },
  LINKED_LATER: { label: 'ข้าม — เพิ่งผูกสินค้าทีหลัง (เปิดบิลแล้วบันทึกใหม่ = ตัด)', cls: 'warn' },
  BEFORE: { label: 'ไม่ตัด — ขายก่อนวันเริ่มตัดสต๊อก', cls: 'muted' }
}

export function lineStatusHtml(s: LineStockStatus | null): string {
  return s ? `<div class="pl-tag"><span class="badge ${STATUS[s].cls}">${STATUS[s].label}</span></div>` : ''
}

// Bill list: "สต๊อก 2/3" — opens the bill's lines. Amber when a line was skipped.
export function billBadgeHtml(s: SaleView): string {
  if (s.voided) return ''
  if (!s.stockFrom) return cfg.enabled && s.docDate >= (cfg.from ?? '') ? '<div class="pl-tag">ไม่ตัดสต๊อก</div>' : ''
  const all = s.stockLineCount === s.lineCount
  return `<div class="pl-tag"><button type="button" class="badge ${all ? 'ok' : 'warn'} pd-stock" data-id="${s.id}"
    style="border:0;cursor:pointer;font-family:inherit;white-space:nowrap;" title="ดูว่าบรรทัดไหนตัดสต๊อก บรรทัดไหนข้าม">สต๊อก ${s.stockLineCount}/${s.lineCount}</button></div>`
}

// Tail for the "saved" message.
export function resultText(r: SaleStockResult | null): string {
  if (!r) return ''
  const n = (s: LineStockStatus): number => r.lines.filter((x) => x === s).length
  const skipped = [
    n('TYPED') ? `พิมพ์เอง ${n('TYPED')}` : '',
    n('UNIT') ? `หน่วยไม่ตรง ${n('UNIT')}` : ''
  ].filter(Boolean)
  return [
    n('CUT') ? `ตัดสต๊อก ${n('CUT')} รายการ` : '',
    skipped.length ? `ข้าม: ${skipped.join(', ')}` : '',
    n('COUNTED') ? `ตรวจนับแล้วไม่ตัดซ้ำ ${n('COUNTED')}` : '',
    n('BEFORE') ? 'ก่อนวันเริ่มตัดสต๊อก' : '',
    r.negative.length ? `⚠ สต๊อกติดลบ: ${r.negative.slice(0, 3).join(', ')}${r.negative.length > 3 ? ` +${r.negative.length - 3}` : ''}` : ''
  ]
    .filter(Boolean)
    .map((t) => ` · ${t}`)
    .join('')
}

/* ---------- the setting (admin) ---------- */

export async function renderSaleStockSettings(): Promise<void> {
  if (level() < 3) return
  await refreshSaleStock()
  ;($('ss-enabled') as HTMLInputElement).checked = cfg.enabled
  select('ss-location').innerHTML = state.locations
    .map((l) => `<option value="${l.id}"${l.id === cfg.locationId ? ' selected' : ''}>${esc(l.name)}</option>`)
    .join('')
  // Turning it on again starts from today, not from the old start day.
  input('ss-from').value = (cfg.enabled && cfg.from) || todayIso()
  $('ss-state').className = `badge ${cfg.enabled ? 'ok' : 'muted'}`
  $('ss-state').textContent = cfg.enabled ? `เปิดอยู่ — ตัดจาก ${cfg.locationName} ตั้งแต่ ${thaiDate(cfg.from)}` : 'ปิดอยู่ — บิลขายไม่แตะสต๊อก'
}

export function initSaleStockSettings(): void {
  $('ss-save').addEventListener('click', async () => {
    const enabled = ($('ss-enabled') as HTMLInputElement).checked
    try {
      await window.api.saleStock.set({ enabled, locationId: Number(select('ss-location').value), from: input('ss-from').value })
      await renderSaleStockSettings()
      showToast(enabled ? 'เปิดการตัดสต๊อกจากบิลขายแล้ว — มีผลกับบิลที่คีย์ใหม่เท่านั้น' : 'ปิดการตัดสต๊อกแล้ว — บิลใหม่ไม่แตะสต๊อก')
    } catch (err) {
      toastError(err)
    }
  })
}
