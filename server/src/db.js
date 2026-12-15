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
`);

const J = (s) => (s ? JSON.parse(s) : null);

function shopRow(r) {
  if (!r) return null;
  return { id: r.id, name: r.name, owner_name: r.owner_name, phone: r.phone, area: r.area,
    prices: J(r.prices), accepting: !!r.accepting, created_at: r.created_at, pass_hash: r.pass_hash };
}
function publicShop(s) {
  if (!s) return null;
  const { pass_hash, phone, ...rest } = s;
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
  insertShop: db.prepare(`INSERT INTO shops (id,name,owner_name,phone,area,pass_hash,prices,accepting,created_at) VALUES (?,?,?,?,?,?,?,1,?)`),
  shopById: db.prepare(`SELECT * FROM shops WHERE id = ?`),
  shopByPhone: db.prepare(`SELECT * FROM shops WHERE phone = ?`),
  updateShop: db.prepare(`UPDATE shops SET name=?, owner_name=?, area=?, prices=?, accepting=? WHERE id=?`),

  insertUpload: db.prepare(`INSERT INTO uploads (id,shop_id,orig_name,kind,pages,path,created_at) VALUES (?,?,?,?,?,?,?)`),
  uploadById: db.prepare(`SELECT * FROM uploads WHERE id = ? AND shop_id = ?`),
  markUploadUsed: db.prepare(`UPDATE uploads SET used = 1 WHERE id = ?`),
  staleUploads: db.prepare(`SELECT * FROM uploads WHERE created_at < ?`),
  deleteUpload: db.prepare(`DELETE FROM uploads WHERE id = ?`),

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
