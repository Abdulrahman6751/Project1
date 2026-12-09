/* «التحقق من التأمين الصحي» page: roster upload, encrypted storage, queued verification through the
   platform backend (/api/chi/*), dashboard, filters and Excel export.
   Insurance values are shown only as received from the official source; nothing is generated or inferred. */
(function () {
  'use strict';
  const C = window.ChiCore, S = window.ChiStore, E = window.PatientEngine;
  const $ = (s, r = document) => r.querySelector(s);
  const t = (s) => (window.I18N ? window.I18N.t(s) : s);
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');
  const fmtDT = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('en-GB', { hour12: false }).replace(',', ''); };
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== undefined && k !== null && k !== false) n.append(k.nodeType ? k : String(k));
    return n;
  }
  const keep = (n) => { n.setAttribute('data-keep', ''); return n; };
  const icon = (id) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'i sm'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); s.append(u); return s; };
  const API = 'api/chi/';
  const ERR = { network: 'تعذّر الاتصال', UPSTREAM_ERROR: 'خطأ من مصدر المجلس', UPSTREAM_REJECTED: 'رفض المصدر الطلب', rate_limited: 'تجاوز حد الطلبات', INVALID_ID: 'رقم غير صالح', 'invalid-result': 'رد غير صالح' };
  const errLabel = (c) => ERR[c] || c;
  const SS_KEY = 'nsp-chi-access'; // platform access key: this tab only (sessionStorage), never localStorage
  // Official CHI public lookup page — opened for the employee to run the lookup themselves (solve the CAPTCHA, consent, read the result).
  const CHI_URL = 'https://www.chi.gov.sa/ServicesDirectory/Pages/Eservices-CheckInsurance.aspx?servicename=checkinsurance';

  const st = {
    server: null,            // /api/chi/status answer, or {configured:false, offline:true}
    records: [],             // decrypted records (memory only while unlocked)
    roster: null, book: null, fileName: '', overrides: {},
    queue: null, run: null,  // run = {total, done, failed, startedAt}
    filter: 'all', nat: 'all', q: '', page: 0, showIds: false,
    walk: null,              // assisted manual walk-through: {list, ix}
  };
  const byId = () => new Map(st.records.map((r) => [r.id, r]));

  /* ============================== server status ============================== */
  async function loadStatus() {
    const box = $('#chiConn');
    try {
      if (location.protocol === 'file:') throw new Error('no server'); // single-file copy: there is no backend
      const r = await fetch(API + 'status', { cache: 'no-store' });
      if (!r.ok) throw new Error('http ' + r.status);
      st.server = await r.json();
    } catch (e) {
      st.server = { configured: false, offline: true };
    }
    const s = st.server;
    let cls, title, text;
    if (s.configured) {
      cls = 'ok'; title = 'الربط مع مجلس الضمان الصحي مفعّل';
      text = `مزوّد الربط: ${s.provider} — حد الطلبات المتزامنة ${fmtN(s.limits.concurrency)}، وفاصل ${fmtN(s.limits.minIntervalMs)} ملّي ثانية بين الطلبات.`;
    } else if (s.offline) {
      cls = 'off'; title = 'الاستعلام غير متاح: خادم المنصة غير متصل';
      text = 'هذه النسخة تعمل بدون خادم (ملف محلي أو بدون اتصال). الاستعلام يتم فقط عبر خادم المنصة بعد تفعيل الربط الرسمي. يمكنك رفع الملف وتجهيز القائمة وحفظها مشفّرة الآن.';
    } else {
      cls = 'off'; title = 'الاستعلام غير متاح حتى تفعيل الربط الرسمي';
      text = (s.message || '') + ' يمكنك رفع الملف وتجهيز القائمة وحفظها مشفّرة الآن، وسيبدأ الاستعلام عند تفعيل الاتصال.';
    }
    box.className = 'chi-conn ' + cls;
    box.replaceChildren(el('span', { class: 'chi-conn-ic' }, icon(cls === 'ok' ? 'i-check' : 'i-info')), el('div', {}, el('b', {}, title), el('p', {}, text)));
    $('#chiAccessRow').hidden = !s.configured;
    updateControls();
  }

  /* ============================== open / hide (no passphrase) ==============================
     The database opens with no passphrase, using a device-local key. Data is obfuscated at rest but not
     protected by a secret — confidentiality relies on who can access this computer. A one-click hide
     remains for stepping away; a legacy passphrase store can be migrated once or reset. */
  async function openStore() {
    try {
      await S.autoOpen();
    } catch (err) {
      if (err.message === 'legacy-passphrase') renderLegacyUnlock();
      else renderReopen('تعذّر فتح القاعدة: ' + err.message);
    }
  }

  function renderReopen(note) {
    $('#chiLock').replaceChildren(
      note ? el('div', { class: 'warn' }, note) : '',
      el('div', { class: 'chi-lock-h' }, el('span', { class: 'kpi-ic' }, icon('i-lock')), el('div', {},
        el('h3', {}, 'القاعدة مخفية'),
        el('p', { class: 'muted' }, 'البيانات مخفية مؤقتاً. اضغط «عرض البيانات» لإظهارها — دون كلمة مرور.'))),
      el('div', { class: 'chi-lock-fields' }, el('button', { class: 'btn primary', type: 'button', onclick: openStore }, icon('i-lock'), el('span', {}, 'عرض البيانات'))));
  }

  function renderLegacyUnlock() {
    const pass = el('input', { type: 'password', id: 'chiPass', autocomplete: 'current-password', placeholder: 'كلمة المرور السابقة', required: true });
    const msg = el('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
    const form = el('form', { class: 'chi-lock-form', onsubmit: async (e) => {
      e.preventDefault(); msg.className = 'status'; msg.textContent = '...';
      try { await S.migrate(pass.value); }
      catch (err) { msg.className = 'status err'; msg.textContent = err.message === 'wrong-passphrase' ? 'كلمة المرور غير صحيحة.' : 'تعذّر الترحيل: ' + err.message; }
    } },
      el('div', { class: 'chi-lock-fields' }, pass,
        el('button', { class: 'btn primary', type: 'submit' }, icon('i-lock'), el('span', {}, 'ترحيل وإلغاء الرمز'))),
      msg);
    $('#chiLock').replaceChildren(
      el('div', { class: 'chi-lock-h' }, el('span', { class: 'kpi-ic' }, icon('i-lock')), el('div', {},
        el('h3', {}, 'قاعدة محمية برمز سابق'),
        el('p', { class: 'muted' }, 'هذه القاعدة أُنشئت برمز سابق. أدخله مرة أخيرة لترحيل بياناتك إلى وضع بدون رمز، أو ابدأ قاعدة جديدة فارغة.'))),
      form,
      el('div', { class: 'chi-lock-fields' }, el('button', { class: 'btn', type: 'button', onclick: async () => { if (confirm(t('سيُحذف كل ما في القاعدة الحالية نهائياً وتبدأ قاعدة جديدة بدون رمز. متابعة؟'))) await S.wipe(); } }, el('span', {}, 'ابدأ قاعدة جديدة بدون رمز'))));
  }

  async function onStoreChange(state) {
    const open = state === 'unlocked';
    $('#chiLock').hidden = open;
    $('#chiBody').hidden = !open;
    if (open) {
      st.records = await S.all();
      renderAll();
    } else {
      if (st.queue) { st.queue.stop(); st.queue = null; st.run = null; }
      st.records = []; st.roster = null; st.book = null;
      $('#chiTable').replaceChildren(); $('#chiRoster').replaceChildren();
      renderReopen(state === 'timeout' ? 'أُخفيت البيانات تلقائياً لعدم الاستخدام.' : '');
    }
  }

  /* ============================== roster upload ============================== */
  async function onFile(file) {
    const status = $('#chiStatus');
    status.className = 'status'; status.textContent = 'جاري قراءة الملف...';
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: true, dense: false });
      st.book = E.readWorkbook(XLSX, wb);
      st.fileName = file.name; st.overrides = {};
      buildRoster();
      status.textContent = '';
      await S.audit('file.load', { file: file.name.replace(/\.[^.]+$/, '').slice(0, 60), count: st.roster.counts.rows });
    } catch (e) {
      status.className = 'status err';
      status.textContent = 'تعذّرت قراءة الملف: ' + (e.message || e);
    }
  }

  function buildRoster() {
    st.roster = C.buildRoster(st.book, E, st.overrides);
    renderRoster();
  }

  function colSelect(sheet, which, current) {
    const s = el('select', { 'aria-label': which === 'id' ? 'عمود رقم الهوية' : 'عمود الاسم', onchange: () => {
      st.overrides[sheet.name] = { ...(st.overrides[sheet.name] || {}), [which]: Number(s.value) };
      buildRoster();
    } }, el('option', { value: '-1' }, '— غير موجود —'), sheet.headers.map((h, i) => keep(el('option', { value: String(i) }, h || `(عمود ${i + 1})`))));
    s.value = String(current);
    return s;
  }

  function renderRoster() {
    const R = st.roster, box = $('#chiRoster');
    const c = R.counts;
    const issues = [];
    if (c.duplicateRows) issues.push(`${fmtN(c.duplicateRows)} صفاً مكرراً لنفس رقم الهوية — يُستعلم عن كل رقم مرة واحدة وتُربط النتيجة بجميع صفوفه.`);
    if (c.missingId) issues.push(`${fmtN(c.missingId)} صفاً بدون رقم هوية — لا يُستعلم عنها.`);
    if (c.invalidId) issues.push(`${fmtN(c.invalidId)} صفاً برقم غير صالح (ليس 10 أرقام يبدأ بـ 1 أو 2) — لا يُستعلم عنها.`);
    if (c.nameConflicts) issues.push(`${fmtN(c.nameConflicts)} رقماً مسجلاً بأكثر من اسم — تُعرض الأسماء كلها للمراجعة.`);
    if (c.checksumWarnings) issues.push(`${fmtN(c.checksumWarnings)} رقماً لا يطابق خانة التحقق — سيُرسل كما هو وقد يعود «غير موجود».`);
    const noId = R.sheets.filter((s) => s.idCol < 0 && s.headers.length);
    const sheetsTbl = el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['الورقة', 'صف العناوين', 'عمود الاسم', 'عمود رقم الهوية / الإقامة', 'الصفوف'].map((h) => el('th', {}, h)))),
      el('tbody', {}, R.sheets.map((s) => el('tr', {},
        el('td', {}, keep(el('bdi', {}, s.name)), s.hidden ? ' (مخفية)' : ''),
        el('td', { class: 'num' }, s.headerRow ?? '—'),
        el('td', {}, s.headers.length ? colSelect(s, 'name', s.nameCol) : '—'),
        el('td', {}, s.headers.length ? colSelect(s, 'id', s.idCol) : '—'),
        el('td', { class: 'num' }, fmtN(s.rows)))))));
    const prev = R.people.slice(0, 200);
    const prevTbl = el('div', { class: 'tscroll chi-prev' }, el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['#', 'الاسم', 'رقم الهوية / الإقامة', 'النوع', 'عدد الصفوف'].map((h) => el('th', {}, h)))),
      el('tbody', {}, prev.map((p, i) => el('tr', {},
        el('td', { class: 'num' }, i + 1),
        el('td', {}, keep(el('bdi', {}, p.names.join(' / ') || '—'))),
        el('td', { class: 'num' }, keep(el('bdi', {}, st.showIds ? p.id : C.maskId(p.id)))),
        el('td', {}, p.kind === 'citizen' ? 'هوية وطنية' : 'إقامة'),
        el('td', { class: 'num' }, fmtN(p.sources.length)))))));
    box.replaceChildren(
      el('div', { class: 'chi-roster-h' },
        el('div', {}, el('h3', {}, 'معاينة المراجعين'), el('p', { class: 'muted' }, keep(el('bdi', {}, st.fileName)), ` — ${fmtN(c.rows)} صفاً، ${fmtN(c.unique)} رقماً فريداً صالحاً للاستعلام`)),
        el('div', { class: 'chi-roster-act' },
          el('button', { class: 'btn', type: 'button', id: 'chiAiCols', onclick: aiColumns, title: 'يُرسل عناوين الأعمدة فقط — لا تُرسل أي أسماء أو أرقام' }, icon('i-spark'), el('span', {}, 'اقتراح الأعمدة بالذكاء الاصطناعي')),
          el('button', { class: 'btn primary', type: 'button', id: 'chiAdd', disabled: !R.people.length || undefined, onclick: addRoster }, icon('i-plus'), el('span', {}, 'حفظ القائمة في القاعدة')))),
      noId.length ? el('div', { class: 'warn' }, el('strong', {}, icon('i-alert'), 'لم يُعثر على عمود رقم الهوية في: '), noId.map((s, i) => [i ? '، ' : '', keep(el('bdi', {}, s.name))]), ' — اختر العمود يدوياً من الجدول.') : '',
      sheetsTbl,
      issues.length ? el('div', { class: 'warn' }, el('strong', {}, icon('i-alert'), 'ملاحظات على البيانات'), el('ul', {}, issues.map((x) => el('li', {}, x)))) : '',
      prevTbl,
      R.people.length > prev.length ? el('p', { class: 'muted' }, `تُعرض أول ${fmtN(prev.length)} من ${fmtN(R.people.length)}.`) : '');
  }

  /** Groq suggests the name/ID columns from header text only (no cell values, no IDs). */
  async function aiColumns() {
    const btn = $('#chiAiCols'), status = $('#chiStatus');
    if (!window.NspAi || !window.NspAi.hasKey()) { status.className = 'status err'; status.textContent = 'أدخل مفتاح Groq من صفحة «المساعد الذكي» ← إعدادات الاتصال أولاً.'; return; }
    btn.disabled = true; status.className = 'status'; status.textContent = 'جاري تحليل عناوين الأعمدة...';
    try {
      const sheets = st.book.sheets.filter((s) => s.headers.length).map((s) => ({ sheet: s.name, headers: s.headers.map((h, i) => ({ i, h })) }));
      const body = {
        model: window.NspAi.model(), temperature: 0, response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You map spreadsheet column headers (Arabic or English) to fields. For each sheet return the index of the column holding the person name and the index of the column holding the Saudi national ID / iqama / residence number. Use -1 when absent. Answer JSON only: {"sheets":[{"sheet":"...","name":-1,"id":-1}]}.' },
          { role: 'user', content: JSON.stringify(sheets) },
        ],
      };
      const data = await window.NspAi.groq('/chat/completions', body);
      const ans = JSON.parse(data.choices[0].message.content);
      let n = 0;
      for (const a of ans.sheets || []) {
        const sh = st.book.sheets.find((s) => s.name === a.sheet);
        if (!sh) continue;
        const ok = (i) => Number.isInteger(i) && i >= -1 && i < sh.headers.length;
        if (ok(a.name) && ok(a.id)) { st.overrides[sh.name] = { name: a.name, id: a.id }; n++; }
      }
      buildRoster();
      status.textContent = `طُبّق اقتراح الذكاء الاصطناعي على ${fmtN(n)} ورقة — راجع الأعمدة قبل الحفظ.`;
    } catch (e) {
      status.className = 'status err'; status.textContent = e.message || String(e);
    } finally { const b = $('#chiAiCols'); if (b) b.disabled = false; }
  }

  /** Merge the roster into the encrypted store: existing results are kept, new people start as pending. */
  async function addRoster() {
    const map = byId(), now = new Date().toISOString(), changed = [];
    let added = 0;
    for (const p of st.roster.people) {
      const old = map.get(p.id);
      const sources = p.sources.map((s) => ({ file: st.fileName, sheet: s.sheet, row: s.row }));
      if (old) {
        const names = [...new Set([...(old.names || []), ...p.names])];
        const srcKey = (s) => s.file + '|' + s.sheet + '|' + s.row;
        const seen = new Set((old.sources || []).map(srcKey));
        const rec = { ...old, names, name: old.name || p.name, sources: [...(old.sources || []), ...sources.filter((s) => !seen.has(srcKey(s)))] };
        map.set(p.id, rec); changed.push(rec);
      } else {
        const rec = { id: p.id, kind: p.kind, checksum: p.checksum, name: p.name, names: p.names, sources, addedAt: now, state: 'pending', attempts: 0, result: null, checkedAt: null, lastError: null };
        map.set(p.id, rec); changed.push(rec); added++;
      }
    }
    await S.putMany(changed);
    st.records = [...map.values()];
    await S.audit('roster.save', { count: changed.length });
    $('#chiStatus').className = 'status';
    $('#chiStatus').textContent = `حُفظ ${fmtN(changed.length)} مراجعاً في القاعدة المشفّرة (${fmtN(added)} جديد، ${fmtN(changed.length - added)} موجود مسبقاً).`;
    st.roster = null; $('#chiRoster').replaceChildren(); $('#chiFile').value = '';
    renderAll();
  }

  /* ============================== verification queue ============================== */
  const accessKey = () => { try { return sessionStorage.getItem(SS_KEY) || ''; } catch (e) { return ''; } };

  async function verifyOne(item) {
    let r;
    try {
      r = await fetch(API + 'verify', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-platform-key': accessKey() }, body: JSON.stringify({ idNumber: item.key }) });
    } catch (e) {
      throw new C.VerifyError('network', { code: 'network', retryable: true });
    }
    let body = null; try { body = await r.json(); } catch (e) { /* not json */ }
    if (!r.ok) throw C.errorFromResponse(r.status, body, r.headers.get('retry-after'));
    try { return C.normalizeResult(body); } // anything that is not a well-formed official answer is a failure
    catch (e) { throw new C.VerifyError('invalid-result', { code: 'invalid-result', retryable: false }); }
  }

  function eligible(rec, refreshOld) {
    const o = C.outcomeOf(rec);
    if (o === 'pending' || o === 'failed') return true;
    if (!refreshOld) return false;
    const age = Date.now() - new Date(rec.checkedAt || 0).getTime();
    return age > Number($('#chiCacheH').value || 24) * 3600 * 1000;
  }

  async function startRun() {
    setRunMsg('', false);
    if (!st.server || !st.server.configured) { await loadStatus(); if (!st.server.configured) return; }
    if (!accessKey()) { $('#chiAccess').focus(); setRunMsg('أدخل مفتاح الوصول للمنصة أولاً.', true); return; }
    const refresh = $('#chiRefresh').checked;
    const todo = st.records.filter((r) => eligible(r, refresh));
    if (!todo.length) { setRunMsg('لا توجد أرقام تحتاج إلى استعلام.', false); return; }
    const map = byId();
    const lim = st.server.limits || {};
    st.run = { total: todo.length, done: 0, ok: 0, failed: 0, startedAt: Date.now() };
    st.queue = new C.VerifyQueue({
      concurrency: Math.min(Number($('#chiConc').value) || 1, lim.concurrency || 1),
      minIntervalMs: lim.minIntervalMs ?? 1000,
      maxAttempts: 3,
      worker: verifyOne,
      hooks: {
        onStart: (item) => { const r = map.get(item.key); if (r) r.state = 'running'; },
        onDone: async (item, res) => {
          const r = map.get(item.key);
          Object.assign(r, { result: res, state: 'done', checkedAt: res.checkedAt || new Date().toISOString(), lastError: null, attempts: (r.attempts || 0) + 1 });
          await S.put(r);
          await S.audit('verify', { idMasked: C.maskId(r.id), outcome: C.outcomeOf(r) });
          st.run.done++; st.run.ok++; tick();
        },
        onFail: async (item, err, willRetry) => {
          const r = map.get(item.key);
          Object.assign(r, { state: willRetry ? 'retrying' : 'failed', lastError: err.code, attempts: (r.attempts || 0) + 1, lastTriedAt: new Date().toISOString() });
          await S.put(r);
          if (!willRetry) { await S.audit('verify', { idMasked: C.maskId(r.id), outcome: 'failed', code: err.code }); st.run.done++; st.run.failed++; }
          tick();
        },
        onFatal: (err) => {
          const m = err.code === 'CHI_NOT_CONFIGURED' ? 'توقف الاستعلام: الربط الرسمي غير مفعّل على الخادم.'
            : err.status === 401 ? 'توقف الاستعلام: مفتاح الوصول للمنصة غير صحيح.'
            : 'توقف الاستعلام: ' + err.message;
          S.audit('run.stopped', { code: err.code });
          setRunMsg(m, true); updateControls();
          if (err.code === 'CHI_NOT_CONFIGURED') loadStatus();
        },
      },
    });
    st.queue.add(todo.map((r) => ({ key: r.id })));
    await S.audit('run.start', { count: todo.length });
    setRunMsg('', false); updateControls(); tick();
    await st.queue.start();
    if (st.queue && !st.queue.fatalError && !st.queue.paused) {
      await S.audit('run.end', { count: st.run.ok });
      setRunMsg(`اكتمل: ${fmtN(st.run.ok)} استعلاماً ناجحاً، ${fmtN(st.run.failed)} فاشلاً.`, false);
      st.queue = null;
    }
    updateControls(); renderAll();
  }

  function pauseRun() { if (st.queue) { st.queue.pause(); setRunMsg('أُوقف الاستعلام مؤقتاً — الطلبات الجارية تكتمل ثم يتوقف.', false); updateControls(); } }
  function resumeRun() { if (st.queue) { setRunMsg('', false); st.queue.start(); updateControls(); } }

  // network loss → pause; back online → continue where it stopped (pending items stay saved as pending)
  window.addEventListener('offline', () => { if (st.queue && !st.queue.paused) { st.queue.pause(); st.autoPaused = true; setRunMsg('انقطع الاتصال — سيُستأنف الاستعلام تلقائياً عند عودته.', true); updateControls(); } });
  window.addEventListener('online', () => { if (st.queue && st.autoPaused) { st.autoPaused = false; resumeRun(); } });

  function setRunMsg(m, err) { const s = $('#chiRunMsg'); s.className = 'status' + (err ? ' err' : ''); s.textContent = m; }

  let tickT = 0;
  function tick() {
    const now = Date.now();
    if (now - tickT < 250) { clearTimeout(tick.t); tick.t = setTimeout(tick, 260); return; }
    tickT = now;
    renderProgress(); renderKpis();
    if (st.run && (st.run.done % 25 === 0 || st.queue === null)) renderTable();
  }

  function renderProgress() {
    const p = $('#chiProgress');
    if (!st.run) { p.hidden = true; return; }
    p.hidden = false;
    const pct = st.run.total ? Math.round((st.run.done / st.run.total) * 100) : 0;
    const el2 = (Date.now() - st.run.startedAt) / 1000;
    const eta = st.run.done ? Math.round((el2 / st.run.done) * (st.run.total - st.run.done)) : null;
    $('#chiBar').style.width = pct + '%';
    $('#chiBar').parentElement.setAttribute('aria-valuenow', String(pct));
    $('#chiProgTxt').textContent = `${fmtN(st.run.done)} / ${fmtN(st.run.total)} (${pct}%) — ناجح ${fmtN(st.run.ok)} · فاشل ${fmtN(st.run.failed)}` + (eta !== null && st.run.done < st.run.total ? ` — المتبقي تقريباً ${fmtN(Math.max(1, Math.ceil(eta / 60)))} دقيقة` : '');
  }

  function updateControls() {
    const running = !!(st.queue && !st.queue.paused);
    const paused = !!(st.queue && st.queue.paused && st.queue.pending);
    const configured = !!(st.server && st.server.configured);
    const pending = st.records.filter((r) => ['pending', 'failed'].includes(C.outcomeOf(r))).length;
    const start = $('#chiStart');
    start.disabled = !configured || running || paused || !st.records.length;
    start.title = configured ? '' : 'الاستعلام غير متاح حتى تفعيل الربط الرسمي';
    $('#chiStartLbl').textContent = pending && st.records.length - pending ? `متابعة الاستعلام (${fmtN(pending)} متبقٍ)` : 'بدء الاستعلام';
    $('#chiPause').hidden = !running;
    $('#chiResume').hidden = !paused;
  }

  /* ============================== dashboard, table, export ============================== */
  function renderKpis() {
    const s = C.stats(st.records);
    const k = (ic, label, v, d, cls) => el('div', { class: 'kpi' + (cls ? ' ' + cls : '') }, el('span', { class: 'kpi-ic' + (cls === 'bad' ? ' alert' : '') }, icon(ic)), el('div', { class: 'v' }, v), el('div', { class: 'l' }, label), d ? el('div', { class: 'd' }, d) : '');
    $('#chiKpis').replaceChildren(
      k('i-users', 'إجمالي المراجعين', fmtN(s.total), 'أرقام هوية فريدة في القاعدة'),
      k('i-shield', 'لديهم تأمين ساري', fmtN(s.active)),
      k('i-cal', 'تأمين منتهي', fmtN(s.expired)),
      k('i-x', 'لا يوجد تأمين', fmtN(s.not_found)),
      k('i-check', 'استعلامات ناجحة', fmtN(s.succeeded)),
      k('i-alert', 'استعلامات فاشلة', fmtN(s.failed), null, s.failed ? 'bad' : ''),
      k('i-pulse', 'نسبة الإنجاز', s.completion + '%', `${fmtN(s.pending)} لم يُستعلم عنها بعد`));
    const counts = { all: s.total, active: s.active, expired: s.expired, not_found: s.not_found, failed: s.failed, pending: s.pending };
    document.querySelectorAll('#chiFilters button').forEach((b) => { b.querySelector('.count').textContent = fmtN(counts[b.dataset.f]); });
  }

  function filtered() {
    const q = st.q.trim().toLowerCase();
    return st.records.filter((r) => {
      if (st.filter !== 'all' && C.outcomeOf(r) !== st.filter) return false;
      if (st.nat !== 'all') { const d = String(r.id || '')[0]; const kind = d === '1' ? 'citizen' : d === '2' ? 'resident' : null; if (kind !== st.nat) return false; }
      if (!q) return true;
      const f = (r.result && r.result.fields) || {};
      return [r.id, ...(r.names || []), f.insurer, f.policyNumber, f.memberName].some((v) => v && String(v).toLowerCase().includes(q));
    });
  }

  const PAGE = 100;
  function renderTable() {
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    st.page = Math.min(st.page, pages - 1);
    const slice = rows.slice(st.page * PAGE, st.page * PAGE + PAGE);
    const badge = (o) => el('span', { class: 'pill chi-o-' + o }, C.OUTCOMES[o]);
    const tbl = el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['الاسم', 'رقم الهوية / الإقامة', 'شركة التأمين', 'رقم الوثيقة', 'حالة التأمين', 'تاريخ البداية', 'تاريخ الانتهاء', 'الفئة', 'نتيجة الاستعلام', 'تاريخ التحقق', ''].map((h) => el('th', {}, h)))),
      el('tbody', {}, slice.map((r) => {
        const f = (r.result && r.result.fields) || {};
        const o = C.outcomeOf(r);
        const v = (x) => (x ? keep(el('bdi', {}, x)) : '');
        return el('tr', {},
          el('td', {}, keep(el('bdi', {}, (r.names && r.names.join(' / ')) || r.name || '—'))),
          el('td', { class: 'num' }, keep(el('bdi', {}, st.showIds ? r.id : C.maskId(r.id)))),
          el('td', {}, v(f.insurer)), el('td', {}, v(f.policyNumber)), el('td', {}, v(f.status)),
          el('td', {}, v(f.startDate)), el('td', {}, v(f.endDate)), el('td', {}, v(f.class)),
          el('td', {}, badge(o), r.state === 'running' ? ' …' : '', o === 'failed' && r.lastError ? el('small', { class: 'muted' }, ' ', errLabel(r.lastError)) : ''),
          el('td', { class: 'num' }, keep(el('bdi', {}, fmtDT(r.checkedAt || r.lastTriedAt)))),
          el('td', { class: 'chi-rowact' },
            (() => {
              const done = r.result && r.result.manual;
              return el('button', {
                class: 'btn small' + (done ? ' chi-done' : ''),
                type: 'button',
                title: done ? 'تم الاستعلام اليدوي — اضغط للتعديل' : 'استعلام يدوي من صفحة المجلس',
                onclick: () => manualVerify(r),
              }, done ? '✓ تم (تعديل)' : (o === 'pending' || o === 'failed' ? 'استعلام يدوي' : 'تعديل يدوي'));
            })(),
            el('button', { class: 'btn small', type: 'button', onclick: () => showRecord(r) }, 'التفاصيل')));
      })));
    $('#chiTable').replaceChildren(
      rows.length ? el('div', { class: 'tscroll' }, tbl) : el('p', { class: 'muted chi-empty' }, st.records.length ? 'لا توجد سجلات مطابقة للتصفية.' : 'لا توجد بيانات بعد — ارفع ملف المراجعين أعلاه.'),
      pages > 1 ? el('div', { class: 'pager' },
        el('button', { class: 'btn small', type: 'button', disabled: st.page === 0 || undefined, onclick: () => { st.page--; renderTable(); } }, 'السابق'),
        el('span', {}, `${fmtN(st.page + 1)} / ${fmtN(pages)}`),
        el('button', { class: 'btn small', type: 'button', disabled: st.page >= pages - 1 || undefined, onclick: () => { st.page++; renderTable(); } }, 'التالي')) : '');
    $('#chiInfo').textContent = `${fmtN(rows.length)} سجل`;
  }

  function showRecord(r) {
    S.audit('record.view', { idMasked: C.maskId(r.id) });
    const f = (r.result && r.result.fields) || {};
    const kv = (label, val) => el('div', {}, el('span', {}, label), val ? keep(el('bdi', {}, val)) : el('em', { class: 'empty-cell' }, 'غير متوفر في الرد'));
    const body = [];
    if (r.result) {
      body.push(el('div', { class: 'kv' }, C.RESULT_FIELDS.map((x) => kv(x.label, f[x.key])), (r.result.extra || []).map((x) => kv(x.label, x.value)),
        kv('مصدر الرد', r.result.source), kv('تاريخ التحقق', fmtDT(r.checkedAt))));
    } else {
      body.push(el('p', { class: 'muted' }, r.lastError ? `فشل الاستعلام: ${errLabel(r.lastError)} — عدد المحاولات ${fmtN(r.attempts)}.` : 'لم يُستعلم عن هذا الرقم بعد.'));
    }
    body.push(el('h3', {}, 'الصفوف المرتبطة في الملفات'), el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['الملف', 'الورقة', 'رقم الصف'].map((h) => el('th', {}, h)))),
      el('tbody', {}, (r.sources || []).map((s) => el('tr', {}, el('td', {}, keep(el('bdi', {}, s.file || ''))), el('td', {}, keep(el('bdi', {}, s.sheet))), el('td', { class: 'num' }, s.row)))))));
    $('#dlgTitle').replaceChildren(keep(el('bdi', {}, r.name || '—')), ' — ', keep(el('bdi', {}, r.id)));
    $('#dlgBody').replaceChildren(...body);
    $('#dlg').showModal();
  }

  /* ============================== assisted manual verification ==============================
     The employee runs the lookup on the official CHI page (solving the CAPTCHA and consenting there),
     then records what they read. The platform never submits that page or bypasses its verification. */
  async function manualVerify(r, openPage = true) {
    let copied = true;
    try { await navigator.clipboard.writeText(r.id); } catch (e) { copied = false; }
    if (openPage) window.open(CHI_URL, 'chi_official', 'noopener');
    toast(copied ? 'تم نسخ رقم الهوية — الصقه في صفحة المجلس (Ctrl+V)' : 'افتح صفحة المجلس وأدخل الرقم يدوياً');
    openManualForm(r);
  }

  function toast(text) {
    const n = el('div', { class: 'chi-toast' }, text);
    document.body.appendChild(n);
    requestAnimationFrame(() => n.classList.add('show'));
    setTimeout(() => { n.classList.remove('show'); setTimeout(() => n.remove(), 300); }, 2200);
  }

  /* pdf.js is loaded only when the employee drops a result PDF (not inlined, not on every page load). */
  let _pdfjs = null;
  function loadPdfjs() {
    if (_pdfjs) return _pdfjs;
    _pdfjs = new Promise((resolve, reject) => {
      if (window.pdfjsLib) return resolve(window.pdfjsLib);
      if (location.protocol === 'file:') return reject(new Error('offline'));
      const s = document.createElement('script');
      s.src = 'vendor/pdf.min.js';
      s.onload = () => { try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'; resolve(window.pdfjsLib); } catch (e) { reject(e); } };
      s.onerror = () => reject(new Error('load-failed'));
      document.head.appendChild(s);
    });
    return _pdfjs;
  }
  async function pdfToText(file) {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let text = '';
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      const rows = {};
      for (const it of content.items) { const y = Math.round(it.transform[5]); (rows[y] = rows[y] || []).push(it.str); }
      text += Object.keys(rows).map(Number).sort((a, b) => b - a).map((y) => rows[y].join(' ')).join('\n') + '\n';
    }
    // NFKC folds Arabic presentation forms (ﺔﻛﺮﺷ…) back to base letters; fidelity still depends on the PDF's encoding.
    try { text = text.normalize('NFKC'); } catch (e) { /* older engines */ }
    return text;
  }

  /* Remembers the chosen Downloads-folder handle across reloads, so the employee picks the folder only once ever;
     later sessions need at most a single "allow" (requestPermission), not the folder-navigation dialog again. */
  function dlHandle(method, val) {
    return new Promise((resolve) => {
      let r;
      try { r = indexedDB.open('nsp-chi-fs', 1); } catch (e) { return resolve(null); }
      r.onupgradeneeded = () => r.result.createObjectStore('h');
      r.onerror = () => resolve(null);
      r.onsuccess = () => {
        const db = r.result;
        try {
          const tx = db.transaction('h', method === 'get' ? 'readonly' : 'readwrite');
          const os = tx.objectStore('h');
          if (method === 'get') { const g = os.get('downloads'); g.onsuccess = () => resolve(g.result || null); g.onerror = () => resolve(null); }
          else { os.put(val, 'downloads'); tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); }
        } catch (e) { resolve(method === 'get' ? null : false); }
      };
    });
  }

  function startManualWalk() {
    const list = filtered().filter((r) => ['pending', 'failed'].includes(C.outcomeOf(r)));
    if (!list.length) { setRunMsg('لا توجد أرقام تنتظر الاستعلام اليدوي ضمن التصفية الحالية.', false); return; }
    st.walk = { list, ix: 0 };
    manualVerify(list[0]);
  }

  function openManualForm(r) {
    const f = (r.result && r.result.fields) || {};
    const cur = r.result ? C.outcomeOf(r) : 'active';
    const outcome = el('select', { id: 'mOutcome' }, [['active', 'تأمين ساري'], ['expired', 'تأمين منتهي'], ['not_found', 'لا يوجد تأمين']].map(([v, l]) => el('option', { value: v, selected: v === cur || undefined }, l)));
    const field = (key, label) => el('label', { class: 'chi-mfield' }, el('span', {}, label), el('input', { type: 'text', 'data-k': key, value: f[key] || '', autocomplete: 'off' }));
    const grid = el('div', { class: 'chi-mgrid' }, [['insurer', 'شركة التأمين'], ['policyNumber', 'رقم الوثيقة'], ['status', 'حالة التأمين (كما تظهر)'], ['startDate', 'تاريخ البداية'], ['endDate', 'تاريخ الانتهاء'], ['class', 'الفئة'], ['network', 'الشبكة الطبية'], ['coverage', 'بيانات التغطية']].map(([k, l]) => field(k, l)));
    const syncGrid = () => { grid.hidden = outcome.value === 'not_found'; };
    outcome.addEventListener('change', syncGrid); syncGrid();
    const msg = el('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
    const idx = st.walk ? st.walk.ix : -1;
    // paste-and-sort, or drop the downloaded PDF: the employee obtains the result from CHI; the platform only sorts it.
    const paste = el('textarea', { id: 'mPaste', class: 'chi-paste', rows: '3', placeholder: 'الصق هنا نتيجة صفحة المجلس كاملة (أو اسحب ملف PDF)، ثم اضغط «فرز وتعبئة» — تُملأ الحقول تلقائياً للمراجعة.' });
    const applyParsed = (text, from) => {
      const { outcome: o, fields: fl, matched } = C.parseResultText(text);
      if (!matched.length && !o) { msg.className = 'status err'; msg.textContent = 'تعذّر تمييز الحقول من ' + (from || 'النص') + ' — اكتبها يدوياً أو انسخ جدول النتيجة كاملاً.'; return; }
      grid.querySelectorAll('input[data-k]').forEach((i) => { const k = i.getAttribute('data-k'); if (fl[k]) i.value = fl[k]; });
      if (o) { outcome.value = o; syncGrid(); }
      msg.className = 'status'; msg.textContent = `عُبّئ ${fmtN(matched.length)} حقلاً تلقائياً${o ? ' وحُدِّدت الحالة' : ''} — راجعها قبل الحفظ.`;
    };
    const readPdf = async (file) => {
      if (!file) return;
      msg.className = 'status'; msg.textContent = 'جاري قراءة ملف PDF...';
      try {
        const text = await pdfToText(file);
        paste.value = text; // always show what was read — the employee can correct it or read values off it
        applyParsed(text, 'ملف PDF');
      } catch (e) { msg.className = 'status err'; msg.textContent = e.message === 'offline' ? 'قراءة PDF تعمل على الموقع فقط — الصق النص هنا في النسخة المحلية.' : 'تعذّرت قراءة ملف PDF — انسخ النص من الملف والصقه.'; }
    };
    const pdfInput = el('input', { type: 'file', id: 'mPdf', accept: '.pdf,application/pdf', class: 'chi-pdf-input', onchange: (e) => readPdf(e.target.files[0]) });
    const sortBtn = el('button', { class: 'btn', type: 'button', onclick: () => applyParsed(paste.value) }, icon('i-merge'), el('span', {}, 'فرز وتعبئة'));
    const pdfBtn = el('label', { class: 'btn', for: 'mPdf', title: 'اقرأ نتيجة التأمين من ملف PDF نزّلته من الموقع' }, icon('i-xls'), el('span', {}, 'قراءة PDF'), pdfInput);
    // Pick the Downloads folder once (Chrome requires a user-chosen folder; there is no "grant Downloads" shortcut).
    // The handle is remembered across reloads, so later sessions need at most a single "allow", then one click pulls the newest PDF.
    const ensureDir = async () => {
      if (st.dlDir) return st.dlDir;
      const saved = await dlHandle('get');
      if (saved && saved.queryPermission) {
        let p = await saved.queryPermission({ mode: 'read' });
        if (p !== 'granted' && saved.requestPermission) p = await saved.requestPermission({ mode: 'read' }); // a single "allow", not the folder dialog
        if (p === 'granted') { st.dlDir = saved; return saved; }
      }
      // first time ever (or access revoked) → the browser needs the employee to choose the folder once
      msg.className = 'status'; msg.textContent = 'اختر مجلد «التنزيلات» مرة واحدة فقط — ستتذكّره المنصة بعد ذلك.';
      const dir = await window.showDirectoryPicker({ id: 'chi-downloads', startIn: 'downloads', mode: 'read' });
      st.dlDir = dir; await dlHandle('set', dir);
      return dir;
    };
    const importLatest = async () => {
      if (!window.showDirectoryPicker) { msg.className = 'status err'; msg.textContent = 'هذا المتصفح لا يدعم الربط بمجلد التنزيلات — استخدم السحب أو «قراءة PDF».'; return; }
      try {
        const dir = await ensureDir();
        if (!dir) { msg.className = 'status err'; msg.textContent = 'لم يُسمح بقراءة المجلد.'; return; }
        msg.className = 'status'; msg.textContent = 'جاري البحث عن آخر ملف PDF في مجلد التنزيلات...';
        let newest = null;
        for await (const [name, h] of dir.entries()) {
          if (h.kind !== 'file' || !/\.pdf$/i.test(name)) continue;
          const file = await h.getFile();
          if (!newest || file.lastModified > newest.lastModified) newest = file;
        }
        if (!newest) { msg.className = 'status err'; msg.textContent = 'لا يوجد ملف PDF في المجلد — نزّل النتيجة أولاً.'; return; }
        await readPdf(newest);
      } catch (e) {
        if (e && e.name === 'AbortError') return; // the employee closed the folder picker
        st.dlDir = null; msg.className = 'status err'; msg.textContent = 'تعذّر الوصول لمجلد التنزيلات — استخدم السحب أو «قراءة PDF».';
      }
    };
    const importBtn = window.showDirectoryPicker
      ? el('button', { class: 'btn', type: 'button', title: 'اختر مجلد التنزيلات مرة واحدة، ثم تُسحب أحدث نتيجة PDF بضغطة', onclick: importLatest }, icon('i-download'), el('span', {}, 'استيراد آخر PDF نُزِّل'))
      : '';
    ['dragover', 'dragenter'].forEach((ev) => paste.addEventListener(ev, (e) => { e.preventDefault(); paste.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => paste.addEventListener(ev, (e) => { e.preventDefault(); paste.classList.remove('over'); }));
    paste.addEventListener('drop', (e) => { const f = [...(e.dataTransfer.files || [])].find((x) => /pdf$/i.test(x.name) || x.type === 'application/pdf'); if (f) readPdf(f); });
    const save = async (closeAfter) => {
      const fields = {};
      grid.querySelectorAll('input[data-k]').forEach((i) => { if (i.value.trim()) fields[i.getAttribute('data-k')] = i.value.trim(); });
      const res = C.manualResult({ outcome: outcome.value, fields });
      Object.assign(r, { result: res, state: 'done', checkedAt: new Date().toISOString(), lastError: null, attempts: (r.attempts || 0) + 1 });
      await S.put(r);
      await S.audit('manual.verify', { idMasked: C.maskId(r.id), outcome: C.outcomeOf(r) });
      renderAll();
      if (closeAfter) $('#dlg').close();
      return true;
    };
    const next = async () => {
      if (!(await save(false))) return;
      if (st.walk && st.walk.ix < st.walk.list.length - 1) { st.walk.ix++; const nx = st.walk.list[st.walk.ix]; $('#dlg').close(); manualVerify(nx); }
      else { st.walk = null; $('#dlg').close(); setRunMsg('اكتمل الاستعلام اليدوي للقائمة.', false); }
    };
    const actions = el('div', { class: 'chi-mact' },
      el('button', { class: 'btn', type: 'button', onclick: () => manualVerify(r) }, icon('i-globe'), el('span', {}, 'نسخ الرقم وفتح صفحة المجلس')),
      el('span', { class: 'chi-run-sp' }),
      st.walk ? el('button', { class: 'btn primary', type: 'button', onclick: next }, el('span', {}, `حفظ والتالي (${fmtN(idx + 1)}/${fmtN(st.walk.list.length)})`)) : '',
      el('button', { class: st.walk ? 'btn' : 'btn primary', type: 'button', onclick: () => save(true) }, el('span', {}, 'حفظ النتيجة')));
    const body = el('div', { onkeydown: (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); st.walk ? next() : save(true); }
      else if (!typing && ['1', '2', '3'].includes(e.key)) { outcome.value = { 1: 'active', 2: 'expired', 3: 'not_found' }[e.key]; syncGrid(); }
    } },
      el('p', { class: 'muted' }, 'استعلم من صفحة المجلس الرسمية (الرقم منسوخ في الحافظة)، حل رمز التحقق، ثم انسخ النتيجة والصقها بالأسفل أو اكتبها. المنصة لا ترسل الطلب نيابةً عنك ولا تتجاوز رمز التحقق.'),
      el('div', { class: 'chi-mrow' }, el('label', { class: 'chi-mfield' }, el('span', {}, 'نتيجة التأمين (أو اضغط 1 ساري · 2 منتهي · 3 لا يوجد)'), outcome)),
      el('div', { class: 'chi-paste-row' }, paste, el('div', { class: 'chi-paste-btns' }, sortBtn, pdfBtn, importBtn)),
      grid, msg, actions);
    $('#dlgTitle').replaceChildren(keep(el('bdi', {}, r.name || '—')), ' — ', keep(el('bdi', {}, st.showIds ? r.id : C.maskId(r.id))));
    $('#dlgBody').replaceChildren(body);
    $('#dlg').showModal();
    setTimeout(() => paste.focus(), 0);
  }

  async function exportXlsx() {
    const rows = filtered();
    if (!rows.length) return;
    const aoa = C.exportRows(rows);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [28, 16, 24, 18, 14, 14, 14, 16, 20, 22].map((w) => ({ wch: w }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: aoa[0].length - 1 } }) };
    for (let c = 0; c < aoa[0].length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c })];
      if (cell) cell.s = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '172C52' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } };
    }
    for (let r = 1; r < aoa.length; r++) { const cell = ws[XLSX.utils.encode_cell({ r, c: 1 })]; if (cell) { cell.t = 's'; cell.z = '@'; } }
    const s = C.stats(rows);
    const sum = XLSX.utils.aoa_to_sheet([
      ['المؤشر', 'العدد'], ['إجمالي المراجعين', s.total], ['تأمين ساري', s.active], ['تأمين منتهي', s.expired], ['لا يوجد تأمين', s.not_found],
      ['استعلامات ناجحة', s.succeeded], ['استعلامات فاشلة', s.failed], ['لم يُستعلم بعد', s.pending], ['نسبة الإنجاز %', s.completion],
      [], ['المصدر', 'خدمة مجلس الضمان الصحي عبر ربط المنصة الرسمي — لا توجد قيم مُقدّرة أو مُولّدة'], ['تاريخ التصدير', fmtDT(new Date().toISOString())]]);
    sum['!cols'] = [{ wch: 22 }, { wch: 60 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'نتائج التحقق');
    XLSX.utils.book_append_sheet(wb, sum, 'الملخص');
    const stamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `التحقق من التأمين الصحي - ${stamp}.xlsx`, { compression: true });
    await S.audit('export', { count: rows.length });
  }

  async function showAudit() {
    const rows = await S.auditLog(300);
    const L = { 'store.create': 'إنشاء القاعدة', 'store.unlock': 'فتح القاعدة', 'store.unlock_failed': 'محاولة فتح فاشلة', 'file.load': 'رفع ملف', 'roster.save': 'حفظ قائمة', 'run.start': 'بدء استعلام', 'run.end': 'انتهاء استعلام', 'run.stopped': 'توقف الاستعلام', verify: 'استعلام', 'manual.verify': 'استعلام يدوي', export: 'تصدير Excel', 'record.view': 'عرض سجل', 'records.clear': 'حذف السجلات' };
    $('#dlgTitle').textContent = 'سجل عمليات الاستعلام';
    $('#dlgBody').replaceChildren(el('p', { class: 'muted' }, 'يحفظ السجل آخر أربعة أرقام فقط من رقم الهوية، ولا يحفظ الأسماء أو بيانات التأمين.'),
      el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
        el('thead', {}, el('tr', {}, ['الوقت', 'العملية', 'الرقم', 'النتيجة', 'العدد', 'ملاحظة'].map((h) => el('th', {}, h)))),
        el('tbody', {}, rows.map((a) => el('tr', {}, el('td', { class: 'num' }, keep(el('bdi', {}, fmtDT(a.t)))), el('td', {}, L[a.action] || a.action), el('td', { class: 'num' }, keep(el('bdi', {}, a.id || ''))), el('td', {}, a.outcome ? C.OUTCOMES[a.outcome] || a.outcome : ''), el('td', { class: 'num' }, a.count ?? ''), el('td', {}, a.code ? errLabel(a.code) : keep(el('bdi', {}, a.file || ''))))))))
    );
    $('#dlg').showModal();
  }

  /** Statistical summary by Groq from aggregates only (counts per outcome and insurer — no names or IDs). */
  async function aiSummary() {
    const out = $('#chiAiOut');
    if (!window.NspAi || !window.NspAi.hasKey()) { out.hidden = false; out.textContent = t('أدخل مفتاح Groq من صفحة «المساعد الذكي» ← إعدادات الاتصال أولاً.'); return; }
    const s = C.stats(st.records);
    const ins = {};
    st.records.forEach((r) => { const v = r.result && r.result.fields.insurer; if (v) ins[v] = (ins[v] || 0) + 1; });
    const agg = { totals: s, byInsurer: Object.entries(ins).sort((a, b) => b[1] - a[1]).slice(0, 15) };
    out.hidden = false; out.textContent = '...';
    try {
      const lang = window.I18N && window.I18N.lang() === 'en' ? 'English' : 'Arabic';
      const data = await window.NspAi.groq('/chat/completions', { model: window.NspAi.model(), temperature: 0.2, messages: [
        { role: 'system', content: `You write a short statistical summary (max 8 bullet points, in ${lang}) of health-insurance verification results for a hospital. Use only the numbers given; do not invent any figure. Mention data gaps (pending/failed) when present.` },
        { role: 'user', content: JSON.stringify(agg) }] });
      out.textContent = data.choices[0].message.content;
    } catch (e) { out.textContent = e.message || String(e); }
  }

  function renderAll() { renderKpis(); renderTable(); renderProgress(); updateControls(); }

  /* ============================== wiring ============================== */
  function init() {
    if (!$('#v-chi')) return;
    $('#chiFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) onFile(f); });
    const drop = $('#chiDrop');
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f && S.unlocked) onFile(f); });
    $('#chiStart').addEventListener('click', startRun);
    $('#chiPause').addEventListener('click', pauseRun);
    $('#chiResume').addEventListener('click', resumeRun);
    $('#chiExport').addEventListener('click', exportXlsx);
    $('#chiAudit').addEventListener('click', showAudit);
    $('#chiManual').addEventListener('click', startManualWalk);
    $('#chiAiSum').addEventListener('click', aiSummary);
    $('#chiLockBtn').addEventListener('click', () => S.lock());
    $('#chiShowIds').addEventListener('change', (e) => { st.showIds = e.target.checked; renderTable(); if (st.roster) renderRoster(); });
    $('#chiSearch').addEventListener('input', (e) => { st.q = e.target.value; st.page = 0; renderTable(); });
    $('#chiNat').addEventListener('change', (e) => { st.nat = e.target.value; st.page = 0; renderTable(); });
    $('#chiFilters').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-f]'); if (!b) return;
      st.filter = b.dataset.f; st.page = 0;
      document.querySelectorAll('#chiFilters button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      renderTable();
    });
    $('#chiClear').addEventListener('click', async () => {
      if (st.queue && !st.queue.paused) return;
      if (!confirm(t('حذف جميع المراجعين ونتائج التحقق من القاعدة على هذا الجهاز؟ لا يمكن التراجع.'))) return;
      if (st.queue) { st.queue.stop(); st.queue = null; st.run = null; }
      await S.clearRecords(); st.records = []; renderAll();
    });
    const acc = $('#chiAccess');
    acc.value = accessKey();
    acc.addEventListener('input', () => { try { if (acc.value) sessionStorage.setItem(SS_KEY, acc.value); else sessionStorage.removeItem(SS_KEY); } catch (e) { /* storage unavailable */ } });
    $('#v-chi').addEventListener('click', () => { if (S.unlocked) S.touch(); });
    S.onChange(onStoreChange);
    openStore();
    loadStatus();
  }

  init();
  window.ChiUI = { reloadStatus: loadStatus, state: st, __test: { pdfToText, parseResultText: C.parseResultText } };
})();
