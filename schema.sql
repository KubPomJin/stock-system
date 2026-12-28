-- ============================================================================
-- STOCKKEEP — CURRENT DATABASE STRUCTURE (SQLite)
-- ============================================================================
-- This is the COMPLETE, up-to-date schema of the running StockKeep app as of
-- v1.1.3 — the original design schema PLUS every table added later through
-- migrations (see src/main/database.ts runMigrations()).
--
-- Use this file as the reference when building a NEW program that relates to
-- StockKeep's data. The live database file is at:
--     %APPDATA%\stockkeep\stockkeep.db   (Windows)
--
-- Notes for a related program:
--   * Enable foreign keys on every connection:  PRAGMA foreign_keys = ON;
--   * The DB runs in WAL mode. If you open it read-only from another process
--     while StockKeep is running, that is safe. Do NOT have two processes
--     WRITE to it at once (SQLite is single-writer) — prefer read-only access,
--     or coordinate writes.
--   * Stock is a LEDGER: never store a running total. Current stock is always
--     SUM(stock_movements.qty_change) per product per location. All quantities
--     are in the product's BASE unit.
--   * Prices/cost visibility is enforced in the app layer by role, not in SQL.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- Lookup tables
-- ----------------------------------------------------------------------------

CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE units (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE          -- 'ชิ้น', 'กล่อง', 'พาเลท', 'ม้วน', ...
);

CREATE TABLE suppliers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    contact_info TEXT,
    credit_days INTEGER DEFAULT 0
);

-- Where stock physically sits. A real table (not an enum) so adding a branch
-- later is just an INSERT.
CREATE TABLE locations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE          -- 'คลังสินค้า', 'หน้าร้าน'
);

-- ----------------------------------------------------------------------------
-- Product master
-- ----------------------------------------------------------------------------

CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    barcode TEXT NOT NULL UNIQUE,
    -- 1 = created from a BillKeep import and still carries a temporary
    -- 'TMP-xxxxxx' code; clears automatically when a real barcode is saved.
    barcode_pending INTEGER NOT NULL DEFAULT 0 CHECK (barcode_pending IN (0,1)),
    sub_barcode TEXT,
    description TEXT NOT NULL,
    short_name TEXT,
    category_id INTEGER REFERENCES categories(id),
    -- min/max are in BASE units, comparable directly to movement totals.
    min_stock REAL DEFAULT 0,
    max_stock REAL DEFAULT 0,
    latest_cost REAL DEFAULT 0,        -- cost per BASE unit (visible to role level >= 2 only)
    vat_type TEXT NOT NULL DEFAULT 'NONE' CHECK (vat_type IN ('INC','EXC','NONE')),
    discontinued INTEGER NOT NULL DEFAULT 0 CHECK (discontinued IN (0,1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_description ON products(description);

-- Per-product unit hierarchy, largest -> smallest. Exactly one row has
-- is_base_unit = 1 with qty_per_base = 1. qty_per_base = how many BASE units
-- one of THIS unit equals (box = 24, pallet = 480, ...).
CREATE TABLE product_units (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    unit_id INTEGER NOT NULL REFERENCES units(id),
    qty_per_base REAL NOT NULL CHECK (qty_per_base > 0),
    sort_order INTEGER NOT NULL,       -- 0 = largest unit, increasing = smaller
    is_base_unit INTEGER NOT NULL DEFAULT 0 CHECK (is_base_unit IN (0,1)),
    UNIQUE(product_id, unit_id)
);

CREATE INDEX idx_product_units_product ON product_units(product_id, sort_order);

-- ----------------------------------------------------------------------------
-- Stock ledger — the heart of the system. Every change is one row, in BASE
-- units, tied to a location. Current stock = SUM(qty_change). Never UPDATE a
-- running total.
-- ----------------------------------------------------------------------------

CREATE TABLE stock_movements (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    location_id INTEGER NOT NULL REFERENCES locations(id),
    movement_type TEXT NOT NULL CHECK (
        movement_type IN ('OPENING','RECEIVE','ADJUST','ISSUE','TRANSFER_IN','TRANSFER_OUT')
    ),
    qty_change REAL NOT NULL,          -- BASE units; positive = in, negative = out
    unit_cost REAL,                    -- cost per BASE unit at time of movement
    reference_type TEXT,               -- 'stock_receiving', 'transfer', 'stocktake', 'manual', 'bill', 'sale'
    reference_id INTEGER,              -- links to the source doc / TRANSFER pair / stocktake session / bill_imports row / order_docs row ('sale')
    note TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER REFERENCES users(id)   -- who performed it
);

CREATE INDEX idx_movements_product_location ON stock_movements(product_id, location_id);

-- ----------------------------------------------------------------------------
-- Stock receiving (goods-in documents)
-- ----------------------------------------------------------------------------

CREATE TABLE stock_receiving (
    id INTEGER PRIMARY KEY,
    doc_number TEXT NOT NULL UNIQUE,   -- 'REC-YYYYMMDD-NNNN'
    doc_date TEXT NOT NULL,
    supplier_id INTEGER REFERENCES suppliers(id),
    location_id INTEGER NOT NULL REFERENCES locations(id),
    notes TEXT,
    subtotal REAL NOT NULL DEFAULT 0,
    discount_total REAL NOT NULL DEFAULT 0,
    vat_amount REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','POSTED')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER REFERENCES users(id)
);

-- Entered in whatever unit the supplier invoices in. qty_base is the converted
-- BASE amount, snapshotted so historical docs stay accurate if qty_per_base is
-- edited later.
CREATE TABLE stock_receiving_lines (
    id INTEGER PRIMARY KEY,
    receiving_id INTEGER NOT NULL REFERENCES stock_receiving(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    unit_id INTEGER NOT NULL REFERENCES units(id),
    qty REAL NOT NULL,                 -- qty in the line's unit (e.g. 5 boxes)
    qty_base REAL NOT NULL,            -- snapshot: qty * qty_per_base
    unit_cost REAL NOT NULL,           -- cost per the line's unit
    discount_pct REAL NOT NULL DEFAULT 0,
    discount_amt REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL
);

-- ----------------------------------------------------------------------------
-- Stocktake (physical count rounds)  [added via migration]
-- ----------------------------------------------------------------------------
-- Each save = one count round = one stocktake_sessions row, holding the FULL
-- snapshot of what was counted (every line, matched or not) in stocktake_lines.
-- Two times are kept: (count_date + count_time) = when the person physically
-- counted; created_at = when it was entered into the system.
-- Rows with a difference also post an ADJUST stock_movements row that links
-- back via reference_type='stocktake', reference_id = session id.

CREATE TABLE stocktake_sessions (
    id INTEGER PRIMARY KEY,
    doc_number TEXT UNIQUE,            -- 'STK-YYYYMMDD-NNNN', or NULL for quick-adjust rounds
    count_date TEXT,                  -- date the person counted (from the paper)
    count_time TEXT,                  -- time the person counted ('HH:MM')
    location_id INTEGER NOT NULL REFERENCES locations(id),
    category TEXT,                    -- category filter used for the round (or NULL = all)
    note TEXT,
    counted_count INTEGER NOT NULL DEFAULT 0,   -- number of items counted in the round
    adjusted_count INTEGER NOT NULL DEFAULT 0,  -- number that differed (posted ADJUST)
    is_quick INTEGER NOT NULL DEFAULT 0,        -- 1 = quick adjust (no serial, no print)
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP   -- system entry time
);

-- One row per counted item in a round — the full snapshot, matched or not.
CREATE TABLE stocktake_lines (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES stocktake_sessions(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    system_qty REAL NOT NULL,         -- BASE units in system at count time
    counted_qty REAL NOT NULL,        -- BASE units counted
    diff REAL NOT NULL,               -- counted_qty - system_qty
    note TEXT
);

-- ----------------------------------------------------------------------------
-- BillKeep exchange (bill program import log)  [added via migration, v1.2.0]
-- ----------------------------------------------------------------------------
-- One row per daily-close .json file imported from BillKeep (the front-of-store
-- bill program). batch_id is UNIQUE so the same file can never be applied twice
-- and double-deduct stock. Every sale posted from that file is an ISSUE row in
-- stock_movements with reference_type='bill', reference_id = this row's id.

CREATE TABLE bill_imports (
    id INTEGER PRIMARY KEY,
    batch_id TEXT NOT NULL UNIQUE,     -- รหัสชุดข้อมูลจาก BillKeep
    close_date TEXT,                   -- วันที่ปิดการขายของไฟล์นั้น
    file_path TEXT,
    issue_count INTEGER NOT NULL DEFAULT 0,        -- จำนวนบรรทัดที่ตัดสต๊อกสำเร็จ
    new_product_count INTEGER NOT NULL DEFAULT 0,  -- สินค้าใหม่ที่สร้างจากไฟล์นี้
    skipped_count INTEGER NOT NULL DEFAULT 0,      -- จับคู่สินค้า/สถานที่ไม่ได้ จึงข้าม
    total_qty REAL NOT NULL DEFAULT 0,             -- จำนวนรวม (หน่วยฐาน)
    note TEXT,
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    imported_by INTEGER REFERENCES users(id)
);

-- ----------------------------------------------------------------------------
-- Roles & users
-- ----------------------------------------------------------------------------
-- Access is a level comparison: "user.role_level >= X.min_role_level".

CREATE TABLE roles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,          -- 'staff', 'stock_manager', 'admin'
    level INTEGER NOT NULL UNIQUE       -- 1, 2, 3 (higher = more access)
);

CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,        -- bcrypt hash (bcryptjs) — never plain text
    display_name TEXT NOT NULL,
    role_id INTEGER NOT NULL REFERENCES roles(id),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ----------------------------------------------------------------------------
-- Price tiers (multi-level pricing tied to role visibility)
-- ----------------------------------------------------------------------------

CREATE TABLE price_tiers (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,          -- 'RETAIL', 'TRADESMAN', 'WHOLESALE'
    name TEXT NOT NULL,                 -- 'ราคาขายหน้าร้าน', 'ราคาช่าง', 'ราคาส่ง'
    min_role_level INTEGER NOT NULL DEFAULT 1,   -- lowest roles.level allowed to view
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE product_prices (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    price_tier_id INTEGER NOT NULL REFERENCES price_tiers(id),
    price REAL NOT NULL,               -- per BASE unit
    UNIQUE(product_id, price_tier_id)
);
CREATE INDEX idx_product_prices_product ON product_prices(product_id);

-- ----------------------------------------------------------------------------
-- Views
-- ----------------------------------------------------------------------------

-- Stock on hand per product PER LOCATION (base units).
CREATE VIEW current_stock AS
SELECT
    p.id            AS product_id,
    p.barcode,
    p.description,
    l.id            AS location_id,
    l.name          AS location_name,
    COALESCE(SUM(m.qty_change), 0) AS qty_on_hand_base
FROM products p
CROSS JOIN locations l
LEFT JOIN stock_movements m ON m.product_id = p.id AND m.location_id = l.id
GROUP BY p.id, l.id;

-- Products whose total across all locations is below min_stock.
CREATE VIEW low_stock_alert AS
SELECT
    p.id AS product_id, p.barcode, p.description, p.min_stock,
    COALESCE(SUM(m.qty_change), 0) AS qty_on_hand_base
FROM products p
LEFT JOIN stock_movements m ON m.product_id = p.id
GROUP BY p.id
HAVING qty_on_hand_base < p.min_stock;

-- ----------------------------------------------------------------------------
-- Order tickets (ใบสั่งสินค้า) + front-counter sales  [added via migration]
-- ----------------------------------------------------------------------------
-- order_docs was added in v1.3.0 for printing the paper order form. Since
-- v1.6.0 every keyed-in SALE is also an order_docs row: the number printed on
-- the hand-written ticket (A69-0012) is the key between paper and system.
-- Sales are MONEY ONLY — they never post stock_movements (owner's decision).
-- Cash / transfer / credit amounts are derived in SQL from payment_method +
-- grand_total (see src/main/ipc/sales.ts), not stored.

CREATE TABLE order_docs (
    id INTEGER PRIMARY KEY,
    doc_number TEXT NOT NULL UNIQUE,   -- 'A69-0012' (book letter + BE year + running no.)
    book_type TEXT,                    -- 'A' | 'B' | 'C' | 'D'
    doc_date TEXT,                     -- date on the ticket (YYYY-MM-DD) = the sales day
    doc_time TEXT,                     -- 'HH:MM'
    customer_code TEXT,
    customer_name TEXT,
    customer_contact TEXT,             -- ที่อยู่ (ก่อน v1.6.17 เป็น "ที่อยู่ / โทร")
    customer_phone TEXT,               -- v1.6.17: เบอร์โทรลูกค้า เก็บแต่ตัวเลข สองเบอร์คั่นด้วย "/"
    delivery_method TEXT,              -- 'DELIVER' | 'PICKUP'
    vehicle_plate TEXT,
    payment_method TEXT,               -- 'CASH' | 'TRANSFER' | 'MIXED' | 'CREDIT' (MIXED since v1.6.0)
    cash_received REAL,
    cash_change REAL,
    transfer_amount REAL,              -- MIXED: the transferred part; TRANSFER: the whole bill
    transfer_ref TEXT,                 -- account / reference written on the ticket
    note TEXT,
    subtotal REAL NOT NULL DEFAULT 0,
    delivery_fee REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL DEFAULT 0,  -- subtotal + delivery_fee - discount
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER REFERENCES users(id),
    -- v1.6.0: bank-statement check. NULL on a bill that has a transfer = PENDING.
    transfer_status TEXT,              -- 'PENDING' | 'VERIFIED' | 'NOT_FOUND'
    transfer_verified_at TEXT,
    transfer_verified_by INTEGER REFERENCES users(id),
    transfer_note TEXT,
    -- v1.6.0: a voided ticket stays on record (the paper still has to be accounted for)
    voided INTEGER NOT NULL DEFAULT 0,
    void_reason TEXT,
    voided_at TEXT,
    voided_by INTEGER REFERENCES users(id),
    updated_at TEXT,
    updated_by INTEGER REFERENCES users(id),
    -- v1.6.1: 1 = sold WITHOUT a printed, numbered ticket. The system numbers
    -- these itself in their own series (N69-0001); they never touch the A-D
    -- counters and are left out of the missing-number check.
    no_ticket INTEGER NOT NULL DEFAULT 0,
    -- v1.6.3: knocked off the whole bill (e.g. the odd 1 baht)
    discount REAL NOT NULL DEFAULT 0,
    -- v1.6.6: 'HH:MM' on the transfer slip (only on bills with a transfer)
    transfer_time TEXT,
    -- v1.6.9: who sent it — PromptPay phone (digits only) and name on the slip
    transfer_phone TEXT,
    transfer_name TEXT,
    -- ตัดสต๊อกจากบิลขาย (option, off by default): set when the bill is CREATED while
    -- the option is on. NULL = this bill never moves stock.
    stock_from TEXT,                   -- start day of cutting (YYYY-MM-DD); earlier doc_date = no cut
    stock_location_id INTEGER REFERENCES locations(id)
);
CREATE INDEX idx_order_docs_date ON order_docs(doc_date);

-- Lines mirror the paper columns. product_id is NULL for free-text items.
CREATE TABLE order_doc_lines (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES order_docs(id),
    line_no INTEGER NOT NULL,
    product_id INTEGER REFERENCES products(id),
    description TEXT NOT NULL,
    location_name TEXT,
    qty REAL,
    unit_name TEXT,                    -- the unit it was SOLD in (not converted to base)
    unit_price REAL,
    amount REAL,                       -- the line's real total; may differ from qty x unit_price
                                       -- when rounded by hand (v1.6.3: weighed goods 25.50 -> 26)
    note TEXT,                         -- v1.6.3: per-line note
    -- v1.6.4: 1 = goods brought back, valued and taken off the bill.
    -- Stored with NEGATIVE qty and amount so report SUMs net them out.
    is_return INTEGER NOT NULL DEFAULT 0,
    -- base units per sold unit when the line was saved; NULL = the line does not cut stock
    stock_per_unit REAL
);
CREATE INDEX idx_order_doc_lines_order ON order_doc_lines(order_id);

-- v1.6.7: a sale written over several paper tickets (8 lines per ticket, total
-- carried forward). Ticket 1 is order_docs.doc_number; tickets 2..n are here.
-- doc_number NULL = a ticket without a printed number. Ticket numbers must be
-- unique across order_docs AND this table (numberInUse() in orders.ts).
-- order_doc_lines.sheet_no INTEGER NOT NULL DEFAULT 1 says which ticket a line is on.
CREATE TABLE order_doc_sheets (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES order_docs(id),
    sheet_no INTEGER NOT NULL,
    doc_number TEXT UNIQUE,
    book_type TEXT,
    UNIQUE (order_id, sheet_no)
);
CREATE INDEX idx_order_doc_sheets_order ON order_doc_sheets(order_id);

-- Last number handed out per book per BE year: key 'A-69' -> counter 12.
CREATE TABLE order_counters (
    key TEXT PRIMARY KEY,
    counter INTEGER NOT NULL DEFAULT 0
);

-- One daily cash-up per date (v1.6.0). The day's totals are a SNAPSHOT taken
-- at save time, so a bill changed afterwards shows up as a mismatch.
-- owner_checked_at set = the owner signed the day off and its bills are locked.
CREATE TABLE cash_closes (
    id INTEGER PRIMARY KEY,
    close_date TEXT NOT NULL UNIQUE,
    opening_float REAL NOT NULL DEFAULT 0,   -- เงินทอนตั้งต้น
    cash_in_other REAL NOT NULL DEFAULT 0,   -- เงินเข้าอื่นๆ
    cash_out REAL NOT NULL DEFAULT 0,        -- จ่ายออกจากลิ้นชัก
    adjust_note TEXT,
    counts_json TEXT,                        -- {"1000":3,"500":2,...} banknotes/coins counted
    coins_other REAL NOT NULL DEFAULT 0,     -- เศษสตางค์ / อื่นๆ (baht)
    counted_total REAL NOT NULL DEFAULT 0,
    bill_count INTEGER NOT NULL DEFAULT 0,   -- snapshot
    grand_total REAL NOT NULL DEFAULT 0,     -- snapshot
    cash_total REAL NOT NULL DEFAULT 0,      -- snapshot
    transfer_total REAL NOT NULL DEFAULT 0,  -- snapshot
    credit_total REAL NOT NULL DEFAULT 0,    -- snapshot
    expected_cash REAL NOT NULL DEFAULT 0,   -- float + cash sales + in - out
    difference REAL NOT NULL DEFAULT 0,      -- counted - expected (+ over / - short)
    note TEXT,
    closed_by INTEGER REFERENCES users(id),
    closed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    owner_checked_by INTEGER REFERENCES users(id),
    owner_checked_at TEXT,
    owner_note TEXT
);

-- รายจ่ายประจำวัน (v1.6.15): เงินที่จ่ายออกระหว่างวัน
-- CASH = ออกจากลิ้นชัก (ผลรวมของวัน = cash_closes.cash_out) · CHEQUE = บันทึกไว้เฉยๆ ไม่หักลิ้นชัก
-- ไม่ลบแถว ใช้ voided · ไม่ผูกกับสต๊อก
CREATE TABLE cash_expenses (
    id INTEGER PRIMARY KEY,
    expense_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('FUEL', 'STOCK', 'ADVANCE', 'OTHER')),
                                             -- น้ำมันรถ / จ่ายค่าสินค้า / พนักงานเบิกล่วงหน้า / อื่นๆ
    pay_method TEXT NOT NULL DEFAULT 'CASH' CHECK (pay_method IN ('CASH', 'CHEQUE')),
    amount REAL NOT NULL CHECK (amount > 0),
    payee TEXT,                              -- ผู้จำหน่าย / ชื่อพนักงาน / จ่ายให้ใคร
    cheque_no TEXT,
    note TEXT,
    voided INTEGER NOT NULL DEFAULT 0,
    void_reason TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT
);
CREATE INDEX idx_cash_expenses_date ON cash_expenses(expense_date);
CREATE INDEX idx_cash_expenses_payee ON cash_expenses(category, payee);

-- จัดชื่อสินค้าในบิล (v1.6.16)
-- order_doc_lines ได้คอลัมน์เพิ่ม: sale_item_id INTEGER REFERENCES sale_items(id)
--                                  orig_description TEXT  -- ข้อความที่พิมพ์ไว้เดิม ก่อนถูกจัดชื่อ (ใช้ยกเลิกการจัด)
-- sale_items = ชื่อที่ขายแต่ไม่นับสต๊อก (ทรายหยาบ, หิน ...) — ไม่ใช่แถวใน products โดยตั้งใจ
CREATE TABLE sale_items (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,           -- textKey(name) จาก src/shared/textMatch.ts
    unit_name TEXT,                          -- หน่วย/ราคาที่ขึ้นให้ตอนคีย์บิล (แก้ในบิลได้)
    unit_price REAL NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT
);
-- "การสะกดแบบนี้ = ของชิ้นนั้น" ชี้ไปที่ sale_items หรือ products อย่างใดอย่างหนึ่ง
CREATE TABLE item_aliases (
    id INTEGER PRIMARY KEY,
    alias TEXT NOT NULL,
    alias_key TEXT NOT NULL UNIQUE,
    product_id INTEGER REFERENCES products(id),
    sale_item_id INTEGER REFERENCES sale_items(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_item_aliases_product ON item_aliases(product_id);
CREATE INDEX idx_item_aliases_sale_item ON item_aliases(sale_item_id);
-- ชื่อที่เจ้าของกด "ข้าม" ในหน้าจัดชื่อ
CREATE TABLE item_name_skips (
    name_key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    skipped_by INTEGER REFERENCES users(id),
    skipped_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_order_doc_lines_sale_item ON order_doc_lines(sale_item_id);
CREATE INDEX idx_order_doc_lines_product ON order_doc_lines(product_id);

-- ----------------------------------------------------------------------------
-- ตัดสต๊อกจากบิลขาย (optional, off by default) — see src/main/ipc/saleStock.ts
-- ----------------------------------------------------------------------------
-- Shop-wide options, one JSON value per key ('sale_stock' = {enabled, locationId, from})
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Which ledger row belongs to which bill, and which later stocktake already
-- contains it. Kept beside the ledger so stock_movements rows are never updated.
CREATE TABLE sale_stock_moves (
    movement_id INTEGER PRIMARY KEY REFERENCES stock_movements(id),
    order_id INTEGER NOT NULL REFERENCES order_docs(id),
    counted_session_id INTEGER REFERENCES stocktake_sessions(id)
);
CREATE INDEX idx_sale_stock_moves_order ON sale_stock_moves(order_id);
CREATE INDEX idx_stocktake_lines_product ON stocktake_lines(product_id);

-- ----------------------------------------------------------------------------
-- Trigger
-- ----------------------------------------------------------------------------

CREATE TRIGGER trg_products_updated_at
AFTER UPDATE ON products
FOR EACH ROW
BEGIN
    UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.id;
END;

-- ----------------------------------------------------------------------------
-- Seed data (lookup rows + role/tier definitions)
-- ----------------------------------------------------------------------------

INSERT INTO units (name) VALUES ('ชิ้น'), ('กล่อง'), ('พาเลท'), ('ม้วน'), ('แผ่น'), ('กก.');
INSERT INTO categories (name) VALUES ('ท่อเหล็ก'), ('ตาข่ายเหล็ก'), ('เหล็กเส้น'), ('น็อตและสกรู'), ('ทั่วไป');
INSERT INTO locations (name) VALUES ('คลังสินค้า'), ('หน้าร้าน');

INSERT INTO roles (name, level) VALUES ('staff', 1), ('stock_manager', 2), ('admin', 3);

INSERT INTO price_tiers (code, name, min_role_level, sort_order) VALUES
    ('RETAIL',    'ราคาขายหน้าร้าน', 1, 0),   -- everyone (incl. staff)
    ('TRADESMAN', 'ราคาช่าง',        2, 1),   -- stock_manager and up
    ('WHOLESALE', 'ราคาส่ง',         2, 2);   -- stock_manager and up

-- On first run the app also seeds an initial admin user (admin / admin123,
-- bcrypt-hashed) — see src/main/database.ts seedDefaultAdmin().

-- ============================================================================
-- REMOVED / NOT USED (kept out of this current schema on purpose):
--   * import_batches — belonged to a CSV-import feature that was cut. The
--     original schema.sql created it; the live DB may still contain an empty
--     copy on old installs, but the app never uses it.
-- ============================================================================
