(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rs = (n) => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }, del: (k) => { try { localStorage.removeItem(k); } catch {} } };
  // Present only inside the Windows app (see shop-app/preload.js)
  const desktop = window.desktop || null;

  const PRICE_FIELDS = [
    ['bw_single', 'B&W, single side', 'per page'], ['bw_double', 'B&W, double side', 'per sheet'],
    ['color_single', 'Colour, single side', 'per page'], ['color_double', 'Colour, double side', 'per sheet'],
    ['min_charge', 'Minimum charge', 'per job'], ['bulk_from', 'Bulk discount from', 'pages (0 = off)'], ['bulk_rate', 'Bulk B&W rate', 'per page'],
  ];
  const STATUS = { waiting: 'Waiting', approved: 'Approved', printing: 'Printing', done: 'Printed', rejected: 'Rejected', cancelled: 'Cancelled by customer', failed: 'Print failed' };

  let token = store.get('ownerToken');
  let billingInfo = null;
  let shop = null, qrUrl = '', jobs = [], today = { earnings: 0, jobs: 0, pages: 0 }, es = null;
  const seen = new Set();

  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token) { logout(); throw new Error('Please log in again'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }
  let tt;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), 4000); }
  const priceRows = (prices) => PRICE_FIELDS.map(([k, l, u]) => `<label class=prow><span>${l}</span><span class=in>${k === 'bulk_from' ? '' : '₹'}<input type=number min=0 step=${k === 'bulk_from' ? 1 : 0.5} name=${k} value=${prices[k]} required></span><small>${u}</small></label>`).join('');
  const readPrices = (form) => Object.fromEntries(PRICE_FIELDS.map(([k]) => [k, +form.elements[k].value]));

  // ================= Login / register =================
  function showAuth() {
    $('#appView').classList.add('hidden'); $('#authView').classList.remove('hidden');
    $('#regPrices').innerHTML = priceRows(Pricing.DEFAULT_PRICES);
  }
  $$('[data-mode]').forEach((b) => b.onclick = () => {
    $$('[data-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#regForm').classList.toggle('hidden', b.dataset.mode !== 'register');
    $('#loginForm').classList.toggle('hidden', b.dataset.mode !== 'login');
  });
  $('#regForm').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; $('#regErr').textContent = '';
    try {
      const d = await api('/api/shops/register', { method: 'POST', body: JSON.stringify({
        name: f.name.value, owner_name: f.owner_name.value, phone: f.phone.value, area: f.area.value, password: f.password.value, prices: readPrices(f) }) });
      loggedIn(d, 'qr');
    } catch (err) { $('#regErr').textContent = err.message; }
  };
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; $('#loginErr').textContent = '';
    try { loggedIn(await api('/api/shops/login', { method: 'POST', body: JSON.stringify({ phone: f.phone.value, password: f.password.value }) }), 'jobs'); }
    catch (err) { $('#loginErr').textContent = err.message; }
  };
  function loggedIn(d, tab) { token = d.token; store.set('ownerToken', token); start(d, tab); }
  function logout() { token = null; store.del('ownerToken'); if (es) es.close(); showAuth(); }
  $('#logout').onclick = logout;

  // ================= Main app =================
  async function start(me, tab = 'jobs') {
    shop = me.shop; qrUrl = me.qr_url; billingInfo = me.billing || null;
    $('#authView').classList.add('hidden'); $('#appView').classList.remove('hidden');
    renderShop(); renderBilling();
    if (desktop) { $('#printerTab').classList.remove('hidden'); loadPrinters(); }
    else $('#webBanner').classList.remove('hidden');
    if ('Notification' in window && Notification.permission === 'default' && !desktop) $('#notifBanner').classList.remove('hidden');
    showTab(tab);
    await loadJobs();
    jobs.forEach((j) => seen.add(j.id));
    connect();
  }
  function renderShop() {
    $('#shopTitle').textContent = shop.name;
    $('#accepting').checked = shop.accepting;
    $('#posterName').textContent = shop.name;
    $('#posterUrl').textContent = qrUrl;
    $('#priceRows').innerHTML = priceRows(shop.prices);
    const f = $('#shopForm'); f.name.value = shop.name; f.owner_name.value = shop.owner_name; f.area.value = shop.area; f.phone.value = shop.phone || '';
    drawQR();
  }
  function showTab(name) {
    $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    $$('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
  }
  $$('.tab').forEach((t) => t.onclick = () => showTab(t.dataset.tab));

  // ----- live connection -----
  function connect() {
    if (es) es.close();
    es = new EventSource('/api/owner/events?token=' + encodeURIComponent(token));
    const conn = $('#conn');
    es.onopen = () => { conn.classList.add('on'); conn.lastChild.textContent = 'Online'; loadJobs(); };
    es.onerror = () => { conn.classList.remove('on'); conn.lastChild.textContent = 'Reconnecting…'; };
    es.addEventListener('new_job', (e) => { const j = JSON.parse(e.data); upsert(j); newJobAlert(j); });
    es.addEventListener('job', (e) => { upsert(JSON.parse(e.data)); });
    es.addEventListener('removed', () => { logout(); document.querySelector('[data-mode=login]').click(); $('#loginErr').textContent = 'This shop account has been removed. Please contact support.'; });
    es.addEventListener('billing', (e) => { billingInfo = JSON.parse(e.data); renderBilling(); });
    es.addEventListener('shop', (e) => { shop = { ...shop, ...JSON.parse(e.data) }; renderShop(); });
  }
  async function loadJobs() {
    try { const d = await api('/api/owner/jobs'); jobs = d.jobs; today = d.today; renderJobs(); } catch {}
  }
  function upsert(j) {
    const i = jobs.findIndex((x) => x.id === j.id);
    if (i >= 0) jobs[i] = { ...jobs[i], ...j }; else jobs.unshift({ ...j, has_file: true });
    if (j.status === 'done') loadJobs(); else renderJobs();
  }

  // ----- alerts -----
  let audio;
  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach((d) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
        const t = audio.currentTime + d; g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2); o.start(t); o.stop(t + 0.2); });
    } catch {}
  }
  function newJobAlert(j) {
    if (seen.has(j.id)) return; seen.add(j.id);
    beep();
    const text = `${j.customer_name} · ${j.quote.pages} pages · ${rs(j.price)}`;
    toast(`New print job #${j.token}: ${text}`);
    if (desktop) desktop.notify(`New print job #${j.token}`, text);
    else if ('Notification' in window && Notification.permission === 'granted') { try { new Notification(`New print job #${j.token}`, { body: text }); } catch {} }
  }
  $('#notifBtn').onclick = async () => { try { await Notification.requestPermission(); } catch {} $('#notifBanner').classList.add('hidden'); beep(); };
  document.addEventListener('click', () => { if (audio && audio.state === 'suspended') audio.resume(); }, { once: true });
  // Show waiting count in the window title
  function setTitle(n) { document.title = (n ? `(${n}) ` : '') + 'PrintQR · ' + (shop ? shop.name : 'Shop'); }

  // ----- jobs list -----
  function jobCard(j) {
    const o = j.options, q = j.quote;
    const fileUrl = `/api/owner/jobs/${encodeURIComponent(j.id)}/file?token=${encodeURIComponent(token)}`;
    const spec = `${q.pages} page${q.pages > 1 ? 's' : ''}${o.range ? ' (pages ' + esc(o.range) + ')' : ''} · ${o.color ? 'Colour' : 'B&amp;W'} · ${o.duplex ? 'Double side' : 'Single side'} · ${q.copies} cop${q.copies > 1 ? 'ies' : 'y'}`;
    let actions = '';
    if (j.status === 'waiting') actions = `<div class=act><span class=price>₹<input type=number min=0 step=0.5 value="${j.price}" data-price="${esc(j.id)}" aria-label="Price"></span>
      <button class="btn green" data-approve="${esc(j.id)}">${desktop ? 'Approve and print' : 'Approve'}</button>
      <select data-reason="${esc(j.id)}" aria-label="Reject reason"><option value="">Reject reason…</option><option>File not clear</option><option>Printer not working</option><option>Out of paper</option><option>Shop closing</option><option>Other</option></select>
      <button class="btn ghost" data-reject="${esc(j.id)}">Reject</button></div>`;
    else if (['approved', 'failed'].includes(j.status)) actions = `<div class=act>${desktop ? `<button class=btn data-print="${esc(j.id)}">${j.status === 'failed' ? 'Retry print' : 'Print now'}</button>` : `<a class=btn href="${fileUrl}" target=_blank rel=noopener>Open PDF to print</a>`}
      <button class="btn ghost" data-done="${esc(j.id)}">Mark as printed</button>${j.status === 'failed' ? `<button class="btn ghost" data-reject="${esc(j.id)}">Reject</button>` : ''}</div>${j.note ? `<p class=err>${esc(j.note)}</p>` : ''}`;
    else if (j.status === 'printing') actions = `<div class=act><span class=mut>Sending to printer…</span></div>`;
    else if (j.status === 'rejected' && j.note) actions = `<div class=mut>Reason: ${esc(j.note)}</div>`;
    const showThumb = j.has_file !== false && ['waiting', 'approved', 'failed', 'printing'].includes(j.status);
    return `<article class="job${j.status === 'waiting' ? ' new' : ''}">
      ${showThumb ? `<a class=thumb href="${fileUrl}" target=_blank rel=noopener title="Open full file"><canvas data-thumb="${esc(j.id)}"></canvas></a>` : `<div class=thumb>${j.status === 'done' ? 'Printed' : '—'}</div>`}
      <div><div class=jt><span class=tokn>#${j.token}</span><strong>${esc(j.customer_name)}</strong><span class="pill s-${j.status}">${STATUS[j.status] || j.status}</span><span class=mut>${new Date(j.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>
      <div class=spec>${spec}</div><div class=files>${j.files.map((f) => esc(f.name) + ' (' + f.pages + ' p)').join(', ')}</div>${actions}</div>
      <div class=jp>${rs(j.price)}</div></article>`;
  }
  function renderJobs() {
    const active = jobs.filter((j) => ['waiting', 'approved', 'printing', 'failed'].includes(j.status)).sort((a, b) => a.created_at - b.created_at);
    const rest = jobs.filter((j) => !active.includes(j)).slice(0, 40);
    const waitN = jobs.filter((j) => j.status === 'waiting').length;
    $('#waitCount').textContent = waitN; $('#waitCount').classList.toggle('hidden', !waitN);
    setTitle(waitN);
    $('#earn').textContent = rs(today.earnings);
    $('#earnSub').textContent = `${today.jobs} job${today.jobs === 1 ? '' : 's'} · ${today.pages} pages printed`;
    // Keep any price the owner is typing
    const typing = {}; $$('[data-price]').forEach((i) => { if (i === document.activeElement || i.dataset.dirty) typing[i.dataset.price] = i.value; });
    $('#waiting').innerHTML = active.length ? `<h2 class=sec>To do (${active.length})</h2>` + active.map(jobCard).join('')
      : `<div class="card empty"><h2>No jobs waiting</h2><p class=mut>When a customer scans your QR and sends a file, it appears here with a sound.</p></div>`;
    $('#recent').innerHTML = rest.length ? `<h2 class=sec>Recent</h2>` + rest.map(jobCard).join('') : '';
    for (const [id, v] of Object.entries(typing)) { const i = $(`[data-price="${CSS.escape(id)}"]`); if (i) { i.value = v; i.dataset.dirty = 1; } }
    $$('canvas[data-thumb]').forEach(drawThumb);
  }
  const thumbCache = new Map();
  async function drawThumb(cv) {
    const id = cv.dataset.thumb;
    try {
      if (!window.pdfjsLib) { window.addEventListener('pdfjs-ready', () => drawThumb(cv), { once: true }); return; }
      let img = thumbCache.get(id);
      if (!img) {
        img = (async () => {
          const doc = await pdfjsLib.getDocument({ url: `/api/owner/jobs/${encodeURIComponent(id)}/file?token=${encodeURIComponent(token)}` }).promise;
          const page = await doc.getPage(1);
          const v1 = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: 220 / v1.width });
          const c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
          await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
          return c;
        })();
        thumbCache.set(id, img);
      }
      const src = await img;
      cv.width = src.width; cv.height = src.height; cv.getContext('2d').drawImage(src, 0, 0);
    } catch { thumbCache.delete(id); }
  }

  async function act(id, action, body = {}) {
    const d = await api(`/api/owner/jobs/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) });
    upsert(d.job); return d.job;
  }
  async function printJob(job) {
    if (!desktop) return;
    try {
      await act(job.id, 'printing');
      const settings = await desktop.getSettings();
      const r = await desktop.printJob({
        url: location.origin + `/api/owner/jobs/${encodeURIComponent(job.id)}/file`, token,
        printer: job.options.color ? settings.colorPrinter : settings.bwPrinter,
        copies: job.quote.copies, color: job.options.color, duplex: job.options.duplex, name: `Token ${job.token}`,
      });
      if (!r.ok) throw new Error(r.error || 'Printer error');
      await act(job.id, 'done');
      toast(`Token #${job.token} printed`);
    } catch (e) {
      try { await act(job.id, 'failed', { note: 'Print failed: ' + e.message }); } catch {}
      toast('Print failed: ' + e.message);
    }
  }
  document.addEventListener('input', (e) => { if (e.target.dataset.price) e.target.dataset.dirty = 1; });
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset;
    const job = jobs.find((j) => j.id === (d.approve || d.reject || d.done || d.print));
    if (!job) return;
    b.disabled = true;
    try {
      if (d.approve) {
        const input = $(`[data-price="${CSS.escape(job.id)}"]`);
        const approved = await act(job.id, 'approve', { price: input ? +input.value : job.price });
        if (desktop) { const s = await desktop.getSettings(); if (s.autoPrint !== false) await printJob(approved); }
      } else if (d.reject) {
        const sel = $(`[data-reason="${CSS.escape(job.id)}"]`);
        await act(job.id, 'reject', { note: sel ? sel.value : '' });
      } else if (d.done) await act(job.id, 'done');
      else if (d.print) await printJob(job);
    } catch (err) { toast(err.message); b.disabled = false; }
  });

  // ----- settings -----
  $('#accepting').onchange = async (e) => {
    try { shop = (await api('/api/me', { method: 'PUT', body: JSON.stringify({ accepting: e.target.checked }) })).shop; toast(shop.accepting ? 'Accepting prints' : 'Paused: customers cannot send files'); }
    catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
  };
  $('#priceForm').onsubmit = async (e) => {
    e.preventDefault();
    try { shop = (await api('/api/me', { method: 'PUT', body: JSON.stringify({ prices: readPrices(e.target) }) })).shop; $('#priceErr').textContent = 'Saved. New jobs use these prices.'; }
    catch (err) { $('#priceErr').textContent = err.message; }
  };
  $('#shopForm').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    try { shop = (await api('/api/me', { method: 'PUT', body: JSON.stringify({ name: f.name.value, owner_name: f.owner_name.value, area: f.area.value }) })).shop; renderShop(); $('#shopErr').textContent = 'Saved.'; }
    catch (err) { $('#shopErr').textContent = err.message; }
  };
  async function loadPrinters() {
    const [printers, s] = await Promise.all([desktop.getPrinters(), desktop.getSettings()]);
    const opts = (sel) => printers.map((p) => `<option ${p.name === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('') || '<option value="">No printers found</option>';
    const def = (printers.find((p) => p.isDefault) || printers[0] || {}).name;
    $('#bwPrinter').innerHTML = opts(s.bwPrinter || def);
    $('#colorPrinter').innerHTML = opts(s.colorPrinter || def);
    $('#autoPrint').checked = s.autoPrint !== false;
    if (!s.bwPrinter && def) desktop.setSettings({ bwPrinter: def, colorPrinter: def, autoPrint: true });
  }
  $('#printerForm').onsubmit = async (e) => {
    e.preventDefault();
    await desktop.setSettings({ bwPrinter: $('#bwPrinter').value, colorPrinter: $('#colorPrinter').value, autoPrint: $('#autoPrint').checked });
    $('#printerErr').textContent = 'Saved.';
  };
  $('#testPrint').onclick = async () => {
    $('#printerErr').textContent = 'Printing test page…';
    const r = await desktop.printTestPage($('#bwPrinter').value);
    $('#printerErr').textContent = r.ok ? 'Test page sent to printer.' : 'Error: ' + r.error;
  };

  // ----- QR poster -----
  function drawQR() {
    $('#qr').innerHTML = `<img id=qrImg src="/api/shops/${encodeURIComponent(shop.id)}/qr.svg" width=240 height=240 alt="QR code for ${esc(shop.name)}">`;
  }
  $('#printPoster').onclick = () => window.print();
  $('#copyLink').onclick = async () => { try { await navigator.clipboard.writeText(qrUrl); toast('Link copied'); } catch { toast(qrUrl); } };
  $('#dlPoster').onclick = () => {
    const src = $('#qrImg'); if (!src || !src.complete) return;
    const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#0b1433'; g.lineWidth = 12; g.strokeRect(40, 40, W - 80, H - 80);
    const mk = $('#poster .pmark'); if (mk && mk.complete) g.drawImage(mk, (W - 110) / 2, 70, 110, 110);
    g.textAlign = 'center'; g.fillStyle = '#3b4fd8'; g.font = '800 130px "Red Hat Display", sans-serif'; g.fillText('Scan to print', W / 2, 300);
    g.fillStyle = '#0b1433'; g.font = '800 70px "Red Hat Display", sans-serif'; g.fillText(shop.name, W / 2, 400, W - 160);
    g.imageSmoothingEnabled = false; g.drawImage(src, (W - 760) / 2, 450, 760, 760);
    g.font = '500 46px "Red Hat Text", sans-serif'; g.textAlign = 'left';
    ['1. Scan this QR with your phone camera', '2. Enter your name and upload your file', '3. See the price, send, collect at the counter'].forEach((t, i) => g.fillText(t, 140, 1330 + i * 80));
    g.textAlign = 'center'; g.fillStyle = '#5a6386'; g.font = '400 32px "Red Hat Text", sans-serif'; g.fillText(qrUrl, W / 2, 1630);
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = 'qr-poster.png'; a.click();
  };

  // ================= Subscription =================
  const fmtDate = (ts) => ts ? new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const STATE_LABEL = { free: 'Free plan', trial: 'Free trial', active: 'Active', grace: 'Plan ended', expired: 'Expired', disabled: 'Paused by support' };
  let payPeriod = 'month';

  function renderBilling() {
    const b = billingInfo; if (!b) return;
    const days = b.days_left, plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
    // Sidebar line
    $('#planLine').textContent = b.state === 'free' ? 'Free plan' : b.state === 'trial' ? `Free trial · ${plural(days)} left` : b.state === 'active' ? `Plan active · ${plural(days)} left` : STATE_LABEL[b.state];
    $('#planDot').classList.toggle('hidden', !b.remind && b.can_receive_jobs);
    // Banner on every tab
    const banner = $('#subBanner');
    let msg = '', bad = false;
    const graceLeft = Math.max(0, Math.ceil((b.grace_ends - Date.now()) / 864e5));
    if (b.state === 'disabled') { msg = 'Your account is paused. Customers cannot send prints. Please contact support.'; bad = true; }
    else if (b.state === 'expired') { msg = 'Your plan has ended. Customers cannot send prints until you renew.'; bad = true; }
    else if (b.state === 'grace') { msg = `Your plan has ended. Customers can still send prints for ${plural(graceLeft)}. Renew now to avoid interruption.`; bad = true; }
    else if (b.remind && b.state === 'trial') msg = `Your free trial ends in ${plural(days)}. Choose a plan to keep receiving prints.`;
    else if (b.remind) msg = `Your plan ends in ${plural(days)} (${fmtDate(b.until)}). Renew now so customers aren't stopped.`;
    banner.classList.toggle('hidden', !msg);
    banner.classList.toggle('bad', bad);
    banner.innerHTML = msg ? `<span>${esc(msg)}</span>${b.state !== 'disabled' ? '<button class=btn data-goplan>Renew now</button>' : ''}` : '';

    // Status card
    $('#subStatus').innerHTML = `<div><span class=mut>Your plan</span><div class=big>${STATE_LABEL[b.state]}</div>
      <div class=mut>${b.state === 'trial' ? 'Trial ends' : b.state === 'active' ? 'Paid until' : 'Ended on'} ${fmtDate(b.until)}${b.state === 'grace' ? ` · customers blocked after ${fmtDate(b.grace_ends)}` : ''}</div></div>
      ${['trial', 'active'].includes(b.state) ? `<div class=days>${days}<div class=mut style="font-size:14px">days left</div></div>` : ''}`;

    // Free shop: nothing to pay, hide plans
    const isFree = b.state === 'free';
    $$('[data-panel=plan] h2.sec')[0].classList.toggle('hidden', isFree);
    $('#plans').classList.toggle('hidden', isFree);
    if (isFree) {
      $('#subStatus').innerHTML = `<div><span class=mut>Your plan</span><div class=big>Free plan</div><div class=mut>No subscription needed. Enjoy PrintQR!</div></div>`;
    }

    // Plans
    const save = Math.max(0, Math.round(b.prices.month * 12 - b.prices.year));
    const planCard = (period, label, amt, sub, extra) => `<div class="plan${period === 'year' ? ' best' : ''}">
      <strong>${label}</strong>${extra}<div class=amt>₹${amt.toLocaleString('en-IN')} <small>${sub}</small></div>
      <button class="btn${period === 'year' ? '' : ' ghost'}" data-pay=${period}>${b.online_payment ? 'Pay' : 'Pay by UPI'} ₹${amt.toLocaleString('en-IN')}</button></div>`;
    $('#plans').innerHTML = planCard('month', 'Monthly', b.prices.month, '/ month', '<span class=mut>Unlimited print jobs, cancel any time</span>')
      + planCard('year', 'Yearly', b.prices.year, '/ year', save ? `<span class=save>Save ₹${save.toLocaleString('en-IN')}</span>` : '<span class=mut>Pay once for the year</span>');
    $('#manualPay').classList.add('hidden');

    // History
    $('#payHistory').innerHTML = b.payments.length ? `<div class=scroll><table class=hist><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Valid till</th><th>Method</th></tr></thead><tbody>${
      b.payments.map((x) => `<tr><td>${fmtDate(x.at)}</td><td>${x.period === 'year' ? 'Yearly' : x.period === 'month' ? 'Monthly' : x.days + ' days'}</td><td>₹${x.amount.toLocaleString('en-IN')}</td><td>${fmtDate(x.until)}</td><td>${x.method === 'razorpay' ? 'Online' : 'Manual'}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class=mut style="margin:0">No payments yet.</p>';
  }

  function showManual(period) {
    const b = billingInfo, amt = b.prices[period], box = $('#manualPay');
    if (!b.upi_id) {
      box.innerHTML = `<div style="grid-column:1/-1"><h3>Contact us to activate</h3><p class=mut>Online payment isn't available yet. ${b.support_phone ? 'Call or WhatsApp ' + esc(b.support_phone) + ' to renew.' : 'Please contact support to renew.'}</p></div>`;
    } else {
      const upi = `upi://pay?pa=${encodeURIComponent(b.upi_id)}&pn=${encodeURIComponent(b.upi_name)}&am=${amt}&cu=INR&tn=${encodeURIComponent('PrintQR ' + shop.id + ' ' + period)}`;
      const wa = b.support_phone ? `https://wa.me/${b.support_phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I paid ₹${amt} for the PrintQR ${period === 'year' ? 'yearly' : 'monthly'} plan. Shop: ${shop.name} (${shop.id}). Screenshot attached.`)}` : '';
      box.innerHTML = `<img src="/api/upi-qr.svg?t=${encodeURIComponent(upi)}" alt="UPI QR code to pay ₹${amt}">
        <div><h3>Scan with any UPI app to pay ₹${amt.toLocaleString('en-IN')}</h3>
        <p class=mut>UPI ID: <b>${esc(b.upi_id)}</b> · Note: PrintQR ${esc(shop.id)}</p>
        <p class=mut>After paying, send the payment screenshot${b.support_phone ? ' on WhatsApp to ' + esc(b.support_phone) : ' to support'}. We'll activate your plan within a few hours.</p>
        ${wa ? `<a class=btn href="${wa}" target=_blank rel=noopener>Send screenshot on WhatsApp</a>` : ''}</div>`;
    }
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function loadRazorpay() {
    return new Promise((resolve, reject) => {
      if (window.Razorpay) return resolve();
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = resolve; s.onerror = () => reject(new Error('Could not load the payment page. Check the internet connection.'));
      document.head.append(s);
    });
  }
  async function payOnline(period, btn) {
    $('#payErr').textContent = '';
    btn.disabled = true;
    try {
      const o = await api('/api/billing/order', { method: 'POST', body: JSON.stringify({ period }) });
      await loadRazorpay();
      const rz = new window.Razorpay({
        key: o.key_id, amount: Math.round(o.amount * 100), currency: 'INR', order_id: o.order_id,
        name: o.name, description: `${o.description} · ${o.shop_name}`, prefill: o.prefill, theme: { color: '#3b4fd8' },
        handler: async (r) => {
          try { billingInfo = await api('/api/billing/verify', { method: 'POST', body: JSON.stringify(r) }); renderBilling(); toast('Payment successful. Thank you!'); }
          catch (err) { $('#payErr').textContent = err.message; }
        },
        modal: { ondismiss: () => { btn.disabled = false; } },
      });
      rz.on('payment.failed', (r) => { $('#payErr').textContent = 'Payment failed: ' + ((r.error && r.error.description) || 'please try again'); });
      rz.open();
    } catch (err) { $('#payErr').textContent = err.message; }
    btn.disabled = false;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pay],[data-goplan]'); if (!b) return;
    if (b.dataset.goplan !== undefined) { showTab('plan'); return; }
    payPeriod = b.dataset.pay;
    if (billingInfo.online_payment) payOnline(payPeriod, b); else showManual(payPeriod);
  });
  setInterval(() => { if (token) api('/api/billing').then((b) => { billingInfo = b; renderBilling(); }).catch(() => {}); }, 30 * 60e3);

  // ================= boot =================
  if (token) api('/api/me').then((d) => start(d)).catch(() => showAuth());
  else showAuth();
})();
