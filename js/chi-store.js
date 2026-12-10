/* CHI verification — encrypted local database (IndexedDB + Web Crypto).
   Every record (name, ID, insurance result) is encrypted with AES-GCM-256; the key is derived from a passphrase
   with PBKDF2-SHA-256 and lives in memory only while the store is unlocked. Records are looked up by
   SHA-256(salt + ID), so the stored keys do not reveal ID numbers. The audit log keeps masked IDs only. */
(function () {
  'use strict';
  const DB_NAME = 'nsp-chi', DB_VER = 1, ITER = 210000, AUTO_LOCK_MS = 15 * 60 * 1000;
  // Device-local key: the database opens without a passphrase. This is NOT a secret (it ships in the app),
  // so data is obfuscated at rest, not protected by a password — confidentiality relies on device/OS access.
  const DEVICE_PASS = 'nsp-chi::no-passphrase::device-local::v1';
  const enc = new TextEncoder(), dec = new TextDecoder();
  let db = null, key = null, salt = null, lockTimer = null, noPass = false;
  const listeners = new Set();

  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

  async function open() {
    if (db) return db;
    db = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('meta');
        d.createObjectStore('records', { keyPath: 'k' });
        d.createObjectStore('audit', { keyPath: 'n', autoIncrement: true });
      };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return db;
  }
  async function meta(k, v) {
    const d = await open();
    const tx = d.transaction('meta', v === undefined ? 'readonly' : 'readwrite');
    if (v === undefined) return req(tx.objectStore('meta').get(k));
    tx.objectStore('meta').put(v, k); return done(tx);
  }

  async function derive(pass, saltBytes) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: saltBytes, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function unseal(box) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
    return JSON.parse(dec.decode(pt));
  }
  const recKey = async (id) => hex(await crypto.subtle.digest('SHA-256', enc.encode(b64(salt) + '|' + id)));

  function touch() {
    clearTimeout(lockTimer);
    if (key && !noPass) lockTimer = setTimeout(() => lock('timeout'), AUTO_LOCK_MS); // no idle auto-lock without a passphrase
  }
  function emit(state) { listeners.forEach((f) => f(state)); }
  function need() { if (!key) throw new Error('locked'); touch(); }

  /* ---------------- access ---------------- */
  async function exists() { return !!(await meta('verifier')); }

  async function create(pass) {
    if (!pass || pass.length < 8) throw new Error('weak-passphrase');
    if (await exists()) throw new Error('exists');
    salt = crypto.getRandomValues(new Uint8Array(16));
    key = await derive(pass, salt);
    await meta('salt', b64(salt));
    await meta('verifier', await seal({ ok: 'nsp-chi', created: new Date().toISOString() }));
    touch(); emit('unlocked');
    await audit('store.create');
  }

  /** Checks a passphrase against the stored verifier and returns its key — without opening the store or telling the page. */
  async function verifyPass(pass) {
    const s = await meta('salt'), v = await meta('verifier');
    if (!s || !v) throw new Error('missing');
    const saltBytes = unb64(s);
    const k = await derive(pass, saltBytes);
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, k, unb64(v.ct));
      if (JSON.parse(dec.decode(pt)).ok !== 'nsp-chi') throw new Error('bad');
    } catch (e) {
      await audit('store.unlock_failed');
      throw new Error('wrong-passphrase');
    }
    return { k, saltBytes };
  }

  async function unlock(pass) {
    const { k, saltBytes } = await verifyPass(pass);
    salt = saltBytes; key = k; touch(); emit('unlocked');
    await audit('store.unlock');
  }

  /** Opens the store with no passphrase, using the device-local key.
   *  Fresh store → created silently. Existing device-key store → opened.
   *  A legacy passphrase-protected store throws 'legacy-passphrase' so the UI can offer migrate or reset. */
  async function autoOpen() {
    const v = await meta('verifier');
    if (!v) {
      salt = crypto.getRandomValues(new Uint8Array(16));
      key = await derive(DEVICE_PASS, salt);
      noPass = true;
      await meta('salt', b64(salt));
      await meta('verifier', await seal({ ok: 'nsp-chi', created: new Date().toISOString(), noPass: true }));
      emit('unlocked'); touch();
      await audit('store.create');
      return 'created';
    }
    try {
      const saltBytes = unb64(await meta('salt'));
      const k = await derive(DEVICE_PASS, saltBytes);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, k, unb64(v.ct));
      if (JSON.parse(dec.decode(pt)).ok !== 'nsp-chi') throw new Error('bad');
      salt = saltBytes; key = k; noPass = true; emit('unlocked'); touch();
      await audit('store.open');
      return 'opened';
    } catch (e) {
      noPass = false;
      throw new Error('legacy-passphrase');
    }
  }

  /** One-time migration of a legacy passphrase store to no-passphrase: unlock with the old passphrase,
   *  then re-seal the verifier and every record under the device-local key (record keys are unchanged). */
  async function migrate(oldPass) {
    // Verify the old passphrase WITHOUT announcing "unlocked": the page must not open (and nothing may be written)
    // while records are still sealed under the old key, or a record saved in that window would become unreadable.
    const { k, saltBytes } = await verifyPass(oldPass); // throws wrong-passphrase if bad
    salt = saltBytes;
    const devKey = await derive(DEVICE_PASS, salt); // same salt → recKey() unchanged, rows overwrite in place
    // decrypt each record with the old key — or, if an earlier migration was interrupted part-way, the device key
    const d = await open();
    const boxes = await req(d.transaction('records').objectStore('records').getAll());
    const recs = [];
    for (const b of boxes) {
      let rec = null;
      for (const kk of [k, devKey]) { try { key = kk; rec = await unseal(b); break; } catch (e) { /* try the other key */ } }
      if (!rec) { key = null; throw new Error('migrate-unreadable-record'); } // never drop data silently
      recs.push(rec);
    }
    key = devKey;
    if (recs.length) await putMany(recs);  // re-seal every record under the device key first…
    await meta('verifier', await seal({ ok: 'nsp-chi', migrated: new Date().toISOString(), noPass: true })); // …then flip the store
    noPass = true;
    touch(); emit('unlocked');        // only now does the page open
    await audit('store.migrate');
  }

  function lock(reason) {
    if (!key) return;
    key = null; salt = null; clearTimeout(lockTimer);
    emit(reason === 'timeout' ? 'timeout' : 'locked');
  }

  /** Deletes every record, the audit log and the key material. */
  async function wipe() {
    const d = await open();
    const tx = d.transaction(['meta', 'records', 'audit'], 'readwrite');
    ['meta', 'records', 'audit'].forEach((s) => tx.objectStore(s).clear());
    await done(tx);
    key = null; salt = null; noPass = false; clearTimeout(lockTimer); emit('wiped');
  }

  /* ---------------- records ---------------- */
  async function put(rec) {
    need();
    const k = await recKey(rec.id);
    const box = await seal(rec);
    const d = await open();
    const tx = d.transaction('records', 'readwrite');
    tx.objectStore('records').put({ k, ...box });
    return done(tx);
  }
  async function putMany(recs) {
    need();
    const rows = [];
    for (const r of recs) rows.push({ k: await recKey(r.id), ...(await seal(r)) });
    const d = await open();
    const tx = d.transaction('records', 'readwrite');
    rows.forEach((r) => tx.objectStore('records').put(r));
    return done(tx);
  }
  async function get(id) {
    need();
    const d = await open();
    const box = await req(d.transaction('records').objectStore('records').get(await recKey(id)));
    return box ? unseal(box) : null;
  }
  async function all() {
    need();
    const d = await open();
    const boxes = await req(d.transaction('records').objectStore('records').getAll());
    const out = [];
    for (const b of boxes) out.push(await unseal(b));
    return out;
  }
  /** Removes records by id (used when a re-upload shows a "no ID" entry was really a person with an ID/iqama). */
  async function removeMany(ids) {
    need();
    const keys = [];
    for (const id of ids) keys.push(await recKey(id));
    const d = await open();
    const tx = d.transaction('records', 'readwrite');
    keys.forEach((k) => tx.objectStore('records').delete(k));
    return done(tx);
  }
  async function clearRecords() {
    need();
    const d = await open();
    const tx = d.transaction('records', 'readwrite');
    tx.objectStore('records').clear();
    await done(tx);
    await audit('records.clear');
  }

  /* ---------------- audit log (masked IDs, no names, no results) ---------------- */
  async function audit(action, data = {}) {
    const entry = { t: new Date().toISOString(), action };
    if (data.idMasked) entry.id = data.idMasked;
    if (data.outcome) entry.outcome = data.outcome;
    if (data.count !== undefined) entry.count = data.count;
    if (data.code) entry.code = data.code;
    if (data.file) entry.file = data.file;
    const d = await open();
    const tx = d.transaction('audit', 'readwrite');
    tx.objectStore('audit').add(entry);
    return done(tx);
  }
  async function auditLog(limit = 500) {
    need();
    const d = await open();
    const rows = await req(d.transaction('audit').objectStore('audit').getAll());
    return rows.slice(-limit).reverse();
  }

  window.ChiStore = {
    exists, create, unlock, autoOpen, migrate, lock, wipe, put, putMany, removeMany, get, all, clearRecords, audit, auditLog,
    get unlocked() { return !!key; },
    get noPass() { return noPass; },
    onChange: (f) => listeners.add(f),
    touch,
  };
})();
