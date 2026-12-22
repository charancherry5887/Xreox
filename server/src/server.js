// PrintQR server: shops, uploads, jobs, real-time events, and the web pages.
// Run: node src/server.js   (Node 22.5 or newer)
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { q, shopRow, publicShop, jobRow, jobPublic } = require('./db');
const auth = require('./auth');
const files = require('./files');
const events = require('./events');
const { parseMultipart, readJson, readBody } = require('./multipart');
const billing = require('./billing');
const Pricing = require('../shared/pricing');
const QRCode = require('../vendor/qrcode');
const QRLevel = require('../vendor/qrcode/QRErrorCorrectLevel');

function qrSvg(text) {
  const qr = new QRCode(-1, QRLevel.M);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), m = 4; // 4-module quiet zone
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + m * 2} ${n + m * 2}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#0b1433"/></svg>`;
}

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SHARED_DIR = path.join(__dirname, '..', 'shared');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.mjs': 'text/javascript; charset=utf-8', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// ---------- helpers ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}
const ok = (res, body) => send(res, 200, body);

function clientIp(req) {
  if (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']) return req.headers['x-forwarded-for'].split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

// Simple in-memory rate limiter: max `n` hits per `windowMs` per key
const hits = new Map();
function limit(key, n, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= n) fail(429, 'Too many requests. Please wait a few minutes and try again.');
  arr.push(now);
  hits.set(key, arr);
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some((t) => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

function requireShop(req, url) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token');
  const sid = auth.verifyToken(token);
  if (!sid) fail(401, 'Please log in again');
  const shop = shopRow(q.shopById.get(sid));
  if (!shop) fail(401, 'Shop not found');
  return shop;
}

const str = (v, max = 100) => String(v == null ? '' : v).trim().slice(0, max);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

function cleanPrices(input) {
  const out = { ...Pricing.DEFAULT_PRICES };
  for (const k of Object.keys(out)) {
    if (input && input[k] !== undefined) {
      const n = Number(input[k]);
      if (!Number.isFinite(n) || n < 0 || n > 100000) fail(400, `Invalid price for ${k}`);
      out[k] = Math.round(n * 100) / 100;
    }
  }
  return out;
}

function notifyJob(job) {
  const pub = jobPublic(job);
  events.publish('shop:' + job.shop_id, 'job', pub);
  events.publish('job:' + job.id, 'job', pub);
}

// A shop takes customer jobs only when switched on AND its trial/plan is valid
const canAccept = (shop) => shop.accepting && billing.status(shop).can_receive_jobs;

function requireAdmin(req) {
  const h = req.headers.authorization || '';
  if (!config.adminPassword || auth.verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '') !== '__admin__') fail(401, 'Admin login required');
}

const STATUS_FLOW = {
  approve: ['waiting', 'failed'],
  reject: ['waiting', 'approved', 'failed'],
  printing: ['approved', 'failed'],
  done: ['approved', 'printing', 'failed'],
  failed: ['approved', 'printing'],
};

// ---------- API routes ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};

route('POST', '/api/shops/register', async (req, res) => {
  limit('reg:' + clientIp(req), 5, 3600e3);
  const b = await readJson(req);
  const name = str(b.name, 80), owner = str(b.owner_name, 80), phone = str(b.phone, 20).replace(/[^\d+]/g, ''), area = str(b.area, 120);
  if (!name || !owner) fail(400, 'Shop name and owner name are required');
  if (phone.replace(/\D/g, '').length < 10) fail(400, 'Enter a valid mobile number');
  if (String(b.password || '').length < 6) fail(400, 'Password must be at least 6 characters');
  if (q.shopByPhone.get(phone)) fail(409, 'A shop with this mobile number already exists. Please log in.');
  let id; do { id = auth.shopCode(); } while (q.shopById.get(id));
  q.insertShop.run(id, name, owner, phone, area, auth.hashPassword(b.password), JSON.stringify(cleanPrices(b.prices)), Date.now(), Date.now() + config.billing.trialDays * 864e5);
  const shop = shopRow(q.shopById.get(id));
  ok(res, { token: auth.signToken(id), shop: { ...publicShop(shop), phone }, qr_url: `${config.publicUrl}/s/${id}`, billing: billing.summary(shop) });
});

route('POST', '/api/shops/login', async (req, res) => {
  limit('login:' + clientIp(req), 10, 900e3);
  const b = await readJson(req);
  const phone = str(b.phone, 20).replace(/[^\d+]/g, '');
  const shop = shopRow(q.shopByPhone.get(phone));
  if (!shop || !auth.checkPassword(b.password || '', shop.pass_hash)) fail(401, 'Wrong mobile number or password');
  ok(res, { token: auth.signToken(shop.id), shop: { ...publicShop(shop), phone }, qr_url: `${config.publicUrl}/s/${shop.id}`, billing: billing.summary(shop) });
});

route('GET', '/api/me', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  ok(res, { shop: { ...publicShop(shop), phone: shop.phone }, qr_url: `${config.publicUrl}/s/${shop.id}`, billing: billing.summary(shop) });
});

route('PUT', '/api/me', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  const b = await readJson(req);
  const name = b.name !== undefined ? str(b.name, 80) : shop.name;
  const owner = b.owner_name !== undefined ? str(b.owner_name, 80) : shop.owner_name;
  const area = b.area !== undefined ? str(b.area, 120) : shop.area;
  if (!name || !owner) fail(400, 'Shop name and owner name are required');
  const prices = b.prices ? cleanPrices({ ...shop.prices, ...b.prices }) : shop.prices;
  const accepting = b.accepting !== undefined ? (b.accepting ? 1 : 0) : (shop.accepting ? 1 : 0);
  q.updateShop.run(name, owner, area, JSON.stringify(prices), accepting, shop.id);
  const updated = shopRow(q.shopById.get(shop.id));
  events.publish('shop:' + shop.id, 'shop', publicShop(updated));
  ok(res, { shop: { ...publicShop(updated), phone: updated.phone } });
});

// ----- customer side -----
route('GET', '/api/shops/:code', async (req, res, p) => {
  const shop = shopRow(q.shopById.get(p.code.toUpperCase()));
  if (!shop) fail(404, 'Shop not found. Please scan the QR again.');
  // Customers only see "not accepting right now", never the billing reason
  ok(res, { shop: { ...publicShop(shop), accepting: canAccept(shop) }, online: events.listeners('shop:' + shop.id) > 0 });
});

// QR code image for the shop's upload link (SVG, sharp at any print size)
route('GET', '/api/shops/:code/qr.svg', async (req, res, p) => {
  const shop = shopRow(q.shopById.get(p.code.toUpperCase()));
  if (!shop) fail(404, 'Shop not found');
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
  res.end(qrSvg(`${config.publicUrl}/s/${shop.id}`));
});

route('POST', '/api/shops/:code/uploads', async (req, res, p) => {
  const shop = shopRow(q.shopById.get(p.code.toUpperCase()));
  if (!shop) fail(404, 'Shop not found');
  if (!canAccept(shop)) fail(403, 'This shop is not accepting online prints right now. Please ask at the counter.');
  limit('up:' + clientIp(req), 40, 600e3);
  const { files: list } = await parseMultipart(req, config.maxFileMB * 1024 * 1024 + 64 * 1024);
  if (!list.length) fail(400, 'No file received');
  const results = [];
  for (const f of list.slice(0, config.maxFilesPerJob)) {
    try {
      const { kind, pages, pdf } = await files.normalise(f.data, f.filename);
      const id = auth.randomId();
      const fp = files.filePath('up_' + id + '.pdf');
      await fsp.writeFile(fp, pdf);
      q.insertUpload.run(id, shop.id, f.filename.slice(0, 200), kind, pages, fp, Date.now());
      results.push({ id, name: f.filename, kind, pages });
    } catch (e) {
      if (!e.status) console.error('upload error', e);
      results.push({ name: f.filename, error: e.status ? e.message : 'Could not read this file' });
    }
  }
  ok(res, { files: results });
});

route('POST', '/api/shops/:code/jobs', async (req, res, p) => {
  const shop = shopRow(q.shopById.get(p.code.toUpperCase()));
  if (!shop) fail(404, 'Shop not found');
  if (!canAccept(shop)) fail(403, 'This shop is not accepting online prints right now. Please ask at the counter.');
  limit('job:' + clientIp(req), 15, 600e3);
  if (q.countRecentJobsByShop.get(shop.id).n >= 100) fail(429, 'The shop is very busy. Please try again shortly.');
  const b = await readJson(req);
  const name = str(b.name, 60);
  if (!name) fail(400, 'Please enter your name');
  const ids = Array.isArray(b.upload_ids) ? b.upload_ids.slice(0, config.maxFilesPerJob) : [];
  if (!ids.length) fail(400, 'Please upload a file');
  const ups = ids.map((id) => q.uploadById.get(String(id), shop.id));
  if (ups.some((u) => !u || u.used || !fs.existsSync(u.path))) fail(400, 'Upload expired. Please upload the file again.');

  const options = {
    range: ups.length === 1 ? str(b.range, 100) : '',
    copies: Math.max(1, Math.min(500, Math.floor(+b.copies || 1))),
    color: !!b.color,
    duplex: !!b.duplex,
  };
  // The server always recalculates the price itself
  const quote = Pricing.quote(shop.prices, { ...options, totalPages: ups.reduce((s, u) => s + u.pages, 0) });
  if (quote.error) fail(400, quote.error);

  const id = auth.randomId(9);
  const pdf = await files.buildPrintPdf(ups.map((u) => u.path), quote.pageList);
  const pdfPath = files.filePath('job_' + id + '.pdf');
  await fsp.writeFile(pdfPath, pdf);
  for (const u of ups) { q.markUploadUsed.run(u.id); files.removeFile(u.path); q.deleteUpload.run(u.id); }

  const day = today();
  const token = q.nextToken.get(shop.id, day).t;
  const key = auth.randomId(16);
  const now = Date.now();
  const { pageList, ...quoteSaved } = quote;
  q.insertJob.run(id, shop.id, token, day, name,
    JSON.stringify(ups.map((u) => ({ name: u.orig_name, pages: u.pages, kind: u.kind }))),
    JSON.stringify(options), JSON.stringify(quoteSaved), quote.price, 'waiting', key, pdfPath, now, now);
  const job = jobRow(q.jobById.get(id));
  events.publish('shop:' + shop.id, 'new_job', jobPublic(job));
  ok(res, { job: jobPublic(job), key });
});

function customerJob(p, url) {
  const job = jobRow(q.jobById.get(p.id));
  if (!job || job.access_key !== url.searchParams.get('key')) fail(404, 'Job not found');
  return job;
}
route('GET', '/api/jobs/:id', async (req, res, p, url) => {
  const job = customerJob(p, url);
  const shop = shopRow(q.shopById.get(job.shop_id));
  ok(res, { job: jobPublic(job), shop: publicShop(shop) });
});
route('GET', '/api/jobs/:id/events', async (req, res, p, url) => {
  customerJob(p, url);
  events.subscribe('job:' + p.id, res);
});
route('POST', '/api/jobs/:id/cancel', async (req, res, p, url) => {
  const job = customerJob(p, url);
  if (job.status !== 'waiting') fail(409, 'The shop has already handled this job');
  q.setStatus.run('cancelled', 'Cancelled by customer', Date.now(), job.id);
  const j = jobRow(q.jobById.get(job.id));
  notifyJob(j);
  ok(res, { job: jobPublic(j) });
});

// ----- owner side -----
route('GET', '/api/owner/events', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  events.subscribe('shop:' + shop.id, res);
});

route('GET', '/api/owner/jobs', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  const since = Date.now() - 3 * 864e5;
  const jobs = q.jobsForShop.all(shop.id, since).map(jobRow);
  const day = today();
  const doneToday = jobs.filter((j) => j.day === day && j.status === 'done');
  ok(res, {
    jobs: jobs.map((j) => ({ ...jobPublic(j), has_file: !!j.pdf_path })),
    today: { jobs: doneToday.length, earnings: Math.round(doneToday.reduce((s, j) => s + j.price, 0) * 100) / 100,
      pages: doneToday.reduce((s, j) => s + j.quote.pages * j.quote.copies, 0) },
  });
});

function ownerJob(req, url, p) {
  const shop = requireShop(req, url);
  const job = jobRow(q.jobById.get(p.id));
  if (!job || job.shop_id !== shop.id) fail(404, 'Job not found');
  return job;
}

route('GET', '/api/owner/jobs/:id/file', async (req, res, p, url) => {
  const job = ownerJob(req, url, p);
  if (!job.pdf_path || !fs.existsSync(job.pdf_path)) fail(410, 'The file has already been deleted');
  const stat = await fsp.stat(job.pdf_path);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': stat.size,
    'Content-Disposition': `inline; filename="token-${job.token}.pdf"`, 'Cache-Control': 'no-store' });
  fs.createReadStream(job.pdf_path).pipe(res);
});

function transition(action) {
  return async (req, res, p, url) => {
    const job = ownerJob(req, url, p);
    const b = await readJson(req);
    if (!STATUS_FLOW[action].includes(job.status)) fail(409, `Cannot ${action} a job that is ${job.status}`);
    if (action === 'approve' && b.price !== undefined) {
      const price = Number(b.price);
      if (!Number.isFinite(price) || price < 0 || price > 1e6) fail(400, 'Invalid price');
      q.setPrice.run(Math.round(price * 100) / 100, Date.now(), job.id);
    }
    if ((action === 'approve' || action === 'printing') && !job.pdf_path) fail(410, 'The file has already been deleted');
    const status = { approve: 'approved', reject: 'rejected', printing: 'printing', done: 'done', failed: 'failed' }[action];
    q.setStatus.run(status, str(b.note, 200), Date.now(), job.id);
    const updated = jobRow(q.jobById.get(job.id));
    notifyJob(updated);
    ok(res, { job: jobPublic(updated) });
  };
}
for (const a of Object.keys(STATUS_FLOW)) route('POST', `/api/owner/jobs/:id/${a}`, transition(a));

// ---------- subscription (owner) ----------
const pushBilling = (shopId) => {
  const s = shopRow(q.shopById.get(shopId));
  if (s) events.publish('shop:' + shopId, 'billing', billing.summary(s));
};

route('GET', '/api/billing', async (req, res, p, url) => ok(res, billing.summary(requireShop(req, url))));

route('POST', '/api/billing/order', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  const b = await readJson(req);
  if (!['month', 'year'].includes(b.period)) fail(400, 'Choose monthly or yearly');
  if (!config.billing.razorpayKeyId || !config.billing.razorpayKeySecret) fail(400, 'Online payment is not set up yet. Please pay by UPI.');
  limit('order:' + shop.id, 20, 3600e3);
  const o = await billing.razorpayCreateOrder(shop, b.period);
  ok(res, { ...o, name: config.billing.productName, description: b.period === 'year' ? 'Yearly plan' : 'Monthly plan',
    prefill: { name: shop.owner_name, contact: shop.phone }, shop_name: shop.name });
});

route('POST', '/api/billing/verify', async (req, res, p, url) => {
  const shop = requireShop(req, url);
  const b = await readJson(req);
  const order = q.orderById.get(String(b.razorpay_order_id || ''));
  if (!order || order.shop_id !== shop.id) fail(404, 'Payment not found');
  if (!billing.verifyCheckout(order.id, b.razorpay_payment_id, b.razorpay_signature)) fail(400, 'Payment could not be verified. If money was deducted, contact support.');
  billing.settleOrder(order.id, String(b.razorpay_payment_id));
  pushBilling(shop.id);
  ok(res, billing.summary(shopRow(q.shopById.get(shop.id))));
});

// Razorpay webhook (backup in case the browser closes before /verify). Set it up in Razorpay Dashboard → Webhooks → event "order.paid".
route('POST', '/api/billing/webhook', async (req, res) => {
  const raw = await readBody(req, 512 * 1024);
  if (!billing.verifyWebhook(raw, req.headers['x-razorpay-signature'])) fail(400, 'Bad signature');
  let evt; try { evt = JSON.parse(raw.toString('utf8')); } catch { fail(400, 'Bad JSON'); }
  const pay = evt?.payload?.payment?.entity;
  const orderId = evt?.payload?.order?.entity?.id || pay?.order_id;
  if (['order.paid', 'payment.captured'].includes(evt.event) && orderId) {
    const r = billing.settleOrder(orderId, pay?.id);
    if (r && r.order) pushBilling(r.order.shop_id);
  }
  ok(res, { ok: true });
});

// QR image for a UPI payment link (only upi://pay links are allowed)
route('GET', '/api/upi-qr.svg', async (req, res, p, url) => {
  const text = url.searchParams.get('t') || '';
  if (!/^upi:\/\/pay\?/.test(text) || text.length > 400) fail(400, 'Invalid UPI link');
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
  res.end(qrSvg(text));
});

// ---------- admin (you) ----------
route('POST', '/api/admin/login', async (req, res) => {
  limit('admin:' + clientIp(req), 8, 900e3);
  if (!config.adminPassword) fail(403, 'Admin page is disabled. Set ADMIN_PASSWORD in .env');
  const b = await readJson(req);
  const a = Buffer.from(String(b.password || '')), e = Buffer.from(config.adminPassword);
  if (a.length !== e.length || !require('node:crypto').timingSafeEqual(a, e)) fail(401, 'Wrong password');
  ok(res, { token: auth.signToken('__admin__', 7) });
});

route('GET', '/api/admin/overview', async (req, res) => {
  requireAdmin(req);
  const since = Date.now() - 30 * 864e5;
  const act = Object.fromEntries(q.shopActivity.all(since).map((r) => [r.shop_id, r]));
  const shops = q.allShops.all().map(shopRow).map((s) => {
    const st = billing.status(s);
    return { id: s.id, name: s.name, owner_name: s.owner_name, phone: s.phone, area: s.area, created_at: s.created_at,
      accepting: s.accepting, disabled: s.disabled, free_plan: s.free_plan, admin_note: s.admin_note, trial_ends: s.trial_ends, paid_until: s.paid_until,
      custom_monthly: s.custom_monthly, custom_yearly: s.custom_yearly, prices: billing.prices(s),
      state: st.state, until: st.until, days_left: st.days_left,
      jobs_30d: act[s.id] ? act[s.id].jobs : 0, last_job: act[s.id] ? act[s.id].last_job : null,
      online: events.listeners('shop:' + s.id) > 0 };
  });
  const payments = q.allPayments.all();
  const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
  const count = (st) => shops.filter((s) => s.state === st).length;
  ok(res, {
    shops, payments,
    totals: { shops: shops.length, active: count('active'), trial: count('trial'), grace: count('grace'), expired: count('expired'), disabled: count('disabled'), free: count('free'),
      revenue_this_month: payments.filter((x) => x.created_at >= month.getTime()).reduce((s, x) => s + x.amount, 0),
      revenue_total: payments.reduce((s, x) => s + x.amount, 0) },
    defaults: { month: config.billing.priceMonthly, year: config.billing.priceYearly, trial_days: config.billing.trialDays },
  });
});

route('POST', '/api/admin/shops/:id/extend', async (req, res, p) => {
  requireAdmin(req);
  const shop = shopRow(q.shopById.get(p.id));
  if (!shop) fail(404, 'Shop not found');
  const b = await readJson(req);
  const period = ['month', 'year', 'days'].includes(b.period) ? b.period : fail(400, 'Choose month, year or days');
  const days = period === 'days' ? Math.floor(+b.days) : 0;
  if (period === 'days' && !(days >= 1 && days <= 3660)) fail(400, 'Days must be 1 to 3660');
  const amount = Number(b.amount ?? 0);
  if (!Number.isFinite(amount) || amount < 0) fail(400, 'Invalid amount');
  const r = billing.applyPayment(shop.id, { amount, period, days, method: 'manual', ref: str(b.note, 200) });
  pushBilling(shop.id);
  ok(res, r);
});

route('PUT', '/api/admin/shops/:id', async (req, res, p) => {
  requireAdmin(req);
  const shop = shopRow(q.shopById.get(p.id));
  if (!shop) fail(404, 'Shop not found');
  const b = await readJson(req);
  const money = (v, cur) => v === undefined ? cur : (v === null || v === '' ? null : (Number.isFinite(+v) && +v >= 0 ? Math.round(+v * 100) / 100 : fail(400, 'Invalid price')));
  const trialEnds = b.trial_ends !== undefined ? (Number.isFinite(+b.trial_ends) ? +b.trial_ends : fail(400, 'Invalid date')) : shop.trial_ends;
  q.adminUpdateShop.run(money(b.custom_monthly, shop.custom_monthly), money(b.custom_yearly, shop.custom_yearly),
    b.disabled !== undefined ? (b.disabled ? 1 : 0) : (shop.disabled ? 1 : 0),
    b.admin_note !== undefined ? str(b.admin_note, 500) : shop.admin_note, trialEnds,
    b.free_plan !== undefined ? (b.free_plan ? 1 : 0) : (shop.free_plan ? 1 : 0), shop.id);
  pushBilling(shop.id);
  ok(res, { ok: true });
});

// Remove a shop completely: account, jobs, payments history and any files still stored
route('DELETE', '/api/admin/shops/:id', async (req, res, p) => {
  requireAdmin(req);
  const shop = shopRow(q.shopById.get(p.id));
  if (!shop) fail(404, 'Shop not found');
  const b = await readJson(req);
  if (String(b.confirm || '').trim().toUpperCase() !== shop.id) fail(400, `Type the shop code ${shop.id} to confirm`);
  const paths = q.shopFilePaths.all(shop.id, shop.id).map((r) => r.p);
  q.deleteShop.run(shop.id); // jobs, uploads, payments and orders are removed with it
  for (const f of paths) files.removeFile(f);
  events.publish('shop:' + shop.id, 'removed', { id: shop.id }); // signs the owner's app out
  console.log(`Admin removed shop ${shop.id} (${shop.name})`);
  ok(res, { ok: true, removed: shop.id });
});

route('GET', '/api/health', async (req, res) => ok(res, { ok: true }));

// ---------- static pages ----------
async function serveFile(res, file) {
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch { send(res, 404, 'Not found'); }
}
function staticRoute(pathname) {
  if (pathname === '/') return path.join(PUBLIC_DIR, 'index.html');
  if (pathname === '/favicon.ico') return path.join(PUBLIC_DIR, 'favicon.ico');
  if (pathname === '/apple-touch-icon.png') return path.join(PUBLIC_DIR, 'brand', 'apple-touch-icon.png');
  if (pathname === '/owner' || pathname === '/owner/') return path.join(PUBLIC_DIR, 'owner.html');
  if (pathname === '/admin' || pathname === '/admin/') return path.join(PUBLIC_DIR, 'admin.html');
  if (/^\/s\/[A-Za-z0-9]+\/?$/.test(pathname)) return path.join(PUBLIC_DIR, 'customer.html');
  if (/^\/t\/[A-Za-z0-9_-]+\/?$/.test(pathname)) return path.join(PUBLIC_DIR, 'customer.html');
  if (pathname === '/shared/pricing.js') return path.join(SHARED_DIR, 'pricing.js');
  if (pathname.startsWith('/static/')) {
    const f = path.normalize(path.join(PUBLIC_DIR, pathname.slice(8)));
    if (f.startsWith(PUBLIC_DIR + path.sep)) return f;
  }
  return null;
}

// ---------- Windows app download ----------
// The installer is fetched once from WINDOWS_DOWNLOAD_URL (e.g. a GitHub Release "latest" link),
// kept in DATA_DIR/download and served from this site, so shop owners download it straight from us.
// Every hour the server checks whether a newer release exists and fetches it only if it changed.
const DL_DIR = path.join(config.dataDir, 'download');
const DL_FILE = path.join(DL_DIR, 'PrintQR-Setup.exe');
const DL_SRC = path.join(DL_DIR, 'source.txt');
const DL_CHECK_MS = +(process.env.DOWNLOAD_CHECK_MINUTES || 60) * 60e3;
let dlChecking = null, dlCheckedAt = 0;
const exists = (f) => fsp.stat(f).then(() => true, () => false);

const installerConfigured = () => !!(config.windowsDownloadRepo || /^https?:\/\//.test(config.windowsDownloadUrl));

// Find the newest installer: returns a "source" id (changes with each new release) and how to download it
async function resolveInstaller() {
  if (config.windowsDownloadRepo) {
    const h = { 'User-Agent': 'printqr-server', Accept: 'application/vnd.github+json', ...(config.githubToken ? { Authorization: 'Bearer ' + config.githubToken } : {}) };
    const r = await fetch(`${config.githubApi}/repos/${config.windowsDownloadRepo}/releases/latest`, { headers: h, signal: AbortSignal.timeout(20000) });
    if (r.status === 401 || r.status === 404) throw new Error(`GitHub said ${r.status}: check GITHUB_TOKEN and WINDOWS_DOWNLOAD_REPO, and that a release exists`);
    if (!r.ok) throw new Error('GitHub API HTTP ' + r.status);
    const rel = await r.json();
    const a = (rel.assets || []).find((x) => x.name === 'PrintQR-Setup.exe') || (rel.assets || []).find((x) => /\.exe$/i.test(x.name));
    if (!a) throw new Error(`Release ${rel.tag_name} has no .exe attached`);
    return { source: `${rel.tag_name}#${a.id}#${a.updated_at}`, url: a.url, headers: { ...h, Accept: 'application/octet-stream' } };
  }
  const head = await fetch(config.windowsDownloadUrl, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
  return { source: head.headers.get('location') || config.windowsDownloadUrl, url: config.windowsDownloadUrl, headers: {} };
}

function ensureInstaller(force = false) {
  if (!installerConfigured()) return Promise.resolve(null);
  if (dlChecking) return dlChecking;
  dlChecking = (async () => {
    const have = await exists(DL_FILE);
    if (have && !force && Date.now() - dlCheckedAt < DL_CHECK_MS) return DL_FILE;
    try {
      const src = await resolveInstaller();
      const saved = await fsp.readFile(DL_SRC, 'utf8').catch(() => '');
      if (have && saved === src.source) { dlCheckedAt = Date.now(); return DL_FILE; }
      const res = await fetch(src.url, { headers: src.headers, redirect: 'follow', signal: AbortSignal.timeout(10 * 60e3) });
      if (!res.ok) throw new Error('Download HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1e6 || buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error('Not a Windows installer');
      await fsp.mkdir(DL_DIR, { recursive: true });
      const tmp = DL_FILE + '.tmp';
      await fsp.writeFile(tmp, buf);
      await fsp.rename(tmp, DL_FILE);
      await fsp.writeFile(DL_SRC, src.source);
      dlCheckedAt = Date.now();
      console.log(`Windows installer updated (${(buf.length / 1048576).toFixed(1)} MB) from ${src.source.split('#')[0]}`);
      return DL_FILE;
    } catch (e) {
      console.error('Could not refresh Windows installer:', e.message);
      dlCheckedAt = Date.now() - DL_CHECK_MS + 5 * 60e3; // try again in 5 minutes
      if (have) return DL_FILE; // keep serving the copy we already have
      throw e;
    }
  })().finally(() => { dlChecking = null; });
  return dlChecking;
}

async function sendInstaller(req, res, file) {
  const st = await fsp.stat(file);
  res.writeHead(200, { 'Content-Type': 'application/vnd.microsoft.portable-executable', 'Content-Length': st.size,
    'Content-Disposition': 'attachment; filename="PrintQR-Setup.exe"', 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

async function windowsDownload(req, res) {
  // 1. A file placed in public/download wins
  const local = path.join(PUBLIC_DIR, 'download', 'PrintQR-Setup.exe');
  if (await exists(local)) return sendInstaller(req, res, local);
  // 2. Our cached copy of the latest release
  if (installerConfigured()) {
    try {
      const file = await ensureInstaller();
      if (file) return sendInstaller(req, res, file);
    } catch {
      // Could not fetch it ourselves: a public link can still be used directly
      if (/^https?:\/\//.test(config.windowsDownloadUrl)) { res.writeHead(302, { Location: config.windowsDownloadUrl }); return res.end(); }
    }
  }
  // 3. Nothing configured yet
  const phone = config.billing.supportPhone;
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download PrintQR</title>
<link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/static/style.css"></head>
<body style="display:grid;place-items:center;min-height:100vh;text-align:center;padding:20px"><div style="max-width:440px">
<img src="/static/brand/mark.svg" width="72" height="72" alt="" style="border-radius:16px"><h1>The Windows app is coming soon</h1>
<p class="mut">You can already use PrintQR in your browser.${phone ? ` For the Windows app, call or WhatsApp <b>${esc(phone)}</b>.` : ''}</p>
<a class="btn" href="/owner">Open shop dashboard</a></div></body></html>`);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        return await r.handler(req, res, params, url);
      }
      fail(404, 'Not found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') fail(405, 'Method not allowed');
    if (url.pathname === '/download/windows' || url.pathname === '/download') return await windowsDownload(req, res);
    const file = staticRoute(url.pathname);
    if (!file) fail(404, 'Not found');
    return await serveFile(res, file);
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong. Please try again.' });
    else res.end();
  }
});

// ---------- cleanup: delete files that are no longer needed ----------
async function cleanup() {
  const now = Date.now();
  for (const u of q.staleUploads.all(now - config.keepUnusedUploadMinutes * 60e3)) {
    await files.removeFile(u.path);
    q.deleteUpload.run(u.id);
  }
  for (const r of q.finishedWithFiles.all(now - config.keepFinishedMinutes * 60e3, now - config.keepAnyHours * 3600e3)) {
    await files.removeFile(r.pdf_path);
    q.clearPdf.run(r.id);
  }
}
setInterval(() => cleanup().catch((e) => console.error('cleanup', e)), 5 * 60e3).unref();

if (require.main === module) {
  cleanup().catch(() => {});
  // Fetch the Windows installer in the background so the first shop owner doesn't wait
  if (installerConfigured()) {
    setTimeout(() => ensureInstaller().catch(() => {}), 5000);
    setInterval(() => ensureInstaller().catch(() => {}), DL_CHECK_MS).unref();
  }
  server.listen(config.port, () => {
    console.log(`PrintQR server running on port ${config.port}`);
    console.log(`  Owner dashboard: ${config.publicUrl}/owner`);
  });
}
module.exports = { server, cleanup };
