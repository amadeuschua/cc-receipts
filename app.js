/* Counter Culture Receipts - the screens. Storage and sync are in core.js. */
(function () {
  'use strict';
  const APP_VERSION = '1.0';
  const DEFAULT_LISTS = {
    categories: ['Ingredients', 'Packaging (jars, lids, labels, boxes)', 'Lab testing', 'Delivery and postage', 'Platform and payment fees', 'Advertising',
      'Phone line', 'Software and subscriptions', 'Transport (public)', 'Registration and licences (not claimable at start-up)', 'Repairs', 'Other'],
    paidFrom: ['Business account', 'Personal card', 'Cash'],
  };
  const PCTS = [100, 75, 50, 25];
  const $ = function (s, el) { return (el || document).querySelector(s); };
  const $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  const esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  const S = { view: 'add', editId: null, entries: [], lists: DEFAULT_LISTS, cfg: null, filter: 'all', q: '', limit: 60,
    draft: null, photos: [], removedPids: [], syncing: false, lastError: '', lastSync: 0, installEvt: null };

  /* ---------- load and refresh ---------- */
  async function reload() {
    S.entries = (await CC.getAll('entries')).filter(function (e) { return !e.deleted; });
    S.cfg = (await CC.getConfig()) || null;
    const l = await CC.getMeta('lists');
    S.lists = l && l.categories && l.categories.length ? { categories: l.categories, paidFrom: (l.paidFrom && l.paidFrom.length ? l.paidFrom : DEFAULT_LISTS.paidFrom) } : DEFAULT_LISTS;
    S.lastError = (await CC.getMeta('lastError')) || '';
    S.lastSync = (await CC.getMeta('lastSync')) || 0;
  }
  function pendingCount() { return S.entries.filter(function (e) { return e.status === 'pending'; }).length; }
  function problemCount() { return S.entries.filter(function (e) { return e.status === 'error' || e.status === 'missing'; }).length; }

  function paintChrome() {
    const b = $('#syncBadge'), banner = $('#banner');
    const pend = pendingCount(), prob = problemCount();
    let cls = 'ok', txt = '✓ All synced';
    if (!S.cfg || !S.cfg.url) { cls = 'bad'; txt = 'Set up'; }
    else if (S.syncing) { cls = 'warn'; txt = 'Syncing…'; }
    else if (S.lastError && S.lastError.indexOf('token') >= 0) { cls = 'bad'; txt = '⚠ Check token'; }
    else if (!navigator.onLine) { cls = 'warn'; txt = 'Offline' + (pend ? ' · ' + pend + ' waiting' : ''); }
    else if (pend) { cls = 'warn'; txt = '⏳ ' + pend + ' waiting'; }
    else if (prob) { cls = 'bad'; txt = '⚠ ' + prob + ' to check'; }
    else if (S.lastError) { cls = 'bad'; txt = '⚠ Sync problem'; }
    b.className = 'badge ' + cls; b.textContent = txt;

    let msg = '', bad = false;
    if (!S.cfg || !S.cfg.url) { msg = 'Not connected to your Google Sheet yet. Entries are saved on this phone and will upload once you finish setup.'; }
    else if (S.lastError && !S.syncing) { msg = S.lastError; bad = true; }
    banner.hidden = !msg; banner.className = 'banner' + (bad ? ' bad' : '');
    banner.innerHTML = msg ? esc(msg) + ' <button class="chip" type="button" data-go="settings">Open Settings</button>' : '';
  }

  async function refresh(opts) {
    await reload();
    paintChrome();
    if (S.view === 'list') renderList();
    else if (S.view === 'settings' && !(opts && opts.keepSettings)) renderSettings();
  }

  async function doSync(manual) {
    if (!S.cfg || !S.cfg.url) { if (manual) toast('Add your script URL and token first'); return; }
    if (S.syncing) return;
    S.syncing = true; paintChrome();
    let r;
    try { r = await CC.syncAll({ retryErrors: !!manual }); } catch (e) { r = { error: e.message }; }
    S.syncing = false;
    await refresh({ keepSettings: true });
    if (manual) {
      if (r && r.offline) toast('No connection. Your entries are safe on this phone.');
      else if (r && r.error) toast('Sync problem. See the message at the top.');
      else toast(pendingCount() ? 'Some entries still waiting' : 'All synced ✓');
    }
  }

  /* ---------- helpers ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3200);
  }
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return s || '';
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function yesterday() { const d = new Date(); d.setDate(d.getDate() - 1); return CC.dateStr(d); }
  function parseAmount(v) { const n = parseFloat(String(v).replace(/[^0-9.,]/g, '').replace(',', '.')); return isFinite(n) ? Math.round(n * 100) / 100 : NaN; }
  function seg(name, opts, sel) {
    return '<div class="seg" data-seg="' + name + '">' + opts.map(function (o) {
      return '<label><input type="radio" name="' + name + '" value="' + esc(o.v) + '"' + (String(o.v) === String(sel) ? ' checked' : '') + '><span>' + esc(o.l) + '</span></label>';
    }).join('') + '</div>';
  }
  function recentSuppliers() {
    const seen = {}, out = [];
    S.entries.slice().sort(function (a, b) { return b.created - a.created; }).forEach(function (e) {
      const k = (e.supplier || '').toLowerCase();
      if (k && !seen[k] && out.length < 8) { seen[k] = 1; out.push(e.supplier); }
    });
    return out;
  }
  function lastFor(supplier) {
    const k = (supplier || '').trim().toLowerCase(); if (!k) return null;
    return S.entries.filter(function (e) { return (e.supplier || '').toLowerCase() === k; }).sort(function (a, b) { return b.created - a.created; })[0] || null;
  }

  /* ---------- photos ---------- */
  function revokeAll() { S.photos.forEach(function (p) { if (p.url) URL.revokeObjectURL(p.url); }); }
  async function shrink(file) {
    if (file.type === 'application/pdf') return { blob: file, mime: 'application/pdf', name: file.name };
    try {
      const bmp = await createImageBitmap(file);
      const max = 1800, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      const blob = await new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.82); });
      if (blob) return { blob: blob, mime: 'image/jpeg', name: (file.name || 'receipt').replace(/\.[^.]+$/, '') + '.jpg' };
    } catch (e) { /* fall through: keep the original */ }
    return { blob: file, mime: file.type || 'image/jpeg', name: file.name };
  }
  function addFiles(files) {
    S.photoJob = (S.photoJob || Promise.resolve()).then(function () { return addFilesNow(files); }).catch(function () { toast('Could not read that photo'); });
    return S.photoJob;
  }
  async function addFilesNow(files) {
    for (const f of files) {
      if (S.photos.length >= 3) { toast('Up to 3 photos per receipt'); break; }
      if (f.size > 25 * 1024 * 1024) { toast('That file is too big'); continue; }
      const p = await shrink(f);
      if (p.blob.size > 8 * 1024 * 1024) { toast('That file is over 8 MB. Use a photo instead.'); continue; }
      S.photos.push({ pid: CC.newId(), blob: p.blob, mime: p.mime, name: p.name, isNew: true, url: p.mime === 'application/pdf' ? '' : URL.createObjectURL(p.blob) });
    }
    paintPhotos(); keepDraft();
  }
  function paintPhotos() {
    const box = $('#photos'); if (!box) return;
    box.innerHTML = S.photos.map(function (p, i) {
      return '<div class="ph">' + (p.url ? '<img alt="receipt photo ' + (i + 1) + '" src="' + p.url + '">' : 'PDF<br>' + esc(p.name || '')) +
        '<button type="button" data-rm="' + i + '" aria-label="Remove photo">×</button></div>';
    }).join('');
    const nr = $('#f-noreceipt'); if (nr && S.photos.length) nr.checked = false;
    const hasFiled = $('#filed') && $('#filed').dataset.n !== '0';
    if (nr && hasFiled) nr.checked = false;
  }

  /* ---------- Add / Edit form ---------- */
  function blankDraft() {
    return { date: CC.dateStr(), amount: '', supplier: '', what: '', category: '', paidFrom: S.lastPaidFrom || '', pct: S.lastPct || 100, preStart: '', notes: '', noReceipt: false };
  }
  async function renderForm() {
    const editing = S.editId ? S.entries.find(function (e) { return e.id === S.editId; }) : null;
    if (S.editId && !editing) { S.editId = null; }
    let v;
    if (editing) {
      v = { date: editing.date, amount: CC.money(editing.amount), supplier: editing.supplier, what: editing.what || '', category: editing.category, paidFrom: editing.paidFrom,
        pct: Math.round((editing.pct || 1) * 10000) / 100, preStart: editing.preStart, notes: editing.notes || '', noReceipt: !!editing.noReceipt && !(editing.files || []).length && !(editing.photoIds || []).length };
    } else v = S.draft || blankDraft();

    const cats = S.lists.categories.slice(); if (v.category && cats.indexOf(v.category) < 0) cats.push(v.category);
    const pays = S.lists.paidFrom.slice(); if (v.paidFrom && pays.indexOf(v.paidFrom) < 0) pays.push(v.paidFrom);
    const pcts = PCTS.slice(); if (v.pct && pcts.indexOf(Number(v.pct)) < 0) pcts.push(Number(v.pct));
    const chips = recentSuppliers();
    const filed = editing ? (editing.files || []) : [];

    $('#view').innerHTML =
      (editing ? '<h2>Edit entry</h2>' + (editing.status === 'error' ? '<div class="box bad"><b>The Sheet refused this entry:</b> ' + esc(editing.error) + '<br>Fix it and tap Save to try again.</div>' : '') +
        (editing.status === 'missing' ? '<div class="box bad">This entry is no longer in the Sheet (the row was deleted there). Tap Save to put it back, or Delete to remove it here too.</div>' : '') : '') +
      '<form id="form" novalidate autocomplete="off">' +
      '<label class="f" for="f-amount">Amount paid</label><div class="amount"><span>S$</span><input type="text" id="f-amount" inputmode="decimal" enterkeyhint="next" placeholder="0.00" value="' + esc(v.amount) + '"></div><div class="err" id="e-amount">Enter the amount.</div>' +
      '<label class="f" for="f-supplier">Supplier</label><input type="text" id="f-supplier" autocapitalize="words" enterkeyhint="next" placeholder="e.g. Shopee, NTUC, Sheng Siong" value="' + esc(v.supplier) + '">' +
      (chips.length ? '<div class="chips" id="supChips">' + chips.map(function (c) { return '<button type="button" class="chip" data-sup="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>' : '') +
      '<div class="err" id="e-supplier">Enter the supplier.</div>' +
      '<label class="f" for="f-category">Category</label><select id="f-category"><option value="">Choose…</option>' + cats.map(function (c) { return '<option' + (c === v.category ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select><div class="err" id="e-category">Choose a category.</div>' +
      '<div id="g-paid"><div class="lbl">Paid from</div>' + seg('paidFrom', pays.map(function (p) { return { v: p, l: p }; }), v.paidFrom) + '<div class="err" id="e-paid">Choose how you paid.</div></div>' +
      '<label class="f" for="f-date">Date paid</label><input type="date" id="f-date" value="' + esc(v.date) + '">' +
      '<div class="chips"><button type="button" class="chip" data-date="today">Today</button><button type="button" class="chip" data-date="yesterday">Yesterday</button></div>' +
      '<div id="g-pre"><div class="lbl">Pre-start? <small>Yes = paid before my first sale</small></div>' + seg('preStart', [{ v: 'Yes', l: 'Yes' }, { v: 'No', l: 'No' }], v.preStart) + '<div class="err" id="e-pre">Choose Yes or No.</div></div>' +
      '<div><div class="lbl">Business share</div>' + seg('pct', pcts.map(function (p) { return { v: p, l: p + '%' }; }), v.pct) + '</div>' +
      '<div id="g-receipt"><div class="lbl">Receipt</div>' +
      (filed.length ? '<div class="filed" id="filed" data-n="' + filed.length + '">Already filed: ' + filed.map(function (f) { return '<a href="' + esc(f.url) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>'; }).join(', ') + '</div>' : '<span id="filed" data-n="0"></span>') +
      '<div class="photos" id="photos"></div>' +
      '<div class="btnrow"><button type="button" id="btnCam">📷 Take photo</button><button type="button" id="btnFile">🖼 Choose file</button></div>' +
      '<label class="check"><input type="checkbox" id="f-noreceipt"' + (v.noReceipt ? ' checked' : '') + '> No receipt for this one</label><div class="err" id="e-receipt">Add a photo, or tick “No receipt”.</div></div>' +
      '<label class="f" for="f-what">What it was <small>(optional)</small></label><input type="text" id="f-what" enterkeyhint="next" value="' + esc(v.what) + '">' +
      '<label class="f" for="f-notes">Notes <small>(optional)</small></label><textarea id="f-notes">' + esc(v.notes) + '</textarea>' +
      '<input type="file" id="inCam" accept="image/*" capture="environment" hidden><input type="file" id="inFile" accept="image/*,application/pdf" multiple hidden>' +
      '<button class="btn" type="submit" id="btnSave">' + (editing ? 'Save changes' : 'Save entry') + '</button>' +
      (editing ? '<button class="btn danger small" type="button" id="btnDel">Delete this entry</button><button class="btn ghost small" type="button" id="btnCancel">Cancel</button>' : '') +
      '</form>';

    // photos: for an edit, bring back any not-yet-uploaded photos
    revokeAll(); S.photos = []; S.removedPids = [];
    if (!editing && S.draft && S.draft._photos) {
      S.photos = S.draft._photos;
      S.photos.forEach(function (p) { p.url = p.mime === 'application/pdf' ? '' : URL.createObjectURL(p.blob); });
    } else if (editing && (editing.photoIds || []).length) {
      for (const pid of editing.photoIds) {
        const p = await CC.get('photos', pid);
        if (p) S.photos.push({ pid: p.pid, blob: p.blob, mime: p.mime, name: p.name, isNew: false, url: p.mime === 'application/pdf' ? '' : URL.createObjectURL(p.blob) });
      }
    }
    paintPhotos();
    wireForm(editing);
    window.scrollTo(0, 0);
  }

  function readForm() {
    const pick = function (n) { const c = $('input[name="' + n + '"]:checked'); return c ? c.value : ''; };
    return { date: $('#f-date').value, amount: $('#f-amount').value, supplier: $('#f-supplier').value.trim(), what: $('#f-what').value.trim(),
      category: $('#f-category').value, paidFrom: pick('paidFrom'), pct: pick('pct'), preStart: pick('preStart'), notes: $('#f-notes').value.trim(), noReceipt: $('#f-noreceipt').checked };
  }
  function keepDraft() { if (!S.editId && $('#form')) { S.draft = readForm(); S.draft._photos = S.photos; } }

  function applySupplier(name) {
    $('#f-supplier').value = name;
    const last = lastFor(name);
    if (last && !$('#f-category').value) {
      $('#f-category').value = last.category || '';
      const r = $('input[name="paidFrom"][value="' + CSS.escape(last.paidFrom || '') + '"]'); if (r) r.checked = true;
      const p = $('input[name="pct"][value="' + Math.round((last.pct || 1) * 100) + '"]'); if (p) p.checked = true;
      if (last.what && !$('#f-what').value) $('#f-what').value = last.what;
    }
    keepDraft();
  }

  function wireForm(editing) {
    const form = $('#form');
    form.addEventListener('input', keepDraft); form.addEventListener('change', keepDraft);
    form.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); const f = $$('input:not([type=radio]):not([type=checkbox]):not([hidden]),select,textarea', form); const i = f.indexOf(e.target); if (f[i + 1]) f[i + 1].focus(); } });
    $('#f-supplier').addEventListener('change', function () { applySupplier(this.value.trim()); });
    const chips = $('#supChips'); if (chips) chips.addEventListener('click', function (e) { const b = e.target.closest('[data-sup]'); if (b) { applySupplier(b.dataset.sup); $('#f-amount').focus(); } });
    form.addEventListener('click', function (e) {
      const d = e.target.closest('[data-date]'); if (d) { $('#f-date').value = d.dataset.date === 'today' ? CC.dateStr() : yesterday(); keepDraft(); }
      const rm = e.target.closest('[data-rm]'); if (rm) { const i = +rm.dataset.rm, p = S.photos[i]; if (p) { if (!p.isNew) S.removedPids.push(p.pid); if (p.url) URL.revokeObjectURL(p.url); S.photos.splice(i, 1); paintPhotos(); keepDraft(); } }
    });
    $('#btnCam').addEventListener('click', function () { $('#inCam').click(); });
    $('#btnFile').addEventListener('click', function () { $('#inFile').click(); });
    ['inCam', 'inFile'].forEach(function (id) { $('#' + id).addEventListener('change', function () { const fl = Array.prototype.slice.call(this.files); this.value = ''; addFiles(fl); }); });
    form.addEventListener('submit', function (e) { e.preventDefault(); saveForm(editing); });
    if (editing) {
      $('#btnCancel').addEventListener('click', function () { S.editId = null; go('list'); });
      $('#btnDel').addEventListener('click', async function () {
        if (!confirm('Delete this entry?\n\nIt is removed from the app and from the Sheet row. The receipt file stays in Drive.')) return;
        const cur = await CC.get('entries', editing.id);
        cur.deleted = true; cur.status = 'pending'; cur.rev = (cur.rev || 1) + 1;
        await CC.put('entries', cur);
        S.editId = null; CC.requestSync(); await refresh(); go('list'); doSync(false);
      });
    }
  }

  function validate(v) {
    const out = []; const mark = function (id, bad, input) { const e = $('#' + id); if (e) e.style.display = bad ? 'block' : 'none'; const g = e && e.parentElement; if (g && g.id && g.id.indexOf('g-') === 0) g.classList.toggle('has-err', bad); if (input) { const i = $('#' + input); if (i) i.classList.toggle('invalid', bad); } if (bad) out.push(id); };
    const amt = parseAmount(v.amount);
    mark('e-amount', !(amt > 0), 'f-amount'); mark('e-supplier', !v.supplier, 'f-supplier'); mark('e-category', !v.category, 'f-category');
    mark('e-paid', !v.paidFrom); mark('e-pre', !v.preStart);
    const hasFiled = $('#filed') && $('#filed').dataset.n !== '0';
    mark('e-receipt', !(S.photos.length || v.noReceipt || hasFiled));
    return { ok: !out.length, first: out[0], amount: amt };
  }

  async function saveForm(editing) {
    if (S.saving) return;
    S.saving = true;
    try { await S.photoJob; await saveFormNow(editing); } finally { S.saving = false; }
  }
  async function saveFormNow(editing) {
    const v = readForm(); const chk = validate(v);
    if (!chk.ok) { const el = $('#' + chk.first); if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); toast('Please fill in the red items'); return; }
    $('#btnSave').disabled = true;
    const now = Date.now();
    const base = editing ? await CC.get('entries', editing.id) : { id: CC.newId(), created: now, rev: 0, files: [], photoIds: [] };
    const photosNew = S.photos.filter(function (p) { return p.isNew; });
    const e = Object.assign(base, {
      date: v.date || CC.dateStr(), supplier: v.supplier, what: v.what, amount: chk.amount, category: v.category, paidFrom: v.paidFrom,
      pct: (Number(v.pct) || 100) / 100, preStart: v.preStart, notes: v.notes,
      photoIds: S.photos.map(function (p) { return p.pid; }),
      noReceipt: !S.photos.length && !(base.files || []).length,
      status: 'pending', error: '', deleted: false, rev: (base.rev || 0) + 1, updated: now,
    });
    await CC.saveEntry(e, photosNew, S.removedPids);
    S.lastPaidFrom = v.paidFrom; S.lastPct = Number(v.pct) || 100;
    try { await CC.setMeta('defaults', { paidFrom: S.lastPaidFrom, pct: S.lastPct }); } catch (x) {}
    revokeAll(); S.photos = []; S.removedPids = []; S.draft = null;
    const wasEdit = !!editing; S.editId = null;
    await refresh(); CC.requestSync();
    if (wasEdit) { go('list'); toast('Saved. Uploading…'); }
    else { await renderForm(); toast('Saved ✓ Ready for the next one'); }
    doSync(false);
  }

  /* ---------- Entries list ---------- */
  function statusTags(e) {
    const t = [];
    if (e.status === 'pending') t.push('<span class="tag warn">⏳ Waiting to upload</span>');
    else if (e.status === 'error') t.push('<span class="tag bad">⚠ Sheet refused it · tap to fix</span>');
    else if (e.status === 'missing') t.push('<span class="tag bad">⚠ Not in the Sheet</span>');
    else t.push('<span class="tag ok">✓ Synced</span>');
    if (e.noReceipt && !(e.files || []).length && !(e.photoIds || []).length) t.push('<span class="tag warn">No receipt</span>');
    else if ((e.photoIds || []).length) t.push('<span class="tag">📎 ' + e.photoIds.length + ' photo' + (e.photoIds.length > 1 ? 's' : '') + '</span>');
    else if ((e.files || []).length) t.push('<span class="tag">📎 filed</span>');
    return t.join('');
  }
  function matches(e) {
    if (S.filter === 'pending' && e.status !== 'pending') return false;
    if (S.filter === 'noreceipt' && !(e.noReceipt && !(e.files || []).length && !(e.photoIds || []).length)) return false;
    if (S.filter === 'problem' && e.status !== 'error' && e.status !== 'missing') return false;
    const q = S.q.trim().toLowerCase(); if (!q) return true;
    return [e.supplier, e.what, e.category, e.notes, e.date, CC.money(e.amount), e.paidFrom].join(' ').toLowerCase().indexOf(q) >= 0;
  }
  function renderList() {
    const sorted = S.entries.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : b.created - a.created; });
    const mk = CC.dateStr().slice(0, 7); let tot = 0, n = 0, claim = 0;
    sorted.forEach(function (e) { if ((e.date || '').slice(0, 7) === mk) { tot += e.amount; claim += e.amount * (e.pct || 1); n++; } });
    const shown = sorted.filter(matches);
    const flt = [['all', 'All'], ['pending', 'Waiting (' + pendingCount() + ')'], ['noreceipt', 'No receipt'], ['problem', 'Problems (' + problemCount() + ')']];
    const hadFocus = document.activeElement && document.activeElement.id === 'q';
    $('#view').innerHTML =
      '<div class="sum"><span>This month · ' + n + ' entr' + (n === 1 ? 'y' : 'ies') + '</span><span>S$' + CC.money(tot) + '</span></div>' +
      '<input type="search" id="q" placeholder="Search supplier, item, amount…" value="' + esc(S.q) + '">' +
      '<div class="filters">' + flt.map(function (f) { return '<button type="button" class="chip' + (S.filter === f[0] ? ' on' : '') + '" data-f="' + f[0] + '">' + f[1] + '</button>'; }).join('') + '</div>' +
      (shown.length ? shown.slice(0, S.limit).map(function (e) {
        return '<button type="button" class="card" data-id="' + esc(e.id) + '"><div class="r1"><span class="sup">' + esc(e.supplier) + '</span><span class="amt">S$' + CC.money(e.amount) + '</span></div>' +
          '<div class="r2">' + esc(fmtDate(e.date)) + ' · ' + esc(e.category) + (e.what ? ' · ' + esc(e.what) : '') + '</div><div class="tags">' + statusTags(e) + '</div></button>';
      }).join('') + (shown.length > S.limit ? '<button class="btn ghost small" type="button" id="more">Show more</button>' : '') : '<div class="empty">' + (S.entries.length ? 'Nothing matches.' : 'No entries yet. Tap Add to log your first receipt.') + '</div>');
    const q = $('#q');
    q.addEventListener('input', function () { S.q = this.value; S.limit = 60; const pos = this.selectionStart; renderList(); const q2 = $('#q'); q2.focus(); try { q2.setSelectionRange(pos, pos); } catch (e) {} });
    if (hadFocus) q.focus();
  }

  /* ---------- Settings ---------- */
  function b64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); }
  function ago(ts) { if (!ts) return 'never'; const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(ts).toLocaleDateString('en-SG'); }
  function renderSettings() {
    const c = S.cfg || {};
    $('#view').innerHTML =
      '<h2>Connection</h2>' +
      '<label class="f" for="s-url">Script URL <small>(ends in /exec)</small></label><input type="url" id="s-url" inputmode="url" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(c.url || '') + '">' +
      '<label class="f" for="s-token">Token</label><input type="password" id="s-token" autocomplete="off" value="' + esc(c.token || '') + '">' +
      '<button class="btn" type="button" id="s-save">Save and test</button><div id="s-msg"></div>' +
      '<button class="btn ghost small" type="button" id="s-link">Copy phone setup link</button>' +
      '<p class="note">Set up once on whichever device is easier, then copy the setup link and open it on the other one. The link contains your token, so delete the message after.</p>' +
      '<h2>Sync</h2>' +
      '<div class="box">Waiting to upload: <b>' + pendingCount() + '</b> · Need checking: <b>' + problemCount() + '</b><br>Last good sync: <b>' + ago(S.lastSync) + '</b><br>' + (navigator.onLine ? 'Online' : 'Offline') + '</div>' +
      '<button class="btn" type="button" id="s-sync">Sync now</button>' +
      '<h2>This device</h2>' +
      (S.installEvt ? '<button class="btn small" type="button" id="s-install">Install app on this device</button>' : '<p class="note">To install on Android: Chrome menu (⋮) → Add to Home screen → Install.</p>') +
      '<button class="btn ghost small" type="button" id="s-csv">Download entries as CSV</button>' +
      '<p class="note">The CSV has the same 10 columns as the Expenses tab. Use it as a backup.</p>' +
      '<p class="note">Version ' + APP_VERSION + ' · ' + S.entries.length + ' entries on this device</p>';
    $('#s-save').addEventListener('click', saveSettings);
    $('#s-sync').addEventListener('click', function () { doSync(true); });
    $('#s-csv').addEventListener('click', downloadCsv);
    $('#s-link').addEventListener('click', async function () {
      const url = $('#s-url').value.trim(), tok = $('#s-token').value.trim();
      if (!url || !tok) { toast('Fill in the URL and token first'); return; }
      const link = location.origin + location.pathname + '#setup=' + b64url(JSON.stringify({ u: url, t: tok }));
      try { await navigator.clipboard.writeText(link); toast('Link copied. Send it to your phone.'); } catch (e) { prompt('Copy this link:', link); }
    });
    const ib = $('#s-install'); if (ib) ib.addEventListener('click', async function () { S.installEvt.prompt(); try { await S.installEvt.userChoice; } catch (e) {} S.installEvt = null; renderSettings(); });
  }
  async function saveSettings() {
    const url = $('#s-url').value.trim(), token = $('#s-token').value.trim(), msg = $('#s-msg');
    if (!/^https?:\/\//i.test(url) || !token) { msg.innerHTML = '<div class="box bad">Enter the full URL (starting https://) and the token.</div>'; return; }
    await CC.setMeta('config', { url: url, token: token }); S.cfg = { url: url, token: token };
    msg.innerHTML = '<div class="box">Testing…</div>';
    try {
      const r = await CC.ping(S.cfg);
      if (r.ok) {
        if (r.lists && r.lists.categories && r.lists.categories.length) await CC.setMeta('lists', r.lists);
        await CC.setMeta('lastError', ''); S.lastError = '';
        msg.innerHTML = '<div class="box ok">Connected ✓ Script version ' + esc(r.version) + '. Found ' + (r.lists ? r.lists.categories.length : 0) + ' categories in your Sheet.</div>';
        await reload(); paintChrome(); doSync(false);
      } else msg.innerHTML = '<div class="box bad">' + esc(r.code === 'AUTH' ? 'The URL works but the token is wrong.' : r.error) + '</div>';
    } catch (e) {
      msg.innerHTML = '<div class="box bad">' + esc(e.net ? 'Could not reach the script. Check the URL and your internet connection.' : e.message) + '</div>';
    }
  }
  function downloadCsv() {
    const q = function (s) { s = String(s == null ? '' : s); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [['Date paid', 'Supplier', 'What it was', 'Category', 'Amount (S$)', 'Paid from', 'Receipt file name or link', 'Business %', 'Pre-start (Yes/No)', 'Notes']];
    S.entries.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).forEach(function (e) {
      rows.push([e.date, e.supplier, e.what, e.category, CC.money(e.amount), e.paidFrom, (e.files || []).map(function (f) { return f.name; }).join(', '), e.pct, e.preStart, e.notes]);
    });
    const blob = new Blob(['﻿' + rows.map(function (r) { return r.map(q).join(','); }).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'receipts-' + CC.dateStr() + '.csv'; document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------- navigation ---------- */
  async function go(view) {
    if (S.view === 'add' && view !== 'add') keepDraft();
    S.view = view;
    $$('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === view); });
    if (view === 'add') { S.editId = null; await renderForm(); }
    else if (view === 'list') renderList();
    else renderSettings();
    window.scrollTo(0, 0);
  }

  async function init() {
    // phone setup link: #setup=<base64 of {u,t}>
    const m = /[#&]setup=([^&]+)/.exec(location.hash);
    if (m) {
      try { const o = JSON.parse(unb64url(m[1])); if (o.u && o.t) { await CC.setMeta('config', { url: o.u, token: o.t }); history.replaceState(null, '', location.pathname + location.search); setTimeout(function () { toast('Connected to your Sheet ✓'); }, 400); } } catch (e) {}
    }
    const d = await CC.getMeta('defaults'); if (d) { S.lastPaidFrom = d.paidFrom; S.lastPct = d.pct; }
    await reload(); paintChrome();
    $('#tabs').addEventListener('click', function (e) { const b = e.target.closest('button'); if (b) { S.editId = null; go(b.dataset.view); } });
    $('#syncBadge').addEventListener('click', function () { if (!S.cfg || !S.cfg.url) go('settings'); else doSync(true); });
    $('#banner').addEventListener('click', function (e) { if (e.target.closest('[data-go]')) go('settings'); });
    $('#view').addEventListener('click', async function (e) {
      const f = e.target.closest('[data-f]'); if (f) { S.filter = f.dataset.f; S.limit = 60; renderList(); return; }
      if (e.target.id === 'more') { S.limit += 60; renderList(); return; }
      const c = e.target.closest('.card'); if (c) { S.editId = c.dataset.id; S.view = 'add'; $$('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === 'add'); }); await renderForm(); }
    });
    window.addEventListener('online', function () { paintChrome(); doSync(false); });
    window.addEventListener('offline', paintChrome);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) doSync(false); });
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); S.installEvt = e; if (S.view === 'settings') renderSettings(); });
    try { const bc = new BroadcastChannel('cc'); bc.onmessage = function (ev) { if (ev.data && ev.data.type === 'sync-done' && !S.syncing) refresh({ keepSettings: true }); }; } catch (e) {}
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
    await go(S.cfg && S.cfg.url ? 'add' : 'settings');
    doSync(false);
  }
  window.CCApp = { S: S, go: go, doSync: doSync, reload: reload };
  init();
})();
