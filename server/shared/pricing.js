// Shared price calculator. Used by the server (authoritative) and by the
// customer page (instant preview). Keep both in sync by using this one file.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_PRICES = {
    bw_single: 2,     // per page
    bw_double: 3,     // per sheet (2 pages)
    color_single: 10, // per page
    color_double: 18, // per sheet
    min_charge: 5,    // per job
    bulk_from: 50,    // B&W single-side pages (x copies) to unlock bulk rate; 0 = off
    bulk_rate: 1.5,   // per page
  };

  // "1-5, 8" -> sorted unique page numbers (1-based). Empty -> all pages.
  function parseRange(text, max) {
    const t = String(text || '').trim();
    if (!t) return Array.from({ length: max }, (_, i) => i + 1);
    const set = new Set();
    for (const part of t.split(',')) {
      const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!m) return null;
      let a = +m[1], b = m[2] ? +m[2] : a;
      if (a > b) [a, b] = [b, a];
      if (a < 1 || b > max) return null;
      for (let i = a; i <= b; i++) set.add(i);
    }
    return [...set].sort((x, y) => x - y);
  }

  const round2 = (n) => Math.round(n * 100) / 100;

  // opts: { totalPages, range, copies, color, duplex }  (range only used when one file)
  function quote(prices, opts) {
    const P = Object.assign({}, DEFAULT_PRICES, prices || {});
    const copies = Math.max(1, Math.min(500, Math.floor(+opts.copies || 1)));
    const total = Math.max(0, Math.floor(+opts.totalPages || 0));
    if (!total) return { error: 'No pages found in the file' };
    const list = opts.range ? parseRange(opts.range, total) : null;
    if (opts.range && !list) return { error: 'Check the page range, e.g. 1-5, 8 (file has ' + total + ' pages)' };
    const pages = list ? list.length : total;
    const color = !!opts.color, duplex = !!opts.duplex;
    const units = duplex ? Math.ceil(pages / 2) : pages; // sheets when double side
    let rate = color ? (duplex ? P.color_double : P.color_single) : (duplex ? P.bw_double : P.bw_single);
    let note = '';
    if (!color && !duplex && P.bulk_from > 0 && P.bulk_rate > 0 && pages * copies >= P.bulk_from) {
      rate = P.bulk_rate;
      note = 'Bulk rate applied (' + P.bulk_from + '+ pages)';
    }
    const subtotal = round2(units * copies * rate);
    let price = subtotal;
    if (price < P.min_charge) { price = P.min_charge; note = 'Minimum charge applied'; }
    return {
      pages, sheets: duplex ? units : pages, unitLabel: duplex ? 'sheets' : 'pages',
      copies, rate, subtotal, price: round2(price), note, pageList: list,
    };
  }

  return { DEFAULT_PRICES, parseRange, quote };
});
