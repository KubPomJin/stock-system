// ตัดสต๊อกจากบิลขาย — optional, OFF by default (owner's request, Dec 2569)
//
// This is the ONLY place that writes stock_movements for a sale. sales.ts calls
// syncSaleStock() inside the same transaction as every change to a bill (save,
// edit, void, restore, move date); nothing else about a sale touches stock.
//
//   * Append-only. For each product the bill's wanted effect is compared with
//     what the bill has already put in the ledger, and only the DIFFERENCE is
//     added as a new ISSUE row (minus = out, plus = back in). Saving the same
//     bill again finds no difference and writes nothing.
//   * Which bills: only those CREATED while the option was on. They carry
//     order_docs.stock_from (first sale day that cuts) and stock_location_id.
//     Older bills have NULL there and are never cut, not even when edited.
//     A marked bill stays in step after the option is turned off again, so
//     voiding it still brings its goods back.
//   * Which lines: linked to a product AND sold in one of that product's units.
//     order_doc_lines.stock_per_unit keeps the base units per sold unit as it
//     was on the day, so changing a product's units later never moves the stock
//     of old bills. NULL = the line does not cut.
//   * Stocktakes: a count already contains every sale made before it. See
//     countCovers() — a sale from before the count has nothing left to cut.

import { getDb } from '../database'
import { getSession } from '../session'
import { handle } from './helpers'
import { isIsoDate } from './dayLock'
import type { LineStockStatus, SaleStockResult, SaleStockSettings } from '../../shared/types'

/* ---------- the setting ---------- */

const SETTING_KEY = 'sale_stock'

export function saleStockSettings(): SaleStockSettings {
  const db = getDb()
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SETTING_KEY) as { value: string } | undefined
  let v: Partial<SaleStockSettings> = {}
  try {
    v = row ? JSON.parse(row.value) : {}
  } catch {
    v = {}
  }
  const locations = db.prepare('SELECT id, name FROM locations ORDER BY id').all() as { id: number; name: string }[]
  // Suggested place: the shop front, where counter sales leave from.
  const loc =
    locations.find((l) => l.id === v.locationId) ?? locations.find((l) => l.name === 'หน้าร้าน') ?? locations[0]
  return {
    enabled: v.enabled === true && !!loc && isIsoDate(v.from ?? ''),
    locationId: loc?.id ?? 0,
    locationName: loc?.name ?? '',
    from: v.from ?? null
  }
}

function saveSettings(p: { enabled: boolean; locationId: number; from: string }): SaleStockSettings {
  const db = getDb()
  const enabled = p?.enabled === true
  const locationId = Number(p?.locationId)
  const from = String(p?.from ?? '')
  if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(locationId)) throw new Error('กรุณาเลือกสถานที่เก็บที่จะตัดสต๊อก')
  if (!isIsoDate(from)) throw new Error('กรุณาระบุวันที่เริ่มตัดสต๊อก')
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`
  ).run(SETTING_KEY, JSON.stringify({ enabled, locationId, from }), getSession()!.id)
  return saleStockSettings()
}

/* ---------- a stocktake against a sale ---------- */

interface Moment {
  date: string // 'YYYY-MM-DD'
  time: string | null // 'HH:MM'
}

// Was the sale already gone from the shelf when the count was made? A bill
// without a time (most of them) on the day of the count is taken as sold
// BEFORE it, because the shop counts at the end of the day.
function countCovers(count: Moment, sale: Moment): boolean {
  if (count.date !== sale.date) return count.date > sale.date
  return !count.time || !sale.time || sale.time <= count.time
}

// A count cannot have happened after it was saved — a mistyped future date must
// not switch cutting off for the days in between.
const COUNT_DATE = `MIN(COALESCE(NULLIF(s.count_date, ''), date(s.created_at, 'localtime')), date(s.created_at, 'localtime'))`

function alreadyCounted(productId: number, locationId: number, sale: Moment): boolean {
  const counts = getDb()
    .prepare(
      `SELECT DISTINCT ${COUNT_DATE} AS date, NULLIF(s.count_time, '') AS time
       FROM stocktake_lines l JOIN stocktake_sessions s ON s.id = l.session_id
       WHERE l.product_id = ? AND COALESCE(l.location_id, s.location_id) = ? AND s.status = 'SAVED' AND ${COUNT_DATE} >= ?`
    )
    .all(productId, locationId, sale.date) as Moment[]
  return counts.some((c) => countCovers(c, sale))
}

// Called while a stocktake is being saved (stock.ts). Splits the sale movements
// that are still "live" into the ones this count already contains and the ones
// sold after it (a sheet counted yesterday and keyed in today).
export function saleMovesForCount(sessionId: number): {
  soldAfter(productId: number, locationId: number): number
  absorb(productId: number, locationId: number): void
} {
  const db = getDb()
  const count = db
    .prepare(`SELECT ${COUNT_DATE} AS date, NULLIF(s.count_time, '') AS time FROM stocktake_sessions s WHERE s.id = ?`)
    .get(sessionId) as Moment
  const rows = db
    .prepare(
      `SELECT x.movement_id AS id, m.product_id AS productId, m.location_id AS locationId, m.qty_change AS qty,
              o.doc_date AS date, o.doc_time AS time
       FROM sale_stock_moves x
       JOIN stock_movements m ON m.id = x.movement_id
       JOIN order_docs o ON o.id = x.order_id
       WHERE x.counted_session_id IS NULL`
    )
    .all() as (Moment & { id: number; productId: number; locationId: number; qty: number })[]
  const cells = new Map<string, { after: number; covered: number[] }>()
  for (const r of rows) {
    const key = `${r.productId}:${r.locationId}`
    const c = cells.get(key) ?? { after: 0, covered: [] }
    if (countCovers(count, r)) c.covered.push(r.id)
    else c.after += r.qty
    cells.set(key, c)
  }
  const mark = db.prepare('UPDATE sale_stock_moves SET counted_session_id = ? WHERE movement_id = ?')
  return {
    soldAfter: (p, l) => tidy(cells.get(`${p}:${l}`)?.after ?? 0),
    absorb: (p, l) => cells.get(`${p}:${l}`)?.covered.forEach((id) => mark.run(sessionId, id))
  }
}

/* ---------- lines ---------- */

// 0.1 x 3 must not leave 0.00000000000000004 behind in the ledger.
function tidy(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

// Base units per sold unit, or null when the unit is not one of the product's.
function unitFactor(productId: number, unitName: string): number | null {
  const row = getDb()
    .prepare(
      `SELECT pu.qty_per_base AS f FROM product_units pu JOIN units u ON u.id = pu.unit_id
       WHERE pu.product_id = ? AND TRIM(u.name) = ?`
    )
    .get(productId, unitName.trim()) as { f: number } | undefined
  return row?.f ?? null
}

// Editing deletes and re-creates a bill's lines. Call this BEFORE the delete:
// the returned function gives each new line its stock_per_unit, keeping the
// factor the same product + unit already had on this bill.
export function lineFactors(orderId: number): (productId: number | null, unitName: string) => number | null {
  const db = getDb()
  const bill = db.prepare('SELECT stock_from FROM order_docs WHERE id = ?').get(orderId) as { stock_from: string | null }
  if (!bill.stock_from) return () => null
  const kept = new Map(
    (
      db
        .prepare(
          `SELECT product_id AS p, TRIM(COALESCE(unit_name, '')) AS u, stock_per_unit AS f FROM order_doc_lines
           WHERE order_id = ? AND product_id IS NOT NULL AND stock_per_unit IS NOT NULL`
        )
        .all(orderId) as { p: number; u: string; f: number }[]
    ).map((r) => [`${r.p}:${r.u}`, r.f])
  )
  return (productId, unitName) =>
    productId ? (kept.get(`${productId}:${unitName.trim()}`) ?? unitFactor(productId, unitName)) : null
}

// Marks a bill that has just been created. Old bills are never marked.
export function markNewSale(orderId: number): void {
  const s = saleStockSettings()
  if (!s.enabled) return
  getDb().prepare('UPDATE order_docs SET stock_from = ?, stock_location_id = ? WHERE id = ?').run(s.from, s.locationId, orderId)
}

/* ---------- the one writer ---------- */

interface BillRow {
  doc_number: string
  doc_date: string
  doc_time: string | null
  voided: number
  stock_from: string | null
  stock_location_id: number | null
}

function readBill(orderId: number): BillRow {
  return getDb()
    .prepare('SELECT doc_number, doc_date, doc_time, voided, stock_from, stock_location_id FROM order_docs WHERE id = ?')
    .get(orderId) as BillRow
}

// Must run inside the caller's transaction. Returns null for a bill that is not
// part of stock cutting.
export function syncSaleStock(orderId: number, why: string): SaleStockResult | null {
  const db = getDb()
  const bill = readBill(orderId)
  if (!bill?.stock_from || !bill.stock_location_id) return null
  const sale: Moment = { date: bill.doc_date, time: bill.doc_time }

  const cells = new Map<string, { productId: number; locationId: number; want: number; live: number }>()
  const cell = (productId: number, locationId: number): { want: number; live: number } => {
    const key = `${productId}:${locationId}`
    let c = cells.get(key)
    if (!c) cells.set(key, (c = { productId, locationId, want: 0, live: 0 }))
    return c
  }

  // What the bill should take out (a return line has negative qty = back in).
  if (!bill.voided && bill.doc_date >= bill.stock_from) {
    for (const r of db
      .prepare(
        `SELECT product_id AS p, SUM(qty * stock_per_unit) AS q FROM order_doc_lines
         WHERE order_id = ? AND product_id IS NOT NULL AND stock_per_unit IS NOT NULL GROUP BY product_id`
      )
      .all(orderId) as { p: number; q: number }[])
      cell(r.p, bill.stock_location_id).want = -r.q
  }
  // What it has put in the ledger that no later count has replaced.
  for (const r of db
    .prepare(
      `SELECT m.product_id AS p, m.location_id AS l, SUM(m.qty_change) AS q
       FROM sale_stock_moves x JOIN stock_movements m ON m.id = x.movement_id
       WHERE x.order_id = ? AND x.counted_session_id IS NULL GROUP BY m.product_id, m.location_id`
    )
    .all(orderId) as { p: number; l: number; q: number }[])
    cell(r.p, r.l).live = r.q

  const insMove = db.prepare(
    `INSERT INTO stock_movements
       (product_id, location_id, movement_type, qty_change, reference_type, reference_id, note, created_by)
     VALUES (?, ?, 'ISSUE', ?, 'sale', ?, ?, ?)`
  )
  const link = db.prepare('INSERT INTO sale_stock_moves (movement_id, order_id) VALUES (?, ?)')
  const balance = db.prepare(
    `SELECT COALESCE(SUM(m.qty_change), 0) AS q, (SELECT description FROM products WHERE id = ?) AS name
     FROM stock_movements m WHERE m.product_id = ? AND m.location_id = ?`
  )
  const result: SaleStockResult = { moves: 0, lines: [], negative: [] }
  for (const c of cells.values()) {
    const want = alreadyCounted(c.productId, c.locationId, sale) ? 0 : c.want
    const delta = tidy(want - c.live)
    if (delta === 0) continue
    const id = insMove.run(c.productId, c.locationId, delta, orderId, `${why} ${bill.doc_number}`, getSession()!.id).lastInsertRowid
    link.run(id, orderId)
    result.moves++
    if (delta < 0) {
      const b = balance.get(c.productId, c.productId, c.locationId) as { q: number; name: string }
      if (tidy(b.q) < 0) result.negative.push(b.name)
    }
  }
  result.lines = lineStockStatuses(orderId).filter((s): s is LineStockStatus => !!s)
  return result
}

/* ---------- what happened to each line, for the screens ---------- */

// In line_no order; null for every line of a bill that is not part of cutting.
export function lineStockStatuses(orderId: number): (LineStockStatus | null)[] {
  const bill = readBill(orderId)
  const rows = getDb()
    .prepare(
      `SELECT product_id AS p, unit_name AS u, stock_per_unit AS f FROM order_doc_lines WHERE order_id = ? ORDER BY line_no`
    )
    .all(orderId) as { p: number | null; u: string | null; f: number | null }[]
  const from = bill?.stock_from
  const loc = bill?.stock_location_id
  if (!from || !loc || bill.voided) return rows.map(() => null)
  return rows.map((r) => {
    if (!r.p) return 'TYPED'
    // Linked by the name clean-up after the bill was saved: that page never
    // moves stock, so the line only cuts once the bill is saved again.
    if (r.f == null) return unitFactor(r.p, r.u ?? '') == null ? 'UNIT' : 'LINKED_LATER'
    if (bill.doc_date < from) return 'BEFORE'
    return alreadyCounted(r.p, loc, { date: bill.doc_date, time: bill.doc_time }) ? 'COUNTED' : 'CUT'
  })
}

export function registerSaleStockHandlers(): void {
  // The bill page needs to know whether it cuts; only the owner changes it.
  handle('saleStock:get', 1, () => saleStockSettings())
  handle('saleStock:set', 3, (p: { enabled: boolean; locationId: number; from: string }) => saveSettings(p))
}
