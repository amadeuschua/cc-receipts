/* Counter Culture Receipts - storage and sync. Loaded by the page AND by the service worker. */
(function (root) {
  'use strict';

  /* ---------- IndexedDB ---------- */
  let dbp = null;
  function openDb() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      const r = indexedDB.open('cc-receipts', 1);
      r.onupgradeneeded = function () {
        const db = r.result;
        db.createObjectStore('entries', { keyPath: 'id' });
        db.createObjectStore('photos', { keyPath: 'pid' });
        db.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { dbp = null; reject(r.error); };
    });
    return dbp;
  }
  /** Runs fn(stores) inside ONE transaction; resolves when it commits. */
  function tx(names, mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const t = db.transaction(names, mode);
        const stores = {};
        names.forEach(function (n) { stores[n] = t.objectStore(n); });
        let out;
        try { out = fn(stores); } catch (e) { try { t.abort(); } catch (x) {} reject(e); return; }
        t.oncomplete = function () { resolve(typeof IDBRequest !== 'undefined' && out instanceof IDBRequest ? out.result : out); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error('aborted')); };
      });
    });
  }
  function get(store, key) { return tx([store], 'readonly', function (s) { return s[store].get(key); }); }
  function getAll(store) { return tx([store], 'readonly', function (s) { return s[store].getAll(); }); }
  function put(store, val) { return tx([store], 'readwrite', function (s) { s[store].put(val); }); }
  function getMeta(k) { return get('meta', k).then(function (r) { return r ? r.v : undefined; }); }
  function setMeta(k, v) { return put('meta', { k: k, v: v }); }
  function getConfig() { return getMeta('config'); }

  /* ---------- small helpers ---------- */
  function newId() {
    const a = new Uint8Array(12);
    (root.crypto || self.crypto).getRandomValues(a);
    return 'e' + Array.prototype.map.call(a, function (b) { return b.toString(36).padStart(2, '0'); }).join('').slice(0, 20);
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dateStr(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function money(n) { return (Math.round(Number(n) * 100) / 100).toFixed(2); }
  function blobToB64(blob) {
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).split(',')[1] || ''); };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsDataURL(blob);
    });
  }
  function broadcast(msg) {
    try { const bc = new BroadcastChannel('cc'); bc.postMessage(msg); bc.close(); } catch (e) {}
  }

  /* ---------- saving ---------- */
  /** Saves an entry and its new photos in one go. Always leaves the entry 'pending'. */
  function saveEntry(entry, photos, removedPids) {
    return tx(['entries', 'photos'], 'readwrite', function (s) {
      (photos || []).forEach(function (p) { s.photos.put({ pid: p.pid, entryId: entry.id, blob: p.blob, mime: p.mime, name: p.name || '' }); });
      (removedPids || []).forEach(function (pid) { s.photos.delete(pid); });
      s.entries.put(entry);
    });
  }
  function removeEntryLocal(entry) {
    return tx(['entries', 'photos'], 'readwrite', function (s) {
      (entry.photoIds || []).forEach(function (pid) { s.photos.delete(pid); });
      s.entries.delete(entry.id);
    });
  }

  /* ---------- talking to the Apps Script ---------- */
  function NetError(msg) { const e = new Error(msg); e.net = true; return e; }
  function call(cfg, body, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 90000);
    return fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // plain text keeps this a "simple" request: no CORS preflight
      body: JSON.stringify(Object.assign({ token: cfg.token }, body)),
      redirect: 'follow',
      signal: ctl.signal,
    }).then(function (res) {
      return res.text().then(function (txt) {
        try { return JSON.parse(txt); } catch (e) {
          const err = new Error('The script did not answer properly. In Deploy > Manage deployments, check "Who has access" is Anyone, and the URL ends in /exec.');
          err.badResponse = true; throw err;
        }
      });
    }, function (e) { throw NetError(e && e.name === 'AbortError' ? 'Timed out' : 'No connection'); })
      .then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }

  function toWire(e) {
    return { id: e.id, date: e.date, supplier: e.supplier, what: e.what, amount: e.amount, category: e.category,
             paidFrom: e.paidFrom, pct: e.pct, preStart: e.preStart, notes: e.notes };
  }

  /* ---------- sync ---------- */
  let running = null;
  /** opts.retryErrors: also resend entries the script rejected before (manual "Sync now"). */
  function syncAll(opts) {
    if (running) return running;
    const job = (root.navigator && root.navigator.locks)
      ? root.navigator.locks.request('cc-sync', { ifAvailable: true }, function (l) { return l ? doSync(opts || {}) : { skipped: true }; })
      : doSync(opts || {});
    running = Promise.resolve(job).then(function (r) { running = null; return r; }, function (e) { running = null; throw e; });
    return running;
  }

  async function doSync(opts) {
    const cfg = await getConfig();
    if (!cfg || !cfg.url || !cfg.token) return { error: 'not-configured' };
    broadcast({ type: 'sync-start' });
    const result = { pushed: 0, failed: 0, pulled: false, offline: false, error: null };
    try {
      const all = await getAll('entries');
      const todo = all.filter(function (e) { return e.status === 'pending' || (opts.retryErrors && e.status === 'error'); })
        .sort(function (a, b) { return a.created - b.created; });
      for (const e of todo) {
        let resp;
        if (e.deleted) resp = await call(cfg, { action: 'delete', id: e.id });
        else {
          const photos = [];
          for (const pid of (e.photoIds || [])) {
            const p = await get('photos', pid);
            if (p) photos.push({ pid: p.pid, mime: p.mime, name: p.name, data: await blobToB64(p.blob) });
          }
          resp = await call(cfg, { action: 'upsert', entry: toWire(e), photos: photos });
          resp._sent = photos.map(function (p) { return p.pid; });
        }
        if (!resp.ok) {
          if (resp.code === 'AUTH') { result.error = 'auth'; break; }
          if (resp.code === 'BUSY') { result.offline = true; break; }
          const cur = await get('entries', e.id);
          if (cur && cur.rev === e.rev) { cur.status = 'error'; cur.error = resp.error || 'The script refused this entry'; await put('entries', cur); }
          result.failed++;
          continue;
        }
        const cur = await get('entries', e.id);
        if (e.deleted) { if (cur) await removeEntryLocal(cur); result.pushed++; continue; }
        if (!cur) continue;
        cur.files = resp.files || [];
        cur.sheetRow = resp.row;
        cur.noReceipt = resp.receiptStatus === 'No receipt';
        const sent = resp._sent || [];
        cur.photoIds = (cur.photoIds || []).filter(function (pid) { return sent.indexOf(pid) < 0; });
        if (cur.rev === e.rev) { cur.status = 'synced'; cur.error = ''; }   // not edited while uploading
        await tx(['entries', 'photos'], 'readwrite', function (s) { sent.forEach(function (pid) { s.photos.delete(pid); }); s.entries.put(cur); });
        result.pushed++;
      }
      if (!result.error && !result.offline) {
        const list = await call(cfg, { action: 'list' });
        if (list.ok) { await mergeFromSheet(list); result.pulled = true; }
        else if (list.code === 'AUTH') result.error = 'auth';
        else if (list.code === 'BUSY') result.offline = true;
        else result.error = list.error || 'list failed';
      }
      if (result.error === 'auth') await setMeta('lastError', 'The token was refused. Check it in Settings.');
      else if (result.error) await setMeta('lastError', result.error);
      else if (!result.offline) { await setMeta('lastError', ''); await setMeta('lastSync', Date.now()); }
    } catch (e) {
      if (e.net) {
        result.offline = true;
        // Online but the script is unreachable (wrong URL, access not "Anyone", Google error page): say so instead of waiting silently.
        if (!root.navigator || root.navigator.onLine !== false) await setMeta('lastError', 'The phone is online but the script did not answer. Entries are safe here and will retry. If this keeps happening, check the script URL and that access is set to Anyone.');
      } else { result.error = e.message || String(e); await setMeta('lastError', result.error); }
    }
    broadcast({ type: 'sync-done', result: result });
    return result;
  }

  /** The Sheet is the record of truth once an entry is synced: take its values, unless there is an unsent change in the app. */
  async function mergeFromSheet(list) {
    if (list.lists && list.lists.categories && list.lists.categories.length) await setMeta('lists', list.lists);
    const local = await getAll('entries');
    const byId = {}; local.forEach(function (e) { byId[e.id] = e; });
    const seen = {};
    const writes = [];
    (list.entries || []).forEach(function (s) {
      seen[s.id] = true;
      const cur = byId[s.id];
      if (cur && (cur.status === 'pending' || cur.status === 'error')) return;   // the app's unsent change wins
      const e = cur || { id: s.id, created: Date.now(), rev: 1, photoIds: [] };
      Object.assign(e, { date: s.date, supplier: s.supplier, what: s.what, amount: s.amount, category: s.category,
        paidFrom: s.paidFrom, pct: s.pct, preStart: s.preStart, notes: s.notes, files: s.files || [],
        noReceipt: s.receiptStatus === 'No receipt', sheetRow: s.row, status: 'synced', error: '' });
      writes.push(e);
    });
    local.forEach(function (e) {
      if (!seen[e.id] && e.status === 'synced') { e.status = 'missing'; writes.push(e); }
    });
    if (writes.length) await tx(['entries'], 'readwrite', function (s) { writes.forEach(function (e) { s.entries.put(e); }); });
  }

  /** Asks the browser to run sync even if the app is closed (Android Chrome). Falls back silently. */
  function requestSync() {
    const done = function () {};
    try {
      if (root.navigator && navigator.serviceWorker) {
        return navigator.serviceWorker.ready.then(function (reg) {
          if (reg.sync) return reg.sync.register('cc-sync');
        }).catch(done);
      }
    } catch (e) {}
    return Promise.resolve();
  }

  function ping(cfg) { return call(cfg, { action: 'ping' }, 30000); }

  root.CC = { openDb: openDb, tx: tx, get: get, getAll: getAll, put: put, getMeta: getMeta, setMeta: setMeta, getConfig: getConfig,
    newId: newId, dateStr: dateStr, money: money, saveEntry: saveEntry, removeEntryLocal: removeEntryLocal,
    syncAll: syncAll, requestSync: requestSync, ping: ping };
})(typeof self !== 'undefined' ? self : this);
