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
    filter: 'all', nat: 'all', q: '', page: 0, showIds: true,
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
    if (c.missingId) issues.push(`${fmtN(c.missingId)} صفاً بدون رقم هوية/إقامة (فارغ أو رقم جواز) — لا يُستعلم عنها آلياً لكنها تُحفظ وتظهر في القائمة.`);
    if (c.invalidId) issues.push(`${fmtN(c.invalidId)} صفاً برقم ليس هوية/إقامة (مثل رقم الحدود الذي يبدأ بـ 3 أو 4، أو رقم ناقص) — لا يُستعلم عنها آلياً لكنها تُحفظ وتظهر في القائمة.`);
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
    const everyone = [...R.people, ...(R.others || [])];
    const prev = everyone.slice(0, 200);
    const natTxt = { saudi: 'سعودي', nonsaudi: 'غير سعودي', unknown: '—' };
    const numTxt = (p) => (p.verifiable === false ? (/^[34]\d{9}$/.test(p.idText || '') ? 'رقم حدود' : p.idText ? 'رقم آخر' : 'بدون رقم') : p.kind === 'citizen' ? 'هوية وطنية' : 'إقامة');
    const prevTbl = el('div', { class: 'tscroll chi-prev' }, el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['#', 'الاسم', 'رقم الهوية / الإقامة', 'نوع الرقم', 'الجنسية', 'عدد الصفوف'].map((h) => el('th', {}, h)))),
      el('tbody', {}, prev.map((p, i) => el('tr', {},
        el('td', { class: 'num' }, i + 1),
        el('td', {}, keep(el('bdi', {}, p.names.join(' / ') || '—'))),
        el('td', { class: 'num' }, keep(el('bdi', {}, p.idText ? (st.showIds ? p.idText : C.maskId(p.idText)) : '—'))),
        el('td', {}, numTxt(p)),
        el('td', {}, natTxt[p.nat] || '—'),
        el('td', { class: 'num' }, fmtN(p.sources.length)))))));
    const natLine = el('p', { class: 'chi-natline' }, `الجنسية في الملف: ${fmtN(c.saudi)} سعودي · ${fmtN(c.nonsaudi)} غير سعودي`,
      c.natUnknown ? ` · ${fmtN(c.natUnknown)} غير محددة` : '',
      c.nonsaudiUnverifiable ? ` — منهم ${fmtN(c.nonsaudiUnverifiable)} غير سعودي بلا رقم إقامة يُستعلم عنه (يظهرون بحالة «لا يمكن الاستعلام آلياً»).` : '');
    const colSheets = R.sheets.filter((sh) => sh.idCols && sh.idCols.length);
    const colsLine = colSheets.length ? el('p', { class: 'chi-natline' }, 'أعمدة الرقم المقروءة لكل صف (يُؤخذ منها الرقم الصالح): ',
      ...colSheets.flatMap((sh, k) => [k ? ' — ' : '', ...(colSheets.length > 1 ? [keep(el('bdi', {}, sh.name)), ': '] : []),
        ...sh.idCols.flatMap((ci, j) => [j ? '، ' : '', keep(el('b', {}, el('bdi', {}, String(sh.headers[ci] || ''))))])])) : '';
    box.replaceChildren(
      el('div', { class: 'chi-roster-h' },
        el('div', {}, el('h3', {}, 'معاينة المراجعين'), el('p', { class: 'muted' }, keep(el('bdi', {}, st.fileName)), ` — ${fmtN(c.rows)} صفاً، ${fmtN(c.unique)} رقماً فريداً صالحاً للاستعلام`,
          c.unverifiable ? ` + ${fmtN(c.unverifiable)} مراجعاً بلا رقم هوية/إقامة` : ''), natLine, colsLine),
        el('div', { class: 'chi-roster-act' },
          el('button', { class: 'btn', type: 'button', id: 'chiAiCols', onclick: aiColumns, title: 'يُرسل عناوين الأعمدة فقط — لا تُرسل أي أسماء أو أرقام' }, icon('i-spark'), el('span', {}, 'اقتراح الأعمدة بالذكاء الاصطناعي')),
          el('button', { class: 'btn primary', type: 'button', id: 'chiAdd', disabled: !everyone.length || undefined, onclick: addRoster }, icon('i-plus'), el('span', {}, 'حفظ القائمة في القاعدة')))),
      noId.length ? el('div', { class: 'warn' }, el('strong', {}, icon('i-alert'), 'لم يُعثر على عمود رقم الهوية في: '), noId.map((s, i) => [i ? '، ' : '', keep(el('bdi', {}, s.name))]), ' — اختر العمود يدوياً من الجدول.') : '',
      sheetsTbl,
      issues.length ? el('div', { class: 'warn' }, el('strong', {}, icon('i-alert'), 'ملاحظات على البيانات'), el('ul', {}, issues.map((x) => el('li', {}, x)))) : '',
      prevTbl,
      everyone.length > prev.length ? el('p', { class: 'muted' }, `تُعرض أول ${fmtN(prev.length)} من ${fmtN(everyone.length)}.`) : '');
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
    const uniq = (a) => [...new Set(a.filter(Boolean))];
    for (const p of [...st.roster.people, ...(st.roster.others || [])]) {
      // a person with no number and no file number is keyed by their row — make that key unique per file
      const key = p.id.startsWith('ROW:') ? 'ROW:' + st.fileName + ':' + p.id.slice(4) : p.id;
      const old = map.get(key);
      const sources = p.sources.map((s) => ({ file: st.fileName, sheet: s.sheet, row: s.row }));
      // facts from the visitors file (file number, age, visit source, nationality) — refreshed on every upload
      const facts = { mrns: uniq([...((old && old.mrns) || []), ...(p.mrns || [])]), age: p.age || (old && old.age) || '',
        visit: uniq([...((old && old.visit) || []), ...(p.visit || [])]),
        nat: p.nat && p.nat !== 'unknown' ? p.nat : (old && old.nat) || p.nat || 'unknown' };
      if (old) {
        const names = [...new Set([...(old.names || []), ...p.names])];
        const srcKey = (s) => s.file + '|' + s.sheet + '|' + s.row;
        const seen = new Set((old.sources || []).map(srcKey));
        const rec = { ...old, ...facts, names, name: old.name || p.name, sources: [...(old.sources || []), ...sources.filter((s) => !seen.has(srcKey(s)))] };
        map.set(key, rec); changed.push(rec);
      } else {
        const rec = { id: key, idText: p.idText, verifiable: p.verifiable !== false, kind: p.kind, checksum: p.checksum, name: p.name, names: p.names, ...facts, sources, addedAt: now, state: 'pending', attempts: 0, result: null, checkedAt: null, lastError: null };
        map.set(key, rec); changed.push(rec); added++;
      }
    }
    // A "no ID" record saved from an earlier upload whose file rows now belong to someone else (e.g. the iqama was
    // in a second column that is read now) is stale: remove it, moving any manual result to the right record.
    const owner = new Map(); // file|sheet|row → key of the record that owns it in this upload
    for (const rec of changed) for (const src of rec.sources || []) if (src.file === st.fileName) owner.set(src.file + '|' + src.sheet + '|' + src.row, rec.id);
    const stale = [];
    for (const old of map.values()) {
      if (old.verifiable !== false) continue;
      const mine = (old.sources || []).filter((src) => src.file === st.fileName);
      const to = mine.map((src) => owner.get(src.file + '|' + src.sheet + '|' + src.row)).find((k) => k && k !== old.id);
      if (!to) continue;
      const target = map.get(to);
      if (old.result && target && !target.result) {
        Object.assign(target, { result: old.result, state: old.state, checkedAt: old.checkedAt, attempts: old.attempts || 0 });
        if (!changed.includes(target)) changed.push(target);
      }
      stale.push(old.id);
    }
    for (const id of stale) map.delete(id);
    const saved = changed.filter((rec) => !stale.includes(rec.id));
    await S.putMany(saved);
    if (stale.length) await S.removeMany(stale);
    st.records = [...map.values()];
    await S.audit('roster.save', { count: saved.length });
    $('#chiStatus').className = 'status';
    $('#chiStatus').textContent = `حُفظ ${fmtN(saved.length)} مراجعاً في القاعدة المشفّرة (${fmtN(added)} جديد، ${fmtN(saved.length - added)} موجود مسبقاً)` +
      (stale.length ? ` — وصُحّح ${fmtN(stale.length)} سجلاً كان مصنّفاً «لا يمكن الاستعلام آلياً» خطأً.` : '.');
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
    if (rec.verifiable === false) return false; // no ID/iqama CHI accepts — never sent, not even on refresh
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
      k('i-users', 'إجمالي المراجعين', fmtN(s.total), s.unverifiable ? `منهم ${fmtN(s.unverifiable)} بلا رقم هوية/إقامة` : 'مراجعون فريدون في القاعدة'),
      k('i-shield', 'لديهم تأمين ساري', fmtN(s.active)),
      k('i-cal', 'تأمين منتهي', fmtN(s.expired)),
      k('i-x', 'لا يوجد تأمين', fmtN(s.not_found)),
      k('i-check', 'استعلامات ناجحة', fmtN(s.succeeded)),
      k('i-alert', 'استعلامات فاشلة', fmtN(s.failed), null, s.failed ? 'bad' : ''),
      k('i-pulse', 'نسبة الإنجاز', s.completion + '%', `${fmtN(s.pending)} لم يُستعلم عنها بعد`));
    const counts = { all: s.total, active: s.active, expired: s.expired, not_found: s.not_found, failed: s.failed, pending: s.pending, unverifiable: s.unverifiable };
    document.querySelectorAll('#chiFilters button').forEach((b) => {
      b.querySelector('.count').textContent = fmtN(counts[b.dataset.f]);
      if (b.dataset.f === 'unverifiable') b.hidden = !s.unverifiable && st.filter !== 'unverifiable';
    });
  }

  /** Nationality of a record for the filter: the file's nationality column (saved at import) first, else the
      ID number itself (1 = Saudi; 2 iqama / 3-4 border number = non-Saudi). 'citizen' | 'resident' | null. */
  function natOf(r) {
    let n = r.nat;
    if (!n || n === 'unknown') {
      const id = C.displayId(r);
      n = !/^\d{10}$/.test(id) ? 'unknown' : id[0] === '1' ? 'saudi' : '234'.includes(id[0]) ? 'nonsaudi' : 'unknown';
    }
    return n === 'saudi' ? 'citizen' : n === 'nonsaudi' ? 'resident' : null;
  }

  function filtered() {
    const q = st.q.trim().toLowerCase();
    return st.records.filter((r) => {
      if (st.filter !== 'all' && C.outcomeOf(r) !== st.filter) return false;
      if (st.nat !== 'all' && natOf(r) !== st.nat) return false;
      if (!q) return true;
      const f = (r.result && r.result.fields) || {};
      return [C.displayId(r), ...(r.names || []), ...(r.mrns || []), f.insurer, f.policyNumber, f.memberName].some((v) => v && String(v).toLowerCase().includes(q));
    });
  }

  const PAGE = 100;
  function renderTable() {
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    st.page = Math.min(st.page, pages - 1);
    const slice = rows.slice(st.page * PAGE, st.page * PAGE + PAGE);
    const badge = (o) => el('span', { class: 'pill chi-o-' + o }, C.OUTCOMES[o]);
    const tbl = el('table', { class: 'dt chi-dt' },
      el('thead', {}, el('tr', {}, ['الاسم', 'رقم الهوية / الإقامة', 'شركة التأمين', 'رقم الوثيقة', 'حالة التأمين', 'تاريخ البداية', 'تاريخ الانتهاء', 'الفئة', 'نتيجة الاستعلام', 'تاريخ التحقق', ''].map((h) => el('th', {}, h)))),
      el('tbody', {}, slice.map((r) => {
        const f = (r.result && r.result.fields) || {};
        const o = C.outcomeOf(r);
        const v = (x) => (x ? keep(el('bdi', {}, x)) : '');
        return el('tr', {},
          el('td', {}, keep(el('bdi', {}, (r.names && r.names.join(' / ')) || r.name || '—'))),
          el('td', { class: 'num' }, C.displayId(r)
            ? el('button', { class: 'chi-copyid', type: 'button', title: 'اضغط لنسخ الرقم', onclick: () => copyId(r) }, keep(el('bdi', {}, idShown(r))))
            : keep(el('bdi', {}, '—'))),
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
              }, done ? '✓ تم (تعديل)' : (o === 'pending' || o === 'failed' ? 'استعلام يدوي' : o === 'unverifiable' ? 'إدخال يدوي' : 'تعديل يدوي'));
            })(),
            el('button', { class: 'btn small', type: 'button', onclick: () => showRecord(r) }, 'التفاصيل')));
      })));
    $('#chiTable').replaceChildren(
      rows.length ? el('div', { class: 'tscroll chi-tscroll' }, tbl) : el('p', { class: 'muted chi-empty' }, st.records.length ? 'لا توجد سجلات مطابقة للتصفية.' : 'لا توجد بيانات بعد — ارفع ملف المراجعين أعلاه.'),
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
    const body = [personFacts(r)];
    if (r.result) {
      body.push(el('div', { class: 'kv' }, C.RESULT_FIELDS.map((x) => kv(x.label, f[x.key])), (r.result.extra || []).map((x) => kv(x.label, x.value)),
        kv('مصدر الرد', r.result.source), kv('تاريخ التحقق', fmtDT(r.checkedAt))));
    } else {
      body.push(el('p', { class: 'muted' }, r.verifiable === false ? 'لا يمكن الاستعلام آلياً: الرقم في الملف ليس هوية وطنية ولا إقامة (رقم حدود أو جواز أو فارغ). يمكن إدخال النتيجة يدوياً إن توفرت.'
        : r.lastError ? `فشل الاستعلام: ${errLabel(r.lastError)} — عدد المحاولات ${fmtN(r.attempts)}.` : 'لم يُستعلم عن هذا الرقم بعد.'));
    }
    body.push(el('h3', {}, 'الصفوف المرتبطة في الملفات'), el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
      el('thead', {}, el('tr', {}, ['الملف', 'الورقة', 'رقم الصف'].map((h) => el('th', {}, h)))),
      el('tbody', {}, (r.sources || []).map((s) => el('tr', {}, el('td', {}, keep(el('bdi', {}, s.file || ''))), el('td', {}, keep(el('bdi', {}, s.sheet))), el('td', { class: 'num' }, s.row)))))));
    $('#dlgTitle').replaceChildren(keep(el('bdi', {}, r.name || '—')), ' — ', keep(el('bdi', {}, C.displayId(r) || '—')));
    $('#dlgBody').replaceChildren(...body);
    $('#dlg').showModal();
  }

  /* ============================== assisted manual verification ==============================
     The employee runs the lookup on the official CHI page (solving the CAPTCHA and consenting there),
     then records what they read. The platform never submits that page or bypasses its verification. */
  /** Copies text to the clipboard. The async Clipboard API can be refused (focus moved, permissions, older
      browser), so fall back to a hidden textarea + execCommand('copy') inside the same click. */
  async function copyText(text) {
    if (!text) return false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* fall back */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  /** Click on a number: copy the full number (even while it is shown masked). */
  async function copyId(r) {
    const num = C.displayId(r);
    if (!num) { toast('لا يوجد رقم هوية أو إقامة لهذا المراجع في الملف'); return false; }
    const ok = await copyText(num);
    toast(ok ? `تم نسخ الرقم ${st.showIds ? num : C.maskId(num)} — الصقه بـ Ctrl+V` : 'تعذّر النسخ — انسخ الرقم يدوياً من التفاصيل');
    return ok;
  }

  async function manualVerify(r, openPage = true) {
    const num = C.displayId(r); // the patient's real number (never the internal key of a no-ID record)
    const copied = await copyText(num); // copy BEFORE opening the CHI tab, while the click still counts
    if (openPage) window.open(CHI_URL, 'chi_official', 'noopener');
    toast(copied ? 'تم نسخ رقم الهوية — الصقه في صفحة المجلس (Ctrl+V)' : num ? 'تعذّر النسخ — أدخل الرقم يدوياً في صفحة المجلس' : 'لا يوجد رقم هوية أو إقامة لهذا المراجع في الملف');
    openManualForm(r);
  }

  /** The number shown for a record (masked unless "show IDs" is on); '—' when the file had none. */
  function idShown(r) {
    const id = C.displayId(r);
    return id ? (st.showIds ? id : C.maskId(id)) : '—';
  }

  /** Patient facts from the visitors file, shown at the top of the details and the manual form:
      file number, age, where the visit came from (طوارئ/عيادات) and nationality. Nothing is inferred. */
  const NAT_LABEL = { citizen: 'سعودي', resident: 'غير سعودي' };
  function personFacts(r) {
    const num = C.displayId(r);
    const idFact = el('div', { class: 'chi-fact' }, el('span', {}, 'رقم الهوية / الإقامة'),
      num ? el('button', { class: 'chi-copyid', type: 'button', title: 'اضغط لنسخ الرقم', onclick: () => copyId(r) }, keep(el('bdi', {}, num)), ' ', el('small', {}, 'نسخ'))
        : el('em', { class: 'empty-cell' }, 'غير موجود في الملف'));
    if (r.mrns === undefined) { // saved before these columns were read — re-saving the file fills them
      return el('div', {}, el('div', { class: 'chi-facts' }, idFact), el('p', { class: 'muted chi-facts-old' }, 'رقم الملف والعمر ومصدر الزيارة تظهر بعد إعادة رفع ملف المراجعين وحفظه.'));
    }
    // data (file no., age) is kept verbatim; labels such as طوارئ / غير سعودي may be translated in English mode
    const item = (label, val, missing, data) => el('div', { class: 'chi-fact' }, el('span', {}, label),
      val ? (data ? keep(el('bdi', {}, val)) : el('bdi', {}, val)) : el('em', { class: 'empty-cell' }, missing));
    const visit = (r.visit || []).map((v) => el('b', {}, v)); // not <span>: that is the label style
    return el('div', { class: 'chi-facts' },
      idFact,
      item('رقم الملف', (r.mrns || []).join('، '), 'غير موجود في الملف', true),
      item('العمر', r.age, 'غير موجود في الملف', true),
      el('div', { class: 'chi-fact' }, el('span', {}, 'جاء من'), visit.length ? el('bdi', {}, visit.flatMap((x, i) => (i ? [' + ', x] : [x]))) : el('em', { class: 'empty-cell' }, 'غير محدد في الملف')),
      item('الجنسية', NAT_LABEL[natOf(r)], 'غير محددة في الملف'),
      r.verifiable === false ? item('ملاحظة', 'الرقم ليس هوية/إقامة — لا يُستعلم عنه آلياً', '') : '');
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
  /* The CHI result PDF lays Arabic out VISUALLY (each glyph a separate item, left-to-right, as a presentation
     form), so a naive join yields reversed gibberish. But every item carries a reliable x position, and numbers,
     dates and Latin text are stored intact. So we reconstruct logical order geometrically: group items into lines
     by their y, read each line right-to-left by x (logical RTL), fold the presentation forms back to base letters
     (NFKC), and split the line at its widest horizontal gap — the boundary between the label column and the value
     column of the two-column result table — emitting "label<TAB>value" that parseResultText pairs up directly. */
  function _foldItems(arr) {
    // arr is ordered right-to-left (x descending); glyphs within a word touch (gap ~0), words sit ~a few px apart,
    // so re-insert a space wherever the horizontal gap exceeds a small threshold — restores word breaks the PDF
    // dropped, while leaving numbers/dates (single items) untouched.
    let s = '';
    for (let i = 0; i < arr.length; i++) {
      if (i > 0 && (arr[i - 1].x - (arr[i].x + arr[i].w)) > 2) s += ' ';
      s += arr[i].s;
    }
    try { s = s.normalize('NFKC'); } catch (e) { /* older engines */ }
    return s.replace(/\s+/g, ' ').trim();
  }
  function _lineFromItems(its) {
    its.sort((a, b) => b.x - a.x); // right-to-left = logical order for an RTL line
    let gapAt = -1, gapMax = 0;
    for (let i = 1; i < its.length; i++) {
      const gap = its[i - 1].x - (its[i].x + its[i].w); // horizontal space to the next item on the left
      if (gap > gapMax) { gapMax = gap; gapAt = i; }
    }
    // a clear column gap separates label (right) from value (left); a small gap means one block (heading / value)
    if (gapAt > 0 && gapMax > 12) return _foldItems(its.slice(0, gapAt)) + '\t' + _foldItems(its.slice(gapAt));
    return _foldItems(its);
  }
  async function pdfToText(file) {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      const byY = new Map(); // bucket items into lines, merging y within 3px
      for (const it of content.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5]);
        let key = y; for (const k of byY.keys()) { if (Math.abs(k - y) <= 3) { key = k; break; } }
        if (!byY.has(key)) byY.set(key, []);
        byY.get(key).push({ s: it.str, x: it.transform[4], w: it.width || 0 });
      }
      for (const y of [...byY.keys()].sort((a, b) => b - a)) { // top of page first
        const line = _lineFromItems(byY.get(y));
        if (line.replace(/\t/g, '').trim()) lines.push(line);
      }
    }
    return lines.join('\n');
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
    const paste = el('textarea', { id: 'mPaste', class: 'chi-paste', rows: '3', placeholder: 'الصق هنا نتيجة صفحة المجلس كاملة ثم اضغط «فرز وتعبئة» — أو اسحب ملف PDF النتيجة هنا. تُملأ الحقول تلقائياً للمراجعة.' });
    // Secondary CHI fields the grid has no column for (الجنس، نوع المشترك، رقم المشترك، نسبة التحمل…) ride along as `extra`,
    // seeded from the saved record so re-opening keeps them, refreshed on each paste/sort.
    let extraParsed = (r.result && Array.isArray(r.result.extra)) ? r.result.extra.slice() : [];
    const applyParsed = (text, from) => {
      const { outcome: o, fields: fl, matched, extra } = C.parseResultText(text);
      if (!matched.length && !o) { msg.className = 'status err'; msg.textContent = 'تعذّر تمييز الحقول من ' + (from || 'النص') + ' — اكتبها يدوياً أو انسخ نتيجة الصفحة كاملةً.'; return 0; }
      grid.querySelectorAll('input[data-k]').forEach((i) => { const k = i.getAttribute('data-k'); if (fl[k]) i.value = fl[k]; });
      if (o) { outcome.value = o; syncGrid(); }
      extraParsed = Array.isArray(extra) ? extra : [];
      const ex = extraParsed.length ? ` ‏+${fmtN(extraParsed.length)} حقلاً إضافياً` : '';
      msg.className = 'status'; msg.textContent = `عُبّئ ${fmtN(matched.length)} حقلاً تلقائياً${o ? ' وحُدِّدت الحالة' : ''}${ex} — راجعها قبل الحفظ.`;
      return matched.length;
    };
    const readPdf = async (file) => {
      if (!file) return;
      if (!/\.pdf$/i.test(file.name || '') && file.type !== 'application/pdf') { msg.className = 'status err'; msg.textContent = 'اختر ملف PDF.'; return; }
      msg.className = 'status'; msg.textContent = 'جاري قراءة ملف PDF...';
      try {
        const text = await pdfToText(file);
        paste.value = text; // always show what was read — the employee can correct it or read values off it
        const n = applyParsed(text, 'ملف PDF');
        // pdfToText rebuilds CHI's visually-ordered Arabic from glyph positions; if a file still yields little
        // (not a CHI result, or a scan with no text layer) say so and point to copy-paste.
        if (n < 3) { msg.className = 'status err'; msg.textContent = 'لم يُقرأ من الملف ما يكفي — تأكد أنه ملف نتيجة المجلس، أو انسخ النتيجة من شاشة المجلس والصقها في الصندوق ثم «فرز وتعبئة».'; }
      } catch (e) { msg.className = 'status err'; msg.textContent = e.message === 'offline' ? 'قراءة PDF تعمل على الموقع فقط — الصق النص هنا في النسخة المحلية.' : 'تعذّرت قراءة ملف PDF — انسخ النتيجة من شاشة المجلس والصقها.'; }
    };
    const pdfInput = el('input', { type: 'file', id: 'mPdf', accept: '.pdf,application/pdf', class: 'chi-pdf-input', onchange: (e) => { readPdf(e.target.files[0]); e.target.value = ''; } });
    const sortBtn = el('button', { class: 'btn', type: 'button', onclick: () => applyParsed(paste.value) }, icon('i-merge'), el('span', {}, 'فرز وتعبئة'));
    const pdfBtn = el('label', { class: 'btn', for: 'mPdf', title: 'اختر ملف PDF النتيجة الذي نزّلته من صفحة المجلس — يُقرأ ويُفرز تلقائياً' }, icon('i-xls'), el('span', {}, 'اختيار ملف PDF'), pdfInput);
    ['dragover', 'dragenter'].forEach((ev) => paste.addEventListener(ev, (e) => { e.preventDefault(); paste.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => paste.addEventListener(ev, (e) => { e.preventDefault(); paste.classList.remove('over'); }));
    paste.addEventListener('drop', (e) => { const f = [...(e.dataTransfer.files || [])].find((x) => /pdf$/i.test(x.name) || x.type === 'application/pdf'); if (f) readPdf(f); });
    const save = async (closeAfter) => {
      const fields = {};
      grid.querySelectorAll('input[data-k]').forEach((i) => { if (i.value.trim()) fields[i.getAttribute('data-k')] = i.value.trim(); });
      const res = C.manualResult({ outcome: outcome.value, fields, extra: extraParsed });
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
      personFacts(r),
      el('p', { class: 'muted' }, 'استعلم من صفحة المجلس الرسمية (الرقم منسوخ في الحافظة)، حل رمز التحقق، ثم انسخ النتيجة والصقها بالأسفل أو اكتبها. المنصة لا ترسل الطلب نيابةً عنك ولا تتجاوز رمز التحقق.'),
      el('div', { class: 'chi-mrow' }, el('label', { class: 'chi-mfield' }, el('span', {}, 'نتيجة التأمين (أو اضغط 1 ساري · 2 منتهي · 3 لا يوجد)'), outcome)),
      el('div', { class: 'chi-paste-row' }, paste, el('div', { class: 'chi-paste-btns' }, sortBtn, pdfBtn)),
      grid, msg, actions);
    $('#dlgTitle').replaceChildren(keep(el('bdi', {}, r.name || '—')), ' — ', keep(el('bdi', {}, idShown(r))));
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
