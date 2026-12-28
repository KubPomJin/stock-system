// Shared types between main process and renderer.

export interface SessionUser {
  id: number
  username: string
  displayName: string
  roleName: string
  roleLabel: string
  roleLevel: number
}

export interface Lookup {
  id: number
  name: string
}

export interface ProductUnitView {
  unitId: number
  name: string
  qtyPerBase: number
  isBase: boolean
}

// Prices/cost fields are filtered by role at the main process:
// cost is undefined for role level < 2, and prices only contains
// tiers the current user's role is allowed to see.
export interface ProductView {
  id: number
  barcode: string
  barcodePending: boolean // สร้างจากบิล — บาร์โค้ดยังเป็นรหัสชั่วคราว
  subBarcode: string | null
  description: string
  categoryId: number | null
  categoryName: string
  minStock: number
  maxStock: number
  cost?: number
  prices: Record<string, number>
  units: ProductUnitView[]
  stockByLocation: Record<number, number>
  totalOnHand: number
  // Warehouse bays this item sits in (see zones). Locational only, no prices —
  // safe for level 1. Empty = ยังไม่ระบุโซน.
  zoneIds: number[]
  zoneCodes: string[]
}

export interface ProductPayload {
  id?: number
  barcode: string
  subBarcode: string
  description: string
  categoryId: number
  units: { name: string; qtyPerBase: number }[] // sorted largest -> smallest, last = base
  minStock: number
  maxStock: number
  cost: number
  prices: Record<string, number> // tier code -> price (per base unit)
  openingStock?: Record<number, number> // locationId -> qty in base units (create only)
  // Counted-now quantity per location, in base units, used when EDITING. The
  // difference against the ledger is posted as an ADJUST movement — the balance
  // itself is never written to.
  currentStock?: Record<number, number>
  // Bays to store this item in. Omit to leave existing assignments untouched;
  // pass [] to clear them (the product form always sends an explicit array).
  zoneIds?: number[]
}

export interface ReceivingLinePayload {
  productId: number
  unitId: number
  qty: number
  unitCost: number // cost per the receiving unit (e.g. per box)
}

export interface ReceivingPayload {
  docDate: string
  supplierId: number | null
  supplierName: string
  locationId: number
  notes: string
  lines: ReceivingLinePayload[]
}

export interface TransferLinePayload {
  productId: number
  unitId: number
  qty: number
}

export interface TransferPayload {
  fromLocationId: number
  toLocationId: number
  lines: TransferLinePayload[]
}

export interface StocktakeEntry {
  productId: number
  locationId: number // counts are per product PER LOCATION now
  counted: number // in base units
  // What was actually tallied, one entry per unit level, e.g.
  // [{unit:'กล่อง', qty:4}, {unit:'ชิ้น', qty:2}]. Stored verbatim because
  // "4 sealed boxes + 2 loose" is a different observation from "202 loose",
  // and the base-unit total alone cannot tell them apart.
  countedParts?: { unit: string; qty: number }[]
  note: string
  // Goods-in written on the sheet by the counter — informational, explains a
  // variance. Never posts stock on its own.
  hasReceived: boolean
  receivedQty: number | null
  receivedDate: string
}

export interface StocktakePayload {
  // Set when filling in a sheet that was printed earlier — keeps that sheet's
  // serial number instead of issuing a new one.
  sessionId?: number | null
  docNumber?: string // manual override when not using a printed sheet
  countDate: string
  countTime: string
  category: string
  generalNote: string
  counterName: string // ผู้นับ — may differ from the user keying it in
  noSerial: boolean // true = quick adjust, no document/serial number
  entries: StocktakeEntry[]
}

export interface PrinterInfo {
  name: string
  displayName: string
  isDefault: boolean
  status: number
}

// A sheet that has been printed but not yet keyed in.
export interface PendingSheetView {
  id: number
  docNumber: string | null
  countDate: string | null
  countTime: string | null
  category: string | null
  counterName: string | null
  printedAt: string | null
}

export interface MovementView {
  id: number
  createdAt: string
  barcode: string
  description: string
  locationName: string
  movementType: string
  qtyChange: number
  baseUnit: string | null
  reference: string | null
  note: string | null
  userName: string | null
}

// One count round (morning/evening/etc.). Keeps both times: countDate+countTime
// is when the person physically counted; createdAt is when it was saved.
export interface StocktakeSessionView {
  id: number
  docNumber: string | null
  countDate: string | null
  countTime: string | null
  createdAt: string
  locationName: string
  category: string | null
  note: string | null
  countedCount: number
  adjustedCount: number
  isQuick: boolean
  counterName: string | null // ผู้นับ — คนที่เดินนับของจริง
  userName: string | null // คนที่คีย์เข้าระบบ
  // Set when this round is a correction of an earlier one. The original is
  // never edited, so both figures remain on the record.
  amendsSessionId: number | null
}

export interface StocktakeLineView {
  lineId: number
  // JSON of the as-counted breakdown; null on rounds recorded before v1.5.1.
  countedParts: string | null
  productId: number
  barcode: string
  description: string
  locationName: string | null
  baseUnit: string | null
  systemQty: number
  countedQty: number
  diff: number
  note: string | null
  hasReceived: number
  receivedQty: number | null
  receivedDate: string | null
}

/* ---------- เชื่อมกับ BillKeep (ระบบเก็บบิลหน้าร้าน) ---------- */

// สรุปไฟล์ผลการปิดวันจาก BillKeep ก่อนกดนำเข้าจริง
export interface BillBatchPreview {
  filePath: string
  batchId: string
  closeDate: string | null
  note: string | null
  issueCount: number
  resolvedCount: number
  unresolvedCount: number
  totalQty: number
  newProducts: { description: string; baseUnit: string; exists: boolean }[]
  problems: string[]
  alreadyImported: string | null // เวลาที่เคยนำเข้า (ถ้าเคย)
}

export interface BillImportView {
  id: number
  batchId: string
  closeDate: string | null
  filePath: string | null
  issueCount: number
  newProductCount: number
  skippedCount: number
  totalQty: number
  importedAt: string
  userName: string | null
}

export interface UserView {
  id: number
  username: string
  displayName: string
  roleId: number
  roleName: string
  roleLabel: string
  roleLevel: number
  active: boolean
}

export interface RoleView {
  id: number
  name: string
  label: string
  level: number
}

export const ROLE_LABELS: Record<string, string> = {
  staff: 'พนักงาน',
  stock_manager: 'คนจัดสต็อก',
  admin: 'แอดมิน / เจ้าของร้าน'
}

/* ---------- ผังโกดัง (warehouse zones) ---------- */

// A cell on the floor plan. kind='zone' holds products and is clickable;
// 'label' is a door/office caption; 'space' is an empty cell that only shapes
// the plan. Zones are a picking aid and never touch the stock ledger.
export interface ZoneView {
  id: number
  code: string
  label: string
  kind: 'zone' | 'label' | 'space'
  note: string | null
  gridCol: number
  gridRow: number
  gridW: number
  gridH: number
  productCount: number
}

// Deliberately price-free — level 1 uses this screen, so no cost may appear.
export interface ZoneProductView {
  id: number
  barcode: string
  description: string
  barcodePending: number
  baseUnit: string | null
}

export interface ZoneSearchHit extends ZoneProductView {
  zoneCodes: string[] // every bay this item sits in; empty = not assigned yet
}

// Typed surface of window.api exposed by the preload script.
// ---- นำเข้ารายการสินค้าจากระบบเดิม (4POS) ---------------------------------

export interface CatalogPreview {
  filePath: string
  fileName: string
  rowCount: number
  addedCount: number      // บาร์โค้ดที่ยังไม่มี — จะถูกเพิ่ม
  existingCount: number   // บาร์โค้ดที่มีอยู่แล้ว — จะไม่แตะ
  newCategories: string[]
  newUnits: string[]
  withStockCount: number  // จำนวนรายการในไฟล์ที่มียอดคงเหลือไม่เป็นศูนย์
  locations: { id: number; name: string }[]  // ให้เลือกว่าจะลงยอดที่ไหน
  // บาร์โค้ดที่ตรงกันทั้งสองฝั่ง พร้อมชื่อของทั้งคู่ — บาร์โค้ดตรงไม่ได้แปลว่า
  // เป็นสินค้าตัวเดียวกันเสมอ ต้องให้คนดูก่อน
  matches: { barcode: string; mine: string; theirs: string; qty: number }[]
  problems: string[]
  lastImportedAt: string | null
}

export interface CatalogImportView {
  id: number
  fileName: string
  rowCount: number
  addedCount: number
  existingCount: number
  stockRows: number
  withStock: boolean
  locationName: string | null
  importedAt: string
  userName: string | null
}

export interface Api {
  auth: {
    login(username: string, password: string): Promise<SessionUser>
    logout(): Promise<void>
    isFirstRun(): Promise<boolean>
  }
  lookups: {
    categories(): Promise<Lookup[]>
    addCategory(name: string): Promise<Lookup>
    locations(): Promise<Lookup[]>
    suppliers(): Promise<Lookup[]>
    roles(): Promise<RoleView[]>
  }
  products: {
    list(): Promise<ProductView[]>
    save(payload: ProductPayload): Promise<{ id: number }>
  }
  receiving: {
    nextDocNumber(): Promise<string>
    post(payload: ReceivingPayload): Promise<{ docNumber: string }>
  }
  stocktake: {
    nextDocNumber(): Promise<string>
    save(payload: StocktakePayload): Promise<{ adjusted: number; docNumber: string }>
    recordPrinted(payload: {
      docNumber: string
      countDate: string
      countTime: string
      category: string
      counterName: string
    }): Promise<{ id: number; docNumber: string }>
    pending(): Promise<PendingSheetView[]>
  }
  transfer: {
    nextDocNumber(): Promise<string>
    post(payload: TransferPayload): Promise<{ docNumber: string }>
  }
  users: {
    list(): Promise<UserView[]>
    create(data: { username: string; password: string; displayName: string; roleId: number }): Promise<{ id: number }>
    setActive(id: number, active: boolean): Promise<void>
    resetPassword(id: number, newPassword: string): Promise<void>
  }
  db: {
    export(): Promise<{ canceled: boolean; path?: string }>
    import(): Promise<{ canceled: boolean }>
  }
  history: {
    list(): Promise<MovementView[]>
    sessions(): Promise<StocktakeSessionView[]>
    sessionLines(sessionId: number): Promise<StocktakeLineView[]>
    // Correct an earlier round: writes a new round linked to it and posts the
    // difference as ADJUST movements. Never edits the original.
    amendSession(payload: {
      sessionId: number
      note: string
      lines: { lineId: number; countedQty: number }[]
    }): Promise<{ sessionId: number; changed: number }>
  }
  exchange: {
    exportCatalog(): Promise<{ canceled: boolean; path?: string }>
    pickBatch(): Promise<{ canceled: boolean; preview?: BillBatchPreview }>
    apply(filePath: string): Promise<{ imported: number; skipped: number; created: number }>
    history(): Promise<BillImportView[]>
  }
  catalog: {
    pickFile(): Promise<{ canceled: boolean; preview?: CatalogPreview }>
    apply(payload: { filePath: string; withStock: boolean; locationId: number }): Promise<{
      added: number
      skipped: number
      stockRows: number
    }>
    history(): Promise<CatalogImportView[]>
  }
  print: {
    listPrinters(): Promise<PrinterInfo[]>
    run(opts: {
      deviceName?: string
      copies?: number
      landscape?: boolean
      pageCount?: number
      pageSize?: 'A4' | { widthIn: number; heightIn: number }
      // Optional on purpose — 'none' means borderless, which A4 printers refuse.
      margins?: { marginType: 'default' | 'none' | 'printableArea' | 'custom' }
    }): Promise<{ ok: boolean; canceled?: boolean }>
    // Renders the PDF in-process and writes it via a save dialog. Used instead
    // of run() whenever the chosen "printer" is a PDF writer.
    toPdf(opts: {
      landscape?: boolean
      defaultFileName?: string
    }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string }>
  }
  zones: {
    list(): Promise<ZoneView[]>
    products(zoneId: number): Promise<ZoneProductView[]>
    search(query: string): Promise<ZoneSearchHit[]>
    assign(payload: { productId: number; zoneId: number }): Promise<{ ok: boolean }>
    // Bulk add/remove for a whole selection at once.
    assignMany(payload: {
      productIds: number[]
      zoneId: number
      mode?: 'add' | 'remove'
    }): Promise<{ changed: number; skipped: number }>
    unassign(payload: { productId: number; zoneId: number }): Promise<{ ok: boolean }>
    setNote(payload: { zoneId: number; note: string }): Promise<{ ok: boolean }>
  }
  orders: {
    nextNumber(bookType: string): Promise<string>
    reserveNumbers(payload: { bookType: string; startNumber?: string; count: number }): Promise<{ numbers: string[] }>
    save(payload: OrderPayload): Promise<{ id: number; docNumber: string }>
    list(): Promise<OrderDocView[]>
    get(id: number): Promise<{ doc: OrderDocView; lines: OrderLineView[] }>
  }
  sales: {
    nextNumbers(): Promise<BookNextNumber[]>
    list(filter: SaleFilter): Promise<SaleView[]>
    get(id: number): Promise<{ sale: SaleView; lines: SaleLineView[]; sheets: SaleSheetView[] }>
    // stock: null = this bill is not part of stock cutting
    save(payload: SalePayload): Promise<{ id: number; docNumber: string; stock: SaleStockResult | null }>
    void(payload: { id: number; reason: string }): Promise<SaleStockResult | null>
    restore(id: number): Promise<SaleStockResult | null>
    moveDate(payload: { ids: number[]; date: string }): Promise<{ moved: number; closedDays: string[] }>
    transfers(filter: SaleFilter): Promise<SaleView[]>
    setTransferStatus(payload: { ids: number[]; status: TransferStatus; note: string }): Promise<{ changed: number }>
    day(date: string): Promise<DaySummary>
    saveClose(payload: CashClosePayload): Promise<CashCloseView>
    ownerCheck(payload: { date: string; checked: boolean; note: string }): Promise<void>
    years(): Promise<number[]>
    monthly(year: number): Promise<MonthlyRow[]>
    daily(payload: { year: number; month: number }): Promise<DailyRow[]>
    topProducts(payload: { dateFrom: string; dateTo: string; limit?: number }): Promise<ProductSalesRow[]>
    productTrend(payload: { year: number; key: string }): Promise<ProductTrendRow[]>
  }
  saleStock: {
    get(): Promise<SaleStockSettings>
    set(payload: { enabled: boolean; locationId: number; from: string }): Promise<SaleStockSettings>
  }
  expenses: {
    day(date: string): Promise<ExpenseDay>
    save(payload: ExpensePayload): Promise<ExpenseView>
    void(payload: { id: number; reason: string }): Promise<void>
    restore(id: number): Promise<void>
    payees(category: ExpenseCategory): Promise<string[]>
    advances(payload: { year: number; month?: number | null }): Promise<AdvanceReport>
    advanceYears(): Promise<number[]>
  }
  names: {
    pending(filter: NameFilter): Promise<NamePage>
    apply(payload: NameApplyPayload): Promise<{ lines: number; name: string }>
    skip(payload: { names: string[]; skipped: boolean }): Promise<void>
    items(): Promise<NamedItem[]>
    renameItem(payload: { id: number; name: string }): Promise<{ lines: number }>
    updateItem(payload: { id: number; unitName: string; unitPrice: number }): Promise<void>
    undo(payload: { saleItemId?: number; productId?: number }): Promise<{ lines: number }>
    searchIndex(): Promise<ItemSearchIndex>
  }
  customers: {
    list(): Promise<CustomerEntry[]>
    phoneFixes(): Promise<PhoneFix[]>
    applyPhoneFixes(payload: PhoneFixPayload): Promise<{ bills: number }>
  }
}

// ---------------------------------------------------------------------------
// Customers on bills (v1.6.17) — built from past bills, there is no table
// ---------------------------------------------------------------------------

export interface CustomerEntry {
  name: string
  phone: string // digits only, '' when never given
  contact: string // latest address typed for this customer
  uses: number // bills
  lastDate: string
}

// A bill whose name / address box holds a phone number, and the proposed split.
export interface PhoneFix {
  id: number
  docNumber: string
  docDate: string
  oldName: string
  oldContact: string
  name: string
  phone: string // digits only
  contact: string
}

export interface PhoneFixPayload {
  fixes: { id: number; name: string; phone: string; contact: string }[]
}

// ---------------------------------------------------------------------------
// จัดระเบียบชื่อสินค้าในบิล (v1.6.16) — typed bill lines -> one agreed name
// ---------------------------------------------------------------------------

export interface NameFilter {
  search?: string
  showSkipped?: boolean
  offset?: number
  limit?: number
}

// One way a name was typed on bills (exact text, trimmed).
export interface NameSpelling {
  name: string
  lines: number
  // true = same as the group's main spelling apart from spaces / quotes /
  // common misspellings; false = only LOOKS alike (could be another item).
  same: boolean
}

export interface NameSuggestion {
  kind: 'product' | 'saleItem'
  id: number
  name: string
  barcode: string | null
  score: number // 0..1
  // The WHOLE name is nearly identical (not just the typed words found inside a
  // longer name) — the only case the page pre-selects for the user.
  sure: boolean
}

export interface NameGroup {
  key: string
  name: string // most-used spelling
  lines: number // bill lines over every spelling
  bills: number
  spellings: NameSpelling[]
  units: string // 'ถุง, ตัก'
  commonUnit: string
  lastPrice: number // latest price charged in commonUnit
  priceLow: number
  priceHigh: number
  lastSold: string | null
  skipped: boolean
  suggestions: NameSuggestion[]
}

export interface NamePage {
  groups: NameGroup[]
  total: number // groups matching the filter
  pendingNames: number // distinct typed names still unsorted (whole database)
  pendingLines: number
  doneLines: number // lines already tidied by this page
}

export type NameTarget =
  | { type: 'product'; productId: number }
  | { type: 'saleItem'; saleItemId: number }
  | { type: 'new'; name: string; unitName: string; unitPrice: number }

export interface NameApplyPayload {
  names: string[] // exact typed spellings to tidy
  target: NameTarget
}

// An agreed name: either a "sale item" (sold but not stock-counted) or a
// stock product that typed spellings were pointed at.
export interface NamedItem {
  kind: 'saleItem' | 'product'
  id: number
  name: string
  barcode: string | null
  unitName: string
  unitPrice: number
  lines: number // bill lines carrying it
  tidied: number // of those, lines whose text was changed by the clean-up (can be undone)
  lastSold: string | null
  aliases: string[] // other spellings that now lead here
}

export interface ItemSearchIndex {
  saleItems: { id: number; name: string; unitName: string; unitPrice: number; aliases: string[]; uses: number }[]
  productUses: Record<number, number> // product id -> bill lines, for ranking
  productAliases: Record<number, string[]> // spellings pointed at a stock product
}

// ---------------------------------------------------------------------------
// รายจ่ายประจำวัน (v1.6.15) — money paid out during the day (cash_expenses)
// ---------------------------------------------------------------------------

export type ExpenseCategory = 'FUEL' | 'STOCK' | 'ADVANCE' | 'OTHER'
export type ExpensePayMethod = 'CASH' | 'CHEQUE'

export interface ExpensePayload {
  id?: number
  date: string // YYYY-MM-DD
  category: ExpenseCategory
  payMethod: ExpensePayMethod // FUEL and ADVANCE are always CASH (the server forces it)
  amount: number
  payee: string // supplier / employee / who was paid — required for STOCK and ADVANCE
  chequeNo: string // CHEQUE only
  note: string
}

export interface ExpenseView {
  id: number
  date: string
  category: ExpenseCategory
  payMethod: ExpensePayMethod
  amount: number
  payee: string | null
  chequeNo: string | null
  note: string | null
  voided: boolean
  voidReason: string | null
  createdAt: string
  createdBy: string | null
  updatedAt: string | null
  updatedBy: string | null
}

export interface ExpenseDay {
  date: string
  locked: boolean // owner has checked the day — expenses are read-only
  lines: ExpenseView[] // voided included
  count: number // live lines
  cashTotal: number // out of the drawer
  chequeTotal: number // paid by cheque (not drawer money)
  byCategory: { category: ExpenseCategory; cash: number; cheque: number }[]
}

export interface AdvanceRow {
  payee: string
  count: number
  total: number
  lastDate: string
  months: number[] // 12 entries, baht per month
}

export interface AdvanceReport {
  year: number
  month: number | null // null = whole year
  rows: AdvanceRow[] // biggest total first
  lines: ExpenseView[] // newest first
  total: number
}

// ---------------------------------------------------------------------------
// ขายหน้าร้าน / POS (v1.6.0) — a sale is a keyed-in order ticket (order_docs)
// ---------------------------------------------------------------------------

// MIXED = part cash, part transfer on the same ticket (common at the counter).
export type SalePayMethod = 'CASH' | 'TRANSFER' | 'MIXED' | 'CREDIT'
// PENDING = not yet seen in the bank statement.
export type TransferStatus = 'PENDING' | 'VERIFIED' | 'NOT_FOUND'

export interface BookNextNumber {
  book: string // 'A'
  next: string // next number not yet keyed, e.g. 'A69-0013'
  lastKeyed: string | null
  lastPrinted: string | null // highest number handed out on printed blank forms
}

export interface SaleLinePayload {
  productId: number | null // null = free text, not in the catalogue
  description: string
  qty: number
  unitName: string
  unitPrice: number
  // Set when the line total was changed by hand (e.g. 25.50 rounded to 26 on a
  // weighed item). null/undefined = qty x unitPrice.
  amount?: number | null
  note?: string
  // Goods the customer brought back, valued by the shop and taken off the
  // bill. qty / unitPrice / amount stay POSITIVE here; the server stores the
  // line with negative qty and amount so every report nets it out.
  isReturn?: boolean
  sheet?: number // which paper ticket of the bill (1 = the bill's own number)
}

// Tickets 2..n of a bill that ran over more than one paper ticket.
export interface SaleSheetPayload {
  docNumber: string // '' = a ticket with no printed number
}

export interface SalePayload {
  id?: number // set = edit an existing bill
  docNumber: string // ignored when noTicket — the system numbers those itself
  // Sold without a printed, numbered ticket. Gets its own N69-0001 series and
  // is left out of the A-D missing-number check.
  noTicket?: boolean
  docDate: string
  docTime: string
  customerName: string
  customerPhone?: string // any format; stored as digits only (v1.6.17)
  customerContact: string // address (was "โทร / ที่อยู่" before v1.6.17)
  paymentMethod: SalePayMethod
  cashReceived: number | null
  transferAmount: number | null // only read for MIXED; TRANSFER = the whole bill
  transferRef: string
  transferTime?: string // 'HH:MM' on the slip; kept only when the bill has a transfer
  transferPhone?: string // PromptPay / sender's phone number (v1.6.9)
  transferName?: string // sender's name on the slip (v1.6.9)
  deliveryFee: number
  discount?: number // knocked off the whole bill (e.g. the odd 1 baht)
  note: string
  lines: SaleLinePayload[]
  sheets?: SaleSheetPayload[] // tickets 2..n, in order (v1.6.7)
}

export interface SaleView {
  id: number
  docNumber: string
  noTicket: boolean // no printed ticket behind this bill (N-series number)
  sheetCount: number // paper tickets the bill ran over (1 = a normal bill)
  sheetNumbers: string | null // numbers of tickets 2..n, ', '-joined (no-number tickets left out)
  bookType: string | null
  docDate: string // falls back to the save date for old tickets without one
  docTime: string | null
  customerName: string | null
  customerPhone: string | null // digits only, "/"-joined — show with formatPhone()
  customerContact: string | null
  paymentMethod: string | null // null/'' on tickets filled from the old order page
  cashReceived: number | null
  cashChange: number | null
  cashAmount: number // cash part of the bill
  transferAmount: number // transfer part of the bill
  creditAmount: number // not paid yet
  transferRef: string | null
  transferTime: string | null // 'HH:MM' on the transfer slip
  transferPhone: string | null
  transferName: string | null
  transferStatus: TransferStatus | null // null = bill has no transfer
  transferVerifiedAt: string | null
  transferVerifiedBy: string | null
  transferNote: string | null
  subtotal: number
  deliveryFee: number
  discount: number
  grandTotal: number
  note: string | null
  voided: boolean
  voidReason: string | null
  lineCount: number
  stockFrom: string | null // null = bill is not part of stock cutting
  stockLocation: string | null
  stockLineCount: number // lines matched to a product and unit
  createdAt: string
  createdBy: string | null
  updatedAt: string | null
}

// ตัดสต๊อกจากบิลขาย — see src/main/ipc/saleStock.ts
export interface SaleStockSettings {
  enabled: boolean
  locationId: number // where goods leave from
  locationName: string
  from: string | null // first sale day that cuts (YYYY-MM-DD)
}

export type LineStockStatus =
  | 'CUT' // in the ledger
  | 'COUNTED' // sold before a stocktake of this product — the count already has it
  | 'TYPED' // typed name / ชื่อขาย, no product behind it
  | 'UNIT' // the unit is not one of the product's units
  | 'LINKED_LATER' // given a product by the name clean-up after the bill was saved
  | 'BEFORE' // sold before the day cutting starts

export interface SaleStockResult {
  moves: number // ledger rows written by this change
  lines: LineStockStatus[] // empty on a voided bill
  negative: string[] // products this change left below zero at the location
}

export interface SaleLineView {
  lineNo: number
  productId: number | null
  description: string
  qty: number | null
  unitName: string | null
  unitPrice: number | null
  amount: number | null // negative on a return line
  note: string | null
  isReturn: boolean
  sheet: number
  stock: LineStockStatus | null // null = the bill does not cut stock
}

export interface SaleSheetView {
  sheetNo: number // 2..n
  docNumber: string | null
}

export interface SaleFilter {
  dateFrom?: string
  dateTo?: string
  transferStatus?: TransferStatus | 'ALL'
  includeVoided?: boolean
  search?: string
  limit?: number
}

// Banknote/coin face value -> how many were counted.
export type CashCounts = Record<string, number>

export interface CashClosePayload {
  date: string
  openingFloat: number // เงินทอนตั้งต้น
  cashInOther: number // เงินเข้าอื่นๆ เช่น ลูกค้าเครดิตมาชำระ
  cashOut: number // จ่ายออกจากลิ้นชัก
  adjustNote: string
  counts: CashCounts
  coinsOther: number // เศษสตางค์ / อื่นๆ (บาท)
  note: string
}

export interface CashCloseView extends CashClosePayload {
  id: number
  countedTotal: number
  billCount: number
  grandTotal: number
  cashTotal: number
  transferTotal: number
  creditTotal: number
  expectedCash: number
  difference: number // counted − expected: + = เกิน, − = ขาด
  closedBy: string | null
  closedAt: string
  ownerCheckedBy: string | null
  ownerCheckedAt: string | null
  ownerNote: string | null
}

export interface DaySummary {
  date: string
  billCount: number // excludes voided
  voidCount: number
  noTicketCount: number // live bills sold without a printed ticket
  grandTotal: number
  cashTotal: number
  transferTotal: number
  transferVerified: number
  transferPending: number
  transferNotFound: number
  creditTotal: number
  unspecifiedTotal: number // old tickets with no payment method
  deliveryFeeTotal: number
  sales: SaleView[] // every ticket of the day, voided included
  gaps: { book: string; numbers: string[]; more: number }[]
  close: CashCloseView | null
  closeStale: boolean // bills (or expenses) changed after the cash-up was saved
  expenseCount: number // live lines on หน้ารายจ่ายประจำวัน for this day
  expenseItemised: boolean // the day has CASH expense lines: expenseCash replaces the typed "เงินใช้ระหว่างวัน"
  expenseCash: number // cash total of those lines
  expenseCheque: number // paid by cheque: shown for information, never subtracted
  expenseSummary: string // "น้ำมันรถ 500.00 · จ่ายค่าสินค้า 2,000.00"
  expenseStale: boolean // the saved cash-up subtracted a different expense total
  locked: boolean // owner has checked the day — bills are read-only
}

export interface MonthlyRow {
  month: number // 1-12
  billCount: number
  grandTotal: number
  cashTotal: number
  transferTotal: number
  creditTotal: number
}

// One day of a month (v1.6.8) — the calendar on the sales report.
export interface DailyRow {
  date: string // YYYY-MM-DD
  billCount: number
  grandTotal: number
  cashTotal: number
  transferTotal: number
  creditTotal: number
}

export interface ProductSalesRow {
  key: string // 'p:<id>' for catalogue items, 't:<text>' for free text
  productId: number | null
  barcode: string | null
  description: string
  billCount: number
  amount: number
  qtyByUnit: { unit: string; qty: number }[]
}

export interface ProductTrendRow {
  month: number
  billCount: number
  amount: number
  qtyByUnit: { unit: string; qty: number }[]
}

// ---------------------------------------------------------------------------
// Order tickets (ใบสั่งสินค้า)
// ---------------------------------------------------------------------------

export type DeliveryMethod = 'DELIVER' | 'PICKUP' | ''
export type PaymentMethod = 'CASH' | 'TRANSFER' | 'CREDIT' | ''

export interface OrderLinePayload {
  productId: number | null
  description: string
  locationName: string
  qty: number | null
  unitName: string
  unitPrice: number | null
  amount: number | null
}

export interface OrderPayload {
  docNumber: string
  bookType: string
  docDate: string
  docTime: string
  customerCode: string
  customerName: string
  customerContact: string
  deliveryMethod: DeliveryMethod
  vehiclePlate: string
  paymentMethod: PaymentMethod
  cashReceived: number | null
  cashChange: number | null
  transferAmount: number | null
  transferRef: string
  note: string
  subtotal: number
  deliveryFee: number
  grandTotal: number
  lines: OrderLinePayload[]
}

export interface OrderDocView {
  id: number
  docNumber: string
  bookType: string | null
  docDate: string | null
  docTime: string | null
  customerCode: string | null
  customerName: string | null
  customerContact: string | null
  deliveryMethod: string | null
  vehiclePlate: string | null
  paymentMethod: string | null
  cashReceived: number | null
  cashChange: number | null
  transferAmount: number | null
  transferRef: string | null
  note: string | null
  subtotal: number
  deliveryFee: number
  grandTotal: number
  createdAt: string
  userName: string | null
  lineCount: number
  voided?: number // 1 = cancelled on the sales page (v1.6.0)
}

export interface OrderLineView {
  lineNo: number
  productId: number | null
  description: string
  locationName: string | null
  qty: number | null
  unitName: string | null
  unitPrice: number | null
  amount: number | null
}
