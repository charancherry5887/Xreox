const test = require('node:test');
const assert = require('node:assert');
const { quote, parseRange, DEFAULT_PRICES: P } = require('../shared/pricing');

test('single side B&W: pages x copies x rate', () => {
  const q = quote(P, { totalPages: 12, copies: 2 });
  assert.equal(q.price, 48);
});
test('double side charges per sheet', () => {
  const q = quote(P, { totalPages: 12, duplex: true, copies: 2 });
  assert.equal(q.sheets, 6);
  assert.equal(q.price, 36);
});
test('odd pages double side rounds sheets up', () => {
  assert.equal(quote(P, { totalPages: 5, duplex: true }).sheets, 3);
});
test('page range', () => {
  assert.deepEqual(parseRange('1-3, 5', 10), [1, 2, 3, 5]);
  assert.equal(parseRange('11', 10), null);
  assert.equal(quote(P, { totalPages: 10, range: '2-4' }).pages, 3);
});
test('minimum charge', () => {
  const q = quote(P, { totalPages: 1 });
  assert.equal(q.price, 5);
  assert.match(q.note, /Minimum/);
});
test('bulk rate for large B&W jobs', () => {
  const q = quote(P, { totalPages: 60 });
  assert.equal(q.rate, 1.5);
  assert.equal(q.price, 90);
});
test('colour', () => {
  assert.equal(quote(P, { totalPages: 3, color: true }).price, 30);
});
