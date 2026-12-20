// SQLite database using Node's built-in driver (Node 22.5+). No native modules to install.
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const db = new DatabaseSync(config.dbFile);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  area TEXT NOT NULL DEFAULT '',
  pass_hash TEXT NOT NULL,
  prices TEXT NOT NULL,
  accepting INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  orig_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  pages INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  token INTEGER NOT NULL,
  day TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  files TEXT NOT NULL,
  options TEXT NOT NULL,
  quote TEXT NOT NULL,
  price REAL NOT NULL,
  status TEXT NOT NULL,
  access_key TEXT NOT NULL,
  pdf_path TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_shop ON jobs(shop_id, created_at);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  period TEXT NOT NULL,           -- 'month' | 'year' | 'days'
  days INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL,           -- 'razorpay' | 'manual'
  ref TEXT NOT NULL DEFAULT '',   -- Razorpay payment id or admin note
  from_ts INTEGER NOT NULL,
  until_ts INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_shop ON payments(shop_id, created_at);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,            -- Razorpay order id
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',
  created_at INTEGER NOT NULL
);
`);

// ----- Migrations for databases created before subscriptions existed -----
const shopCols = db.prepare(`PRAGMA table_info(shops)`).all().map((c) => c.name);
const addCol = (name, def) => { if (!shopCols.includes(name)) db.exec(`ALTER TABLE shops ADD COLUMN ${name} ${def}`); };
addCol('trial_ends', 'INTEGER');
addCol('paid_until', 'INTEGER');
addCol('custom_monthly', 'REAL');
addCol('custom_yearly', 'REAL');
addCol('disabled', 'INTEGER NOT NULL DEFAULT 0');
addCol('admin_note', "TEXT NOT NULL DEFAULT ''");
addCol('free_plan', 'INTEGER NOT NULL DEFAULT 0'); // 1 = never needs to pay
// Existing shops get a fresh trial from today
db.prepare(`UPDATE shops SET trial_ends = ? WHERE trial_ends IS NULL`).run(Date.now() + config.billing.trialDays * 864e5);

const J = (s) => (s ? JSON.parse(s) : null);

function shopRow(r) {
  if (!r) return null;
  return { id: r.id, name: r.name, owner_name: r.owner_name, phone: r.phone, area: r.area,
    prices: J(r.prices), accepting: !!r.accepting, created_at: r.created_at, pass_hash: r.pass_hash,
    trial_ends: r.trial_ends, paid_until: r.paid_until, custom_monthly: r.custom_monthly, custom_yearly: r.custom_yearly,
    disabled: !!r.disabled, admin_note: r.admin_note, free_plan: !!r.free_plan };
}
// Safe for customers: no login, billing or admin details
function publicShop(s) {
  if (!s) return null;
  const { pass_hash, phone, trial_ends, paid_until, custom_monthly, custom_yearly, disabled, admin_note, free_plan, ...rest } = s;
  return rest;
}
function jobRow(r) {
  if (!r) return null;
  return { id: r.id, shop_id: r.shop_id, token: r.token, day: r.day, customer_name: r.customer_name,
    files: J(r.files), options: J(r.options), quote: J(r.quote), price: r.price, status: r.status,
    access_key: r.access_key, pdf_path: r.pdf_path, note: r.note, created_at: r.created_at, updated_at: r.updated_at };
}
// What a job looks like to the outside world (no file paths, no keys)
function jobPublic(j) {
  if (!j) return null;
  const { access_key, pdf_path, ...rest } = j;
  return rest;
}

const q = {
  insertShop: db.prepare(`INSERT INTO shops (id,name,owner_name,phone,area,pass_hash,prices,accepting,created_at,trial_ends) VALUES (?,?,?,?,?,?,?,1,?,?)`),
  allShops: db.prepare(`SELECT * FROM shops ORDER BY created_at DESC`),
  setPaidUntil: db.prepare(`UPDATE shops SET paid_until = ? WHERE id = ?`),
  adminUpdateShop: db.prepare(`UPDATE shops SET custom_monthly = ?, custom_yearly = ?, disabled = ?, admin_note = ?, trial_ends = ?, free_plan = ? WHERE id = ?`),
  insertPayment: db.prepare(`INSERT INTO payments (id,shop_id,amount,period,days,method,ref,from_ts,until_ts,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`),
  paymentsForShop: db.prepare(`SELECT * FROM payments WHERE shop_id = ? ORDER BY created_at DESC LIMIT 50`),
  paymentByRef: db.prepare(`SELECT * FROM payments WHERE ref = ? AND method = 'razorpay'`),
  allPayments: db.prepare(`SELECT p.*, s.name AS shop_name FROM payments p JOIN shops s ON s.id = p.shop_id ORDER BY p.created_at DESC LIMIT 200`),
  insertOrder: db.prepare(`INSERT INTO orders (id,shop_id,period,amount,status,created_at) VALUES (?,?,?,?,'created',?)`),
  orderById: db.prepare(`SELECT * FROM orders WHERE id = ?`),
  markOrderPaid: db.prepare(`UPDATE orders SET status = 'paid' WHERE id = ? AND status != 'paid'`),
  shopActivity: db.prepare(`SELECT shop_id, COUNT(*) AS jobs, MAX(created_at) AS last_job FROM jobs WHERE created_at > ? GROUP BY shop_id`),
  shopById: db.prepare(`SELECT * FROM shops WHERE id = ?`),
  shopByPhone: db.prepare(`SELECT * FROM shops WHERE phone = ?`),
  updateShop: db.prepare(`UPDATE shops SET name=?, owner_name=?, area=?, prices=?, accepting=? WHERE id=?`),

  insertUpload: db.prepare(`INSERT INTO uploads (id,shop_id,orig_name,kind,pages,path,created_at) VALUES (?,?,?,?,?,?,?)`),
  uploadById: db.prepare(`SELECT * FROM uploads WHERE id = ? AND shop_id = ?`),
  markUploadUsed: db.prepare(`UPDATE uploads SET used = 1 WHERE id = ?`),
  staleUploads: db.prepare(`SELECT * FROM uploads WHERE created_at < ?`),
  deleteUpload: db.prepare(`DELETE FROM uploads WHERE id = ?`),
  shopFilePaths: db.prepare(`SELECT pdf_path AS p FROM jobs WHERE shop_id = ? AND pdf_path IS NOT NULL UNION ALL SELECT path AS p FROM uploads WHERE shop_id = ?`),
  deleteShop: db.prepare(`DELETE FROM shops WHERE id = ?`),

  nextToken: db.prepare(`SELECT COALESCE(MAX(token), 0) + 1 AS t FROM jobs WHERE shop_id = ? AND day = ?`),
  insertJob: db.prepare(`INSERT INTO jobs (id,shop_id,token,day,customer_name,files,options,quote,price,status,access_key,pdf_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
  jobById: db.prepare(`SELECT * FROM jobs WHERE id = ?`),
  jobsForShop: db.prepare(`SELECT * FROM jobs WHERE shop_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 200`),
  setStatus: db.prepare(`UPDATE jobs SET status = ?, note = ?, updated_at = ? WHERE id = ?`),
  setPrice: db.prepare(`UPDATE jobs SET price = ?, updated_at = ? WHERE id = ?`),
  clearPdf: db.prepare(`UPDATE jobs SET pdf_path = NULL WHERE id = ?`),
  finishedWithFiles: db.prepare(`SELECT * FROM jobs WHERE pdf_path IS NOT NULL AND ((status IN ('done','rejected','cancelled') AND updated_at < ?) OR created_at < ?)`),
  countRecentJobsByShop: db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE shop_id = ? AND status = 'waiting'`),
};

module.exports = { db, q, shopRow, publicShop, jobRow, jobPublic };
