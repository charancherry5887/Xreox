const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'billtest-'));
process.env.TRIAL_DAYS = '30'; process.env.GRACE_DAYS = '3';
const billing = require('../src/billing');
const { q, shopRow } = require('../src/db');
const DAY = 864e5, now = Date.now();
const shop = (o) => ({ disabled: false, trial_ends: null, paid_until: null, ...o });

test('trial', () => {
  const s = billing.status(shop({ trial_ends: now + 10 * DAY }));
  assert.equal(s.state, 'trial'); assert.equal(s.days_left, 10); assert.equal(s.can_receive_jobs, true);
});
test('reminder in last 7 days', () => {
  assert.equal(billing.status(shop({ trial_ends: now + 5 * DAY })).remind, true);
  assert.equal(billing.status(shop({ trial_ends: now + 20 * DAY })).remind, false);
});
test('grace period still works, then expires', () => {
  assert.equal(billing.status(shop({ trial_ends: now - 2 * DAY })).state, 'grace');
  const e = billing.status(shop({ trial_ends: now - 4 * DAY }));
  assert.equal(e.state, 'expired'); assert.equal(e.can_receive_jobs, false);
});
test('paid beats trial', () => {
  assert.equal(billing.status(shop({ trial_ends: now - 40 * DAY, paid_until: now + DAY })).state, 'active');
});
test('disabled blocks', () => {
  assert.equal(billing.status(shop({ paid_until: now + 99 * DAY, disabled: true })).can_receive_jobs, false);
});
test('custom price', () => {
  assert.deepEqual(billing.prices(shop({ custom_monthly: 199 })), { month: 199, year: 2999 });
});
test('payment during trial extends from trial end', () => {
  q.insertShop.run('TST001', 'T', 'O', '9000000001', '', 'x', '{}', now, now + 10 * DAY);
  const r = billing.applyPayment('TST001', { amount: 299, period: 'month', method: 'manual' });
  assert.ok(Math.abs(r.from - (now + 10 * DAY)) < 1000);
  const s = shopRow(q.shopById.get('TST001'));
  assert.ok(s.paid_until > now + 37 * DAY && s.paid_until < now + 42 * DAY);
  assert.equal(billing.status(s).state, 'active');
});
test('order settles only once', () => {
  q.insertOrder.run('order_X', 'TST001', 'year', 2999, now);
  const before = shopRow(q.shopById.get('TST001')).paid_until;
  billing.settleOrder('order_X', 'pay_1');
  const after1 = shopRow(q.shopById.get('TST001')).paid_until;
  billing.settleOrder('order_X', 'pay_1');
  const after2 = shopRow(q.shopById.get('TST001')).paid_until;
  assert.ok(after1 > before + 360 * DAY); assert.equal(after1, after2);
});
test('free shop is never blocked and never reminded', () => {
  const s = billing.status(shop({ free_plan: true, trial_ends: now - 100 * DAY }));
  assert.equal(s.state, 'free'); assert.equal(s.can_receive_jobs, true); assert.equal(s.remind, false);
});
test('paused beats free', () => {
  assert.equal(billing.status(shop({ free_plan: true, disabled: true })).can_receive_jobs, false);
});
