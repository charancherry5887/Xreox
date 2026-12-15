(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rs = (n) => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }

  const parts = location.pathname.split('/').filter(Boolean);
  let shop = null;

  function setShop(s, online) {
    shop = s;
    $('#shopName').textContent = s.name;
    document.title = 'Print at ' + s.name;
    const st = $('#online');
    st.classList.toggle('on', !!online);
    st.querySelector('span').textContent = !s.accepting ? 'Not accepting prints right now' : online ? 'Shop is online' : 'Shop app is offline. You can still send; it prints when they open it.';
  }
  const showError = (msg) => { $('#app').innerHTML = `<div class=center><h2>Sorry</h2><p class=mut>${esc(msg)}</p></div>`; };

  // ================= Upload form =================
  async function startForm(code) {
    try {
      const d = await api('/api/shops/' + encodeURIComponent(code));
      setShop(d.shop, d.online);
    } catch (e) { $('#shopName').textContent = 'Shop not found'; return showError(e.message); }
    if (!shop.accepting) return showError('This shop is not accepting prints right now. Please ask at the counter.');

    $('#app').innerHTML = '';
    $('#app').append($('#tplForm').content.cloneNode(true));
    const S = { files: [], color: false, duplex: false, copies: 1, busy: 0, sending: false };
    $('#name').value = store.get('customerName') || '';

    function render() {
      document.querySelectorAll('[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.color === +S.color)));
      document.querySelectorAll('[data-duplex]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.duplex === +S.duplex)));
      $('#copies').textContent = S.copies;
      $('#files').innerHTML = S.files.map((f, i) => f.error
        ? `<div class="fl bad"><span>${esc(f.name)}</span><b>${esc(f.error)}</b><button type=button data-rm=${i} aria-label="Remove">✕</button></div>`
        : f.id
          ? `<div class=fl><span>${esc(f.name)}</span><b>${f.pages} page${f.pages > 1 ? 's' : ''}</b><button type=button data-rm=${i} aria-label="Remove">✕</button></div>`
          : `<div class=fl><span>${esc(f.name)}</span><b>${f.progress < 100 ? 'Uploading ' + f.progress + '%' : 'Counting pages…'}</b><span></span><div class=bar><i style="width:${f.progress}%"></i></div></div>`).join('');
      const good = S.files.filter((f) => f.id);
      const total = good.reduce((s, f) => s + f.pages, 0);
      $('#rangeBox').classList.toggle('hidden', !(good.length === 1 && total > 1));
      const send = $('#send');
      if (!good.length) {
        $('#quote').innerHTML = `<div class=qt><span>Price</span><strong>—</strong></div><span class=mut>Upload a file to see the price.</span>`;
        send.disabled = true; send.textContent = 'Send to shop'; return;
      }
      const q = Pricing.quote(shop.prices, { totalPages: total, range: good.length === 1 ? $('#range').value : '', copies: S.copies, color: S.color, duplex: S.duplex });
      if (q.error) {
        $('#quote').innerHTML = `<div class=qt><span>Price</span><strong>—</strong></div><span class=note>${esc(q.error)}</span>`;
        send.disabled = true; return;
      }
      const units = S.duplex ? `${q.sheets} sheet${q.sheets > 1 ? 's' : ''} (${q.pages} pages, both sides)` : `${q.pages} page${q.pages > 1 ? 's' : ''}`;
      $('#quote').innerHTML = `<div>${units} × ${q.copies} cop${q.copies > 1 ? 'ies' : 'y'} × ${rs(q.rate)} = ${rs(q.subtotal)}</div>${q.note ? `<div class=note>${esc(q.note)}</div>` : ''}<div class=qt><span>Total</span><strong>${rs(q.price)}</strong></div><span class=mut>Pay at the counter (UPI or cash)</span>`;
      const named = $('#name').value.trim();
      send.disabled = !named || S.busy > 0 || S.sending;
      send.textContent = S.sending ? 'Sending…' : S.busy ? 'Waiting for upload…' : named ? 'Send to shop · ' + rs(q.price) : 'Enter your name to send';
    }

    function upload(file) {
      const entry = { name: file.name, progress: 0 };
      S.files.push(entry); S.busy++; render();
      if (file.size > 25 * 1024 * 1024) { entry.error = 'Too big (max 25 MB)'; S.busy--; return render(); }
      const fd = new FormData(); fd.append('file', file);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/shops/' + encodeURIComponent(shop.id) + '/uploads');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { entry.progress = Math.round(e.loaded / e.total * 100); render(); } };
      xhr.onload = () => {
        S.busy--;
        let d = {}; try { d = JSON.parse(xhr.responseText); } catch {}
        const r = d.files && d.files[0];
        if (xhr.status !== 200 || !r) entry.error = d.error || 'Upload failed';
        else if (r.error) entry.error = r.error;
        else Object.assign(entry, r);
        render();
      };
      xhr.onerror = () => { S.busy--; entry.error = 'Network problem, try again'; render(); };
      xhr.send(fd);
    }
    const addFiles = (list) => { $('#err').textContent = ''; for (const f of list) if (S.files.length < 10) upload(f); };

    $('#file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
    const drop = $('#drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
    $('#name').addEventListener('input', render);
    $('#range').addEventListener('input', render);
    $('#f').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.color) S.color = d.color === '1';
      else if (d.duplex) S.duplex = d.duplex === '1';
      else if (d.cp) S.copies = Math.max(1, Math.min(500, S.copies + +d.cp));
      else if (d.rm) S.files.splice(+d.rm, 1);
      else return;
      render();
    });
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#name').value.trim();
      const good = S.files.filter((f) => f.id);
      if (!name || !good.length || S.busy) return;
      S.sending = true; render();
      try {
        store.set('customerName', name);
        const d = await api('/api/shops/' + encodeURIComponent(shop.id) + '/jobs', { method: 'POST', body: JSON.stringify({
          name, upload_ids: good.map((f) => f.id), range: good.length === 1 ? $('#range').value : '', copies: S.copies, color: S.color, duplex: S.duplex }) });
        location.href = '/t/' + d.job.id + '?k=' + encodeURIComponent(d.key);
      } catch (err) {
        S.sending = false; $('#err').textContent = err.message; render();
      }
    });
    render();
  }

  // ================= Job tracking =================
  async function startTrack(id) {
    const key = new URLSearchParams(location.search).get('k') || '';
    let job;
    try {
      const d = await api(`/api/jobs/${encodeURIComponent(id)}?key=${encodeURIComponent(key)}`);
      job = d.job; setShop(d.shop, true);
      $('#online').classList.add('hidden');
    } catch (e) { $('#shopName').textContent = 'Print job'; return showError(e.message); }

    const steps = [['waiting', 'Sent to shop · waiting for approval'], ['approved', 'Approved · printing'], ['done', 'Ready! Collect and pay at the counter']];
    function render() {
      const app = $('#app');
      const summary = `<div class=quote><div class=qt><span>Total</span><strong>${rs(job.price)}</strong></div><span class=mut>${job.quote.pages} pages · ${job.options.color ? 'Color' : 'B&amp;W'} · ${job.options.duplex ? 'Double' : 'Single'} side · ${job.quote.copies} cop${job.quote.copies > 1 ? 'ies' : 'y'}</span></div>`;
      const again = `<a class="btn ghost wide" href="/s/${esc(shop.id)}">Print another file</a>`;
      if (['rejected', 'cancelled'].includes(job.status)) {
        app.innerHTML = `<div class=track><small class=mut>Your token</small><div class=tok>#${job.token}</div>
          <h2>${job.status === 'cancelled' ? 'You cancelled this job' : 'The shop could not print this'}</h2>
          ${job.note && job.status === 'rejected' ? `<p class=mut>Reason: ${esc(job.note)}</p>` : '<p class=mut>Please ask at the counter if you need help.</p>'}${again}</div>`;
        return;
      }
      const idx = { waiting: 0, approved: 1, printing: 1, failed: 1, done: 2 }[job.status];
      app.innerHTML = `<div class=track><small class=mut>Your token number</small><div class=tok>#${job.token}</div>
        <p>Show this number at the counter</p>
        <ol class=steps>${steps.map(([, label], i) => `<li class="${i < idx ? 'did' : i === idx ? 'now' : ''}">${i === 1 && job.status === 'failed' ? 'Printer problem · the shop will retry' : label}</li>`).join('')}</ol>
        ${summary}
        ${job.status === 'waiting' ? `<button class="btn ghost wide" id=cancel>Cancel this job</button><p></p>` : ''}
        ${job.status === 'done' ? again : ''}</div>`;
      const c = $('#cancel');
      if (c) c.onclick = async () => {
        c.disabled = true;
        try { job = (await api(`/api/jobs/${encodeURIComponent(id)}/cancel?key=${encodeURIComponent(key)}`, { method: 'POST' })).job; render(); }
        catch (e) { c.disabled = false; c.textContent = e.message; }
      };
    }
    render();
    // Live updates; EventSource reconnects by itself if the network drops
    const es = new EventSource(`/api/jobs/${encodeURIComponent(id)}/events?key=${encodeURIComponent(key)}`);
    es.addEventListener('job', (e) => {
      const prev = job.status;
      job = JSON.parse(e.data); render();
      if (job.status === 'done' && prev !== 'done' && navigator.vibrate) navigator.vibrate([200, 100, 200]);
    });
  }

  if (parts[0] === 's' && parts[1]) startForm(parts[1]);
  else if (parts[0] === 't' && parts[1]) startTrack(parts[1]);
  else showError('Please scan the shop QR code again.');
})();
