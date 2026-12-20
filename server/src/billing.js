// Subscriptions: free trial, monthly/yearly plans, Razorpay payments and manual payments.
const crypto = require('node:crypto');
const config = require('./config');
const { db, q, shopRow } = require('./db');

const B = config.billing;
const DAY = 864e5;

// Price for a shop (admin can set a special price, e.g. launch offer)
function prices(shop) {
  return {
    month: shop && shop.custom_monthly != null ? shop.custom_monthly : B.priceMonthly,
    year: shop && shop.custom_yearly != null ? shop.custom_yearly : B.priceYearly,
  };
}

function addPeriod(fromTs, period, days) {
  const d = new Date(fromTs);
  if (period === 'month') d.setMonth(d.getMonth() + 1);
  else if (period === 'year') d.setFullYear(d.getFullYear() + 1);
  else d.setTime(d.getTime() + days * DAY);
  return d.getTime();
}

// Current subscription state of a shop
//   state: 'free' | 'trial' | 'active' | 'grace' | 'expired' | 'disabled'
function status(shop, now = Date.now()) {
  const paid = shop.paid_until || 0;
  const trial = shop.trial_ends || 0;
  const until = Math.max(paid, trial);
  let state;
  if (shop.disabled) state = 'disabled';
  else if (shop.free_plan) state = 'free';   // admin made this shop free: never blocked, no reminders
  else if (paid > now) state = 'active';
  else if (trial > now) state = 'trial';
  else if (now <= until + B.graceDays * DAY) state = 'grace';
  else state = 'expired';
  const daysLeft = Math.ceil((until - now) / DAY);
  return {
    state,
    until,                                   // when the current trial/paid period ends
    days_left: Math.max(0, daysLeft),
    grace_ends: until + B.graceDays * DAY,
    can_receive_jobs: ['free', 'trial', 'active', 'grace'].includes(state),
    remind: state === 'grace' || ((state === 'trial' || state === 'active') && daysLeft <= B.remindDays),
  };
}

// Everything the owner's Subscription tab needs
function summary(shop) {
  const p = prices(shop);
  return {
    ...status(shop),
    trial_ends: shop.trial_ends,
    paid_until: shop.paid_until,
    prices: p,
    online_payment: !!(B.razorpayKeyId && B.razorpayKeySecret),
    upi_id: B.upiId,
    upi_name: B.upiName,
    support_phone: B.supportPhone,
    payments: q.paymentsForShop.all(shop.id).map((r) => ({
      id: r.id, amount: r.amount, period: r.period, days: r.days, method: r.method, from: r.from_ts, until: r.until_ts, at: r.created_at })),
  };
}

// Record a payment and extend the shop. New time starts from today or the end of the current period, whichever is later.
const applyPayment = (shopId, { amount, period, days = 0, method, ref = '' }) => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const shop = shopRow(q.shopById.get(shopId));
    if (!shop) throw new Error('Shop not found');
    const from = Math.max(Date.now(), shop.paid_until || 0, shop.trial_ends || 0);
    const until = addPeriod(from, period, days);
    q.setPaidUntil.run(until, shopId);
    const id = crypto.randomBytes(8).toString('hex');
    q.insertPayment.run(id, shopId, amount, period, days, method, String(ref).slice(0, 200), from, until, Date.now());
    db.exec('COMMIT');
    return { id, from, until };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
};

// ---------- Razorpay ----------
async function razorpayCreateOrder(shop, period) {
  const amount = prices(shop)[period];
  const auth = Buffer.from(`${B.razorpayKeyId}:${B.razorpayKeySecret}`).toString('base64');
  let res;
  try {
    res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: Math.round(amount * 100), currency: 'INR',
        receipt: `${shop.id}-${Date.now()}`.slice(0, 40),
        notes: { shop_id: shop.id, period },
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.error('Razorpay unreachable:', e.cause?.code || e.message);
    throw Object.assign(new Error('Payment service is not reachable right now. Please try again in a few minutes.'), { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw Object.assign(new Error('Could not start payment. Please try again.'), { status: 502, detail: data });
  q.insertOrder.run(data.id, shop.id, period, amount, Date.now());
  return { order_id: data.id, amount, key_id: B.razorpayKeyId };
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Checkout callback: signature = HMAC_SHA256(order_id|payment_id, key_secret)
function verifyCheckout(orderId, paymentId, signature) {
  const expect = crypto.createHmac('sha256', B.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqual(expect, signature);
}
// Webhook: signature = HMAC_SHA256(raw body, webhook secret)
function verifyWebhook(rawBody, signature) {
  if (!B.razorpayWebhookSecret) return false;
  const expect = crypto.createHmac('sha256', B.razorpayWebhookSecret).update(rawBody).digest('hex');
  return safeEqual(expect, signature || '');
}

// Mark an order paid exactly once (called from checkout callback AND webhook)
function settleOrder(orderId, paymentId) {
  const order = q.orderById.get(orderId);
  if (!order) return null;
  if (q.markOrderPaid.run(orderId).changes === 0) return { already: true, order };
  try {
    const p = applyPayment(order.shop_id, { amount: order.amount, period: order.period, method: 'razorpay', ref: paymentId || orderId });
    return { order, payment: p };
  } catch (e) {
    db.prepare(`UPDATE orders SET status = 'created' WHERE id = ?`).run(orderId); // let a retry/webhook settle it
    throw e;
  }
}

module.exports = { prices, status, summary, applyPayment, razorpayCreateOrder, verifyCheckout, verifyWebhook, settleOrder, addPeriod };
