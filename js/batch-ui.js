/* «الاستعلام الذكي» — a queue of ID numbers handed one at a time to the browser extension.
 *
 *   page → extension : { type: 'DISPATCH_BATCH_JOB', payload: '<ID number>' }
 *   extension → page : { type: 'BATCH_JOB_COMPLETED', payload?: '<ID number>', result?: '…', error?: '…' }
 *   extension → page : { type: 'WORKER_CONNECTED' }  (heartbeat)
 *
 * For every number the extension opens its own window where the EMPLOYEE types the CAPTCHA; this page only
 * waits for the answer, saves it to insurance_results (same table and sign-in as the CAPTCHA page) and sends
 * the next number. Nothing on this page solves or skips a CAPTCHA.
 */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const C = window.ChiCore, E = window.PatientEngine, S = window.CQShared;
  if (!$('#v-batch') || !C || !E || !S) return;

  const MSG = { dispatch: 'DISPATCH_BATCH_JOB', done: 'BATCH_JOB_COMPLETED', ping: 'WORKER_CONNECTED' };
  // the same extension's heartbeat on the CAPTCHA page is EXTENSION_CONNECTED: either one means it is there
  const PINGS = new Set([MSG.ping, 'EXTENSION_CONNECTED']);
  const WAIT_TEXT = 'جاري معالجة المهمة... يرجى حل رمز التحقق في نافذة الإضافة';
  const JOB_MS = Number(window.BP_JOB_TIMEOUT) || 180000; // the employee types the code in the extension's window
  const PING_GRACE = Number(window.BP_PING_GRACE) || 5000;
  const STOP_AFTER_TIMEOUTS = 3;
  const sb = S.sb;
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');
  const fmtShort = (iso) => { const d = new Date(iso); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat(Infinity).filter((k) => k !== undefined && k !== null && k !== '').map((k) => (k instanceof Node ? k : document.createTextNode(String(k)))));
    return n;
  }
  const data = (t) => el('span', { 'data-keep': '' }, t); // file / result text: never translated

  const st = { worker: false, items: [], fileName: '', running: false, idx: -1, job: null, timeouts: 0, user: null, staff: null };
  const STATE = { pending: 'بالانتظار', running: 'جارٍ', success: 'مكتمل', failed: 'خطأ', skipped: 'تم التخطي', invalid: 'رقم غير صالح', excluded: 'مستبعد' };
  const FO = window.FileOrder;
  const SAVE = { saving: 'جارٍ الحفظ', saved: 'محفوظ', unsaved: 'لم يُحفظ', prev: 'استُعلم سابقاً' };
  const DONE = ['success', 'failed', 'skipped'];
  const kindOf = (x) => (x.status === 'skipped' ? 'error' : S.rowModel(x.status, x.result, x.error).kind);
  // preview filter: who was processed and who was not
  const PF = [['all', 'الكل'], ['pending', 'بالانتظار'], ['done', 'تمت معالجته'], ['insured', 'مع تأمين'], ['none', 'بدون تأمين'], ['error', 'أخطاء'], ['excluded', 'مستبعد']];
  const pfPass = (x, f) => f === 'all' || (f === 'pending' ? x.status === 'pending' || x.status === 'running'
    : f === 'done' ? DONE.includes(x.status) : f === 'excluded' ? x.status === 'excluded' : DONE.includes(x.status) && kindOf(x) === f);

  /* ---------------- worker heartbeat ---------------- */
  let pingTimer = 0;
  function workerState(ok, text) { const b = $('#bpWorker'); b.textContent = text; b.className = 'pill ' + (ok ? 'cq-sv-saved' : 'cq-sv-unsaved'); }
  function onPing() {
    const was = st.worker;
    st.worker = true;
    workerState(true, 'الأداة متصلة وجاهزة');
    clearTimeout(pingTimer);
    pingTimer = setTimeout(() => { st.worker = false; workerState(false, 'الأداة غير متصلة'); syncStart(); }, PING_GRACE);
    if (!was) syncStart();
  }

  /* ---------------- sign-in (shared with the CAPTCHA page) ---------------- */
  async function setUser(u) {
    const changed = (st.user && st.user.id) !== (u && u.id);
    st.user = u || null;
    if (changed) {
      st.staff = null;
      if (st.user && sb) { try { const { data: ok } = await sb.rpc('is_staff'); st.staff = ok === true; } catch (e) { st.staff = null; } }
    }
    if (!st.user && st.running) pause('انتهت جلسة الدخول — سجّل الدخول ثم اضغط «متابعة».');
    $('#bpWho').textContent = !st.user ? 'غير مسجّل الدخول — النتائج تُحفظ باسم حسابك، فسجّل الدخول أولاً.'
      : st.staff === false ? 'حسابك غير مفعّل — اطلب من المسؤول إضافته لقائمة الموظفين.'
      : 'مسجّل الدخول: ' + String(st.user.email || '').replace(/@staff\.local$/i, '');
    $('#bpGoLogin').hidden = !!st.user && st.staff !== false;
    syncStart();
    markPrevious();
  }
  function blocker() {
    return !st.items.some((x) => x.status === 'pending') ? 'لا توجد أرقام بانتظار المعالجة.'
      : !sb ? 'تعذّر تحميل مكتبة قاعدة البيانات — أعد تحميل الصفحة.'
      : !st.user ? 'سجّل الدخول أولاً (من صفحة «التحقق من التأمين الصحي (كابتشا)») — النتائج تُحفظ باسم حسابك.'
      : st.staff === false ? 'حسابك غير مفعّل لهذه الصفحة.'
      : st.prevChecking ? 'جاري التحقق من الأرقام المستعلم عنها سابقاً...'
      : !st.worker ? 'الأداة غير متصلة — افتح الإضافة وتأكد أنها مفعّلة؛ يتفعّل الزر عند وصول إشارة الاتصال منها.' : '';
  }

  /* ---------------- file ---------------- */
  async function onFile(file) {
    const status = $('#bpStatus');
    if (st.running) { status.className = 'status err'; status.textContent = 'أوقف المعالجة الجارية أولاً قبل رفع ملف جديد.'; return; }
    status.className = 'status'; status.textContent = 'جاري قراءة الملف...';
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const R = C.buildRoster(E.readWorkbook(XLSX, wb), E);
      st.fileName = file.name;
      st.items = [
        ...R.people.map((p) => ({ id: p.id, name: p.names[0] || '', src: p.sources, status: 'pending' })),
        ...R.others.map((p) => {
          const n = C.normalizeId(C.displayId(p));
          return /^\d{6,15}$/.test(n) ? { id: n, name: p.names[0] || '', src: p.sources, status: 'pending' }
            : { id: C.displayId(p), name: p.names[0] || '', src: p.sources, status: 'invalid', error: 'لا يوجد رقم (خانة فارغة) أو فيه حروف' };
        }),
      ];
      FO.inFileOrder(st.items, R); // as in the Excel file, each with its real row number
      st.idx = -1; st.timeouts = 0; st.sort = { key: 'row', dir: 1 }; st.sel = new Set(); st.q = ''; st.pf = 'all'; st.filter = 'all'; st.next = null;
      st.prevChecked = false; st.prevChecking = false;
      status.textContent = st.items.length ? '' : 'لا توجد أرقام هوية أو إقامة في الملف.';
      if (!st.items.length) status.className = 'status err';
      $('#bpRun').hidden = true; $('#bpResMsg').textContent = '';
      renderPreview(); render();
      markPrevious();
    } catch (e) {
      status.className = 'status err';
      status.textContent = 'تعذّرت قراءة الملف: ' + (e.message || e);
    }
  }
  function renderPreview() {
    const box = $('#bpPreview');
    box.hidden = !st.items.length;
    if (box.hidden) return;
    const ok = st.items.filter((x) => x.status !== 'invalid').length;
    box.replaceChildren(
      el('div', { class: 'chi-roster-h' },
        el('div', {}, el('h3', {}, 'معاينة الأرقام'),
          el('p', { class: 'muted' }, data(st.fileName), ` — ${fmtN(ok)} رقماً في الطابور`, ok < st.items.length ? ` · ${fmtN(st.items.length - ok)} لا يُعالج (خانة فارغة أو فيها حروف)` : '')),
        el('div', { class: 'chi-roster-act' },
          el('button', { class: 'btn', type: 'button', id: 'bpCancel', onclick: cancelFile }, 'إلغاء الملف'),
          el('button', { class: 'btn primary', type: 'button', id: 'bpStart', onclick: start }, 'بدء المعالجة'))),
      el('div', { class: 'warn cq-hint', id: 'bpHint', role: 'status', hidden: true }),
      el('p', { class: 'chi-status', id: 'bpPrevNote', role: 'status', 'aria-live': 'polite' }),
      el('form', { class: 'bp-fromrow', id: 'bpFromRowForm', novalidate: true, onsubmit: (e) => { e.preventDefault(); fromRow($('#bpFromRow').value); } },
        el('label', { for: 'bpFromRow' }, 'ابدأ من الصف رقم'),
        el('input', { type: 'number', id: 'bpFromRow', class: 'cq-histq', min: 1, inputmode: 'numeric', placeholder: 'مثلاً 15', dir: 'ltr' }),
        el('button', { class: 'btn small', type: 'submit', id: 'bpFromRowBtn' }, 'تطبيق'),
        el('span', { class: 'muted' }, 'رقم الصف كما في ملف Excel — يُستبعد من ينتظر قبله (ويمكن إرجاعهم)')),
      el('div', { id: 'bpPrevFilter' }),
      el('div', { class: 'cq-prevsearch' },
        el('span', { class: 'cq-histbulk', id: 'bpPrevBulk' }),
        el('input', { type: 'search', id: 'bpPrevQ', placeholder: 'ابحث بالاسم أو رقم الهوية', 'aria-label': 'ابحث في الملف بالاسم أو رقم الهوية',
          oninput: (e) => { st.q = e.target.value; render(); } })),
      el('div', { class: 'tscroll cq-prevscroll' }, el('table', { class: 'dt' },
        el('thead', { id: 'bpPrevHead' }),
        el('tbody', { id: 'bpPrevBody' }))));
    syncStart();
  }
  function cancelFile() {
    if (st.running && !confirm('المعالجة جارية الآن. إيقافها وإلغاء الملف؟')) return;
    stopJob();
    Object.assign(st, { items: [], fileName: '', running: false, idx: -1, timeouts: 0, prevChecked: false, prevChecking: false });
    ['#bpPreview', '#bpRun', '#bpResults'].forEach((s) => { $(s).hidden = true; });
    $('#bpStatus').className = 'status'; $('#bpStatus').textContent = 'أُلغي الملف — يمكنك رفع ملف آخر.';
  }

  /* ---------------- queue ---------------- */
  function syncStart() {
    const b = $('#bpStart'); if (!b) return;
    const why = blocker();
    b.disabled = !!why || st.running;
    const h = $('#bpHint');
    h.hidden = st.running || !why;
    h.textContent = why;
    const c = $('#bpCancel'); if (c) c.hidden = st.running;
  }
  function start() {
    if (st.running || blocker()) { syncStart(); return; }
    st.running = true; st.timeouts = 0;
    $('#bpRun').hidden = false;
    $('#bpPause').textContent = 'إيقاف مؤقت'; $('#bpPause').hidden = false; $('#bpSkip').hidden = false;
    syncStart();
    $('#bpRun').scrollIntoView({ behavior: 'smooth', block: 'start' });
    next();
  }
  function pause(msg) {
    st.running = false;
    const x = st.items[st.idx];
    if (x && x.status === 'running') x.status = 'pending';
    stopJob();
    $('#bpPause').textContent = 'متابعة';
    setMsg(msg || 'المعالجة متوقفة مؤقتاً — اضغط «متابعة» للإكمال من حيث توقفت.', !!msg);
    render(); syncStart();
  }
  function next() {
    if (!st.running) return;
    // «استعلم الآن» / «اجعله التالي» picked one number out of order: it goes first, then the list goes on in order
    let i = st.next && st.next.status === 'pending' ? st.items.indexOf(st.next) : -1;
    st.next = null;
    if (i < 0) i = st.items.findIndex((x) => x.status === 'pending');
    if (i < 0) return finish();
    st.idx = i;
    const x = st.items[i];
    x.status = 'running';
    $('#bpNowTitle').textContent = 'المهمة الحالية';
    $('#bpNow').replaceChildren(data(x.id), ...(x.name ? [' — ', data(x.name)] : []));
    const end = Date.now() + JOB_MS;
    const job = { id: x.id, item: x, end, timer: setTimeout(() => onTimeout(job), JOB_MS), tick: setInterval(() => showWait(job), 1000) };
    st.job = job;
    // send first, so nothing on screen can hold the job back
    const idNumber = x.id;
    console.log("Sending DISPATCH_BATCH_JOB for ID:", idNumber);
    window.postMessage({ type: "DISPATCH_BATCH_JOB", payload: idNumber }, "*");
    showWait(job);
    render();
  }
  function stopJob() { if (st.job) { clearTimeout(st.job.timer); clearInterval(st.job.tick); st.job = null; } }
  function showWait(job) {
    if (st.job !== job) return;
    const left = Math.max(0, Math.ceil((job.end - Date.now()) / 1000));
    setMsg(`${WAIT_TEXT} — المهلة المتبقية ${fmtN(left)} ث`);
  }
  function onTimeout(job) {
    if (st.job !== job) return;
    stopJob();
    Object.assign(job.item, { status: 'failed', error: 'انتهت المهلة دون رد من الإضافة', at: new Date().toISOString() });
    save(job.item);
    st.timeouts++;
    if (st.timeouts >= STOP_AFTER_TIMEOUTS) return pause(`لم ترد الإضافة على ${fmtN(st.timeouts)} مهام متتالية — تأكد أنها مثبتة ومفعّلة، ثم اضغط «متابعة».`);
    next();
  }
  function onDone(d) {
    const job = st.job;
    if (!job || !st.running) return; // nothing was dispatched: not ours
    const n = d.payload !== undefined && typeof d.payload !== 'object' ? d.payload : d.idNumber !== undefined ? d.idNumber : d.id;
    if (n !== undefined && n !== null && n !== '' && C.normalizeId(String(n)) !== job.id && String(n) !== job.id) return; // a late answer for another number
    stopJob();
    st.timeouts = 0;
    const res = pick(d, ['result', 'html', 'text', 'data']), err = pick(d, ['error', 'message']);
    const x = job.item;
    x.at = new Date().toISOString();
    // an error wins: an «error» field, or status "error" / success:false, even when a result came with it
    const flagged = /^(error|failed|failure|fail)$/i.test(String(d.status || '')) || d.success === false || d.ok === false;
    if (res !== undefined && err === undefined && !flagged) Object.assign(x, { status: 'success', result: asText(res), error: '' });
    else Object.assign(x, { status: 'failed', result: '', error: err !== undefined ? errText(err) : res !== undefined ? asText(res) : 'لم تصل نتيجة' });
    save(x);
    render();
    next();
  }
  const errText = (e) => (e && typeof e === 'object' ? String(e.message || e.error || JSON.stringify(e)) : String(e));
  const pick = (d, keys) => { for (const k of keys) if (d[k] !== undefined && d[k] !== null && d[k] !== '') return d[k]; return undefined; };
  // an object result (label → value) is turned into the «label / value» lines the result reader understands
  const asText = (r) => (typeof r === 'string' ? r : r && typeof r === 'object' ? Object.entries(r).map(([k, v]) => `${k}\n${v}`).join('\n') : String(r));
  function finish() {
    stopJob();
    st.running = false; st.idx = -1;
    $('#bpNowTitle').textContent = 'اكتملت المعالجة'; $('#bpNow').textContent = '';
    $('#bpSkip').hidden = true; $('#bpPause').hidden = true;
    const bad = st.items.filter((x) => DONE.includes(x.status) && kindOf(x) === 'error').length;
    const ok = st.items.filter((x) => DONE.includes(x.status)).length - bad;
    const unsaved = st.items.filter((x) => x.save === 'unsaved').length;
    setMsg(`انتهى الطابور: ${fmtN(ok)} مكتملة، ${fmtN(bad)} أخطاء.` + (unsaved ? ` تعذّر حفظ ${fmtN(unsaved)}.` : ''), !!unsaved);
    render(); syncStart();
  }
  function skip() {
    const job = st.job; if (!job || !st.running) return;
    stopJob();
    Object.assign(job.item, { status: 'skipped', error: 'تخطاه الموظف', at: new Date().toISOString() });
    render(); next();
  }
  // only real errors (timeout, skipped, the site failed) — «بدون تأمين» is an answer
  const isRetry = (x) => !x.prev && DONE.includes(x.status) && kindOf(x) === 'error';
  function retryErrors() {
    if (st.running) return;
    st.items.forEach((x) => { if (isRetry(x)) Object.assign(x, { status: 'pending', result: '', error: '', save: undefined }); });
    render(); start();
  }
  const setMsg = (t, err) => { const m = $('#bpMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = t; };

  /* ---------------- saving (same table as the CAPTCHA page) ---------------- */
  async function save(x) {
    if (!sb) return;
    x.save = 'saving'; render();
    try {
      const row = { id_number: x.id, status: x.status, result: x.status === 'success' ? x.result : null, error: x.status === 'failed' ? x.error : null };
      const { data: ins, error } = await sb.from(S.TABLE).insert(row).select(S.HIST_COLS).single();
      if (error) throw error;
      x.save = 'saved';
      if (S.histPrepend) S.histPrepend(ins || Object.assign({ created_at: x.at }, row));
    } catch (e) { x.save = 'unsaved'; x.saveErr = S.dbErr(e); }
    render();
  }

  /* ---------------- view ---------------- */
  function render() {
    const q = st.items.filter((x) => x.status !== 'invalid' && x.status !== 'excluded');
    const done = q.filter((x) => ['success', 'failed', 'skipped'].includes(x.status)).length;
    // «بدون تأمين» is an answer, not an error
    // what lands under «أخطاء» counts as an error (also a «success» whose text is an error); «بدون تأمين» is an answer
    const isErr = (x) => DONE.includes(x.status) && kindOf(x) === 'error';
    const ok = q.filter((x) => DONE.includes(x.status) && !isErr(x)).length, bad = q.filter(isErr).length;
    const left = q.filter((x) => x.status === 'pending' || x.status === 'running').length;
    const pct = q.length ? Math.round((done / q.length) * 100) : 0;
    $('#bpBar').style.width = pct + '%';
    $('#bpBar').parentElement.setAttribute('aria-valuenow', pct);
    const stat = (k, v, label) => el('div', { class: 'bp-count', 'data-k': k }, el('b', {}, fmtN(v)), el('span', {}, label));
    const prev = q.filter((x) => x.prev).length;
    $('#bpCounts').replaceChildren(stat('pct', pct, '٪ التقدم'), stat('left', left, 'المتبقي'), stat('done', ok, 'المكتمل'), stat('errors', bad, 'الأخطاء'),
      prev ? stat('prev', prev, 'منها استُعلم سابقاً') : '');
    // preview rows follow the queue
    renderPrevRows();
    // results
    const fin = st.items.filter((x) => ['success', 'failed', 'skipped'].includes(x.status));
    $('#bpResults').hidden = !fin.length;
    $('#bpRetry').hidden = st.running || !st.items.some(isRetry);
    $('#bpInfo').textContent = `${fmtN(fin.length)} نتيجة`;
    const all = resultRows();
    $('#bpFilter').replaceChildren(all.length ? S.filterBar(st.filter || 'all', all, (f) => { st.filter = f; render(); }) : '');
    const rows = all.filter((r) => S.passes(st.filter || 'all', r.m));
    const lay = S.layoutCols(S.fieldCols(all));
    $('#bpExport').disabled = !rows.length; $('#bpExportIns').disabled = !all.some((r) => r.m.kind === 'insured');
    $('#bpTable').replaceChildren(!all.length ? '' : !rows.length ? el('p', { class: 'muted' }, 'لا توجد نتائج بهذا التصنيف.') : el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {}, ['صف', 'المراجع', 'التأمين', ...S.groupHeads(lay), 'ملاحظة', 'الوقت'].map((h) => el('th', {}, data(h))))),
      el('tbody', {}, rows.map(({ x, m }) => el('tr', {},
        el('td', { class: 'num cq-rowno', title: 'صف Excel' }, data(FO.rowLabel(x, FO.multiSheet(st.items)))), S.whoCell(x.id, x.name, m, lay),
        el('td', {}, x.status === 'skipped' ? el('span', { class: 'pill cq-s-skipped' }, STATE.skipped) : [S.insPill(m.kind), S.expPill(m)]),
        S.groupCells(m, lay),
        el('td', { class: 'cq-res' }, m.note ? el('span', { class: m.kind === 'error' ? 'cq-err' : undefined }, data(m.note)) : ''),
        el('td', { class: 'cq-when' }, x.at ? S.whenEl(x.at) : '',
          x.save ? el('span', { class: 'pill cq-sv-' + x.save, title: x.saveErr || undefined }, SAVE[x.save]) : '')))))));
  }
  const resultRows = () => st.items.filter((x) => DONE.includes(x.status)).map((x) => ({ x, id: x.id, m: S.rowModel(x.status, x.result, x.error) }));

  /* ---------------- Excel export of the results ---------------- */
  function exportRows(list, tag) {
    const msg = $('#bpResMsg');
    if (!list.length) { msg.className = 'chi-status err'; msg.textContent = 'لا توجد نتائج للتصدير.'; return; }
    const cols = S.fieldCols(list), multi = FO.multiSheet(st.items);
    const rows = list.map(({ x, m }) => Object.assign(
      { 'صف Excel': FO.rowLabel(x, multi), 'رقم الهوية': x.id, 'الاسم': x.name, 'التأمين': x.status === 'skipped' ? STATE.skipped : S.INS[m.kind], 'انتهاء التأمين': m.exp ? S.expText(m.expDays) : '' },
      Object.fromEntries(cols.map((k) => [k, S.fieldOf(m, k)])),
      { 'ملاحظة': m.note || '', 'وقت الاستعلام': S.fmtDT(x.at), 'المصدر': x.prev ? 'استُعلم سابقاً' : 'هذه الجلسة' }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 9 }, { wch: 14 }, { wch: 30 }, { wch: 12 }, { wch: 18 }, ...cols.map(() => ({ wch: 22 })), { wch: 45 }, { wch: 20 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'النتائج');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
    XLSX.writeFile(wb, `الاستعلام الذكي - ${tag} - ${stamp}.xlsx`, { compression: true });
    msg.className = 'chi-status'; msg.textContent = `صُدّر ${fmtN(list.length)} صفاً (${tag}).`;
  }
  const FILTER_NAME = { all: 'الكل', insured: 'مع تأمين', none: 'بدون تأمين', error: 'أخطاء', exp: 'قريب الانتهاء' };

  /* ---------------- numbers looked up before (e.g. the same file uploaded again) ---------------- */
  async function markPrevious() {
    if (!sb || !st.user || st.staff !== true || st.running || st.prevChecked || st.prevChecking || !st.items.length) return;
    const days = Number((S.settings && S.settings() || {}).prev_days);
    if (!(days > 0)) { st.prevChecked = true; return; } // the admin set 0: always process again
    const items = st.items, want = [...new Set(items.filter((x) => x.status === 'pending').map((x) => x.id))];
    st.prevChecking = true; syncStart();
    prevNote('جاري التحقق من الأرقام المستعلم عنها سابقاً...');
    const since = new Date(Date.now() - days * 864e5).toISOString(), found = new Map();
    try {
      for (let i = 0; i < want.length; i += 100) {
        const { data: rows, error } = await sb.from(S.TABLE).select('id_number,status,result,error,created_at').in('id_number', want.slice(i, i + 100))
          .in('status', ['success', 'failed']).gte('created_at', since).order('created_at', { ascending: false });
        if (error) throw error;
        // the latest real answer (an error such as a timeout does not count as done)
        for (const r of rows || []) if (!found.has(r.id_number) && S.rowModel(r.status, r.result, r.error).kind !== 'error') found.set(r.id_number, r);
      }
      if (st.items !== items) return;
      let n = 0;
      for (const x of items) {
        const r = found.get(x.id);
        if (r && x.status === 'pending') { Object.assign(x, { status: r.status, prev: true, result: r.result || '', error: r.error || '', at: r.created_at, save: 'prev' }); n++; }
      }
      prevNote(n ? `${fmtN(n)} من أرقام الملف استُعلم عنها سابقاً (خلال ${fmtN(days)} يوماً) — لن تُرسل مرة أخرى ونتائجها ظاهرة. لإعادة أي رقم اضغط «إعادة المعالجة».` : '');
    } catch (e) {
      if (st.items === items) prevNote('تعذّر التحقق من الأرقام المستعلم عنها سابقاً (' + S.dbErr(e) + ') — ستُعالج كلها.');
    } finally {
      if (st.items === items) { st.prevChecked = true; st.prevChecking = false; render(); syncStart(); }
    }
  }
  /** «إعادة المعالجة»: a processed number goes back into the queue. */
  function requeue(list) {
    let n = 0;
    for (const x of list) if (DONE.includes(x.status)) { Object.assign(x, { status: 'pending', result: '', error: '', prev: false, save: undefined, at: undefined }); n++; }
    st.sel.clear();
    prevNote(n ? `أُعيد ${fmtN(n)} إلى الطابور — سيُعالج مرة أخرى.` : '');
    render(); syncStart();
  }
  /** «ابدأ من الصف رقم»: everyone still waiting on an earlier Excel row is set aside. */
  function fromRow(v) {
    const n = Math.floor(Number(v));
    if (!(n > 0)) { prevNote('اكتب رقم صف صحيحاً كما في ملف Excel.'); return; }
    if (st.running) return;
    if (!st.items.some((x) => x.status === 'pending' && x.row >= n)) { prevNote(`لا يوجد رقم بانتظار المعالجة من الصف ${fmtN(n)} فما بعده.`); return; }
    const before = st.items.filter((x) => x.status === 'pending' && x.row < n);
    before.forEach((x) => { x.status = 'excluded'; });
    if (st.sort && st.sort.key !== 'row') { st.sort = { key: 'row', dir: 1 }; FO.sortItems(st.items, 'row', 1); }
    prevNote(`تبدأ المعالجة من الصف ${fmtN(n)} — استُبعد ${fmtN(before.length)} قبله (يمكن إرجاعهم).`);
    render(); syncStart();
  }

  /* ---------------- preview: Excel order, sorting, choosing who is processed ---------------- */
  function renderPrevRows() {
    const body = $('#bpPrevBody'); if (!body) return;
    const sel = st.sel || (st.sel = new Set());
    for (const x of [...sel]) if (!st.items.includes(x)) sel.delete(x);
    const q = String(st.q || '').trim().toLowerCase(), qd = C.normalizeId(q) || q.replace(/\s/g, '');
    const pf = st.pf || 'all';
    const pfBox = $('#bpPrevFilter');
    if (pfBox) pfBox.replaceChildren(el('div', { class: 'cq-filter', role: 'group', 'aria-label': 'عرض أرقام الملف' }, el('span', { class: 'muted' }, 'عرض:'),
      PF.filter(([f]) => f === 'all' || f === pf || st.items.some((x) => pfPass(x, f))).map(([f, t]) => el('button', { type: 'button', class: 'btn small' + (pf === f ? ' primary' : ''), 'aria-pressed': pf === f ? 'true' : 'false', 'data-pf': f,
        onclick: () => { st.pf = f; render(); } }, t, ' ', el('span', { class: 'cq-fn' }, `(${fmtN(st.items.filter((x) => pfPass(x, f)).length)})`)))));
    const list = st.items.map((x, i) => [x, i]).filter(([x]) => pfPass(x, pf) && (!q || String(x.name || '').toLowerCase().includes(q) || (qd && String(x.id || '').includes(qd))));
    const multi = FO.multiSheet(st.items);
    const pickable = (x) => x.status !== 'invalid' && x.status !== 'running';
    const shownPick = list.map(([x]) => x).filter(pickable);
    const sortTh = (key, label) => {
      const on = st.sort && st.sort.key === key;
      return el('th', { 'aria-sort': on ? (st.sort.dir === 1 ? 'ascending' : 'descending') : 'none' },
        el('button', { type: 'button', class: 'cq-sortbtn' + (on ? ' on' : ''), 'data-sort': key, disabled: st.running || undefined, onclick: () => sortBy(key) },
          label, on ? (st.sort.dir === 1 ? ' ▲' : ' ▼') : ''));
    };
    $('#bpPrevHead').replaceChildren(el('tr', {},
      el('th', { class: 'cq-selcol' }, el('input', { type: 'checkbox', id: 'bpPrevAll', 'aria-label': 'تحديد كل الظاهرين', checked: shownPick.length && shownPick.every((x) => sel.has(x)) || undefined,
        onchange: (e) => { shownPick.forEach((x) => (e.target.checked ? sel.add(x) : sel.delete(x))); render(); } })),
      sortTh('row', 'صف Excel'), sortTh('name', 'الاسم'), sortTh('id', 'رقم الهوية / الإقامة'), el('th', {}, 'الحالة'), el('th', {})));
    const picked = [...sel], canEx = picked.filter((x) => x.status === 'pending').length, canBack = picked.filter((x) => x.status === 'excluded').length,
      canAgain = st.running ? 0 : picked.filter((x) => DONE.includes(x.status)).length;
    $('#bpPrevBulk').replaceChildren(...(!picked.length ? [] : [
      el('span', { class: 'muted' }, `المحدد: ${fmtN(picked.length)}`),
      canEx ? el('button', { class: 'btn small cq-delbtn', type: 'button', id: 'bpExclude', onclick: () => setExcluded(picked, true) }, `استبعاد (${fmtN(canEx)})`) : '',
      canBack ? el('button', { class: 'btn small', type: 'button', id: 'bpInclude', onclick: () => setExcluded(picked, false) }, `إرجاع (${fmtN(canBack)})`) : '',
      canAgain ? el('button', { class: 'btn small', type: 'button', id: 'bpAgainSel', onclick: () => requeue(picked) }, `إعادة المعالجة (${fmtN(canAgain)})`) : '',
      el('button', { class: 'btn small', type: 'button', id: 'bpOnly', onclick: () => onlySelected(picked) }, 'معالجة المحدد فقط'),
      el('button', { class: 'btn small', type: 'button', onclick: () => { sel.clear(); render(); } }, 'إلغاء التحديد')]));
    // a processed number shows its answer (مؤمَّن / بدون تأمين / خطأ), and «استُعلم سابقاً» with the date when it came from an earlier lookup
    const state = (x) => (x.status === 'success' || (x.status === 'failed' && kindOf(x) !== 'error')
      ? [S.insPill(kindOf(x)), x.prev ? el('span', { class: 'pill cq-sv-prev', title: S.fmtDT(x.at) }, 'استُعلم سابقاً ', data(fmtShort(x.at))) : '']
      : el('span', { class: 'pill cq-s-' + x.status }, STATE[x.status]));
    const nowBtn = (x) => x.status !== 'pending' ? ''
      : st.next === x ? el('span', { class: 'pill cq-s-running' }, 'التالي')
      : el('button', { class: 'btn small cq-pick', type: 'button', title: 'معالجة هذا الرقم قبل غيره', onclick: () => queryNow(x) }, st.running ? 'اجعله التالي' : 'استعلم الآن');
    const acts = (x, i) => [nowBtn(x), actsMore(x, i)];
    const actsMore = (x, i) => x.status === 'excluded' ? el('button', { class: 'btn small cq-back', type: 'button', onclick: () => setExcluded([x], false) }, 'إرجاع')
      : DONE.includes(x.status) && !st.running ? el('button', { class: 'btn small bp-again', type: 'button', title: 'يُعاد هذا الرقم إلى الطابور ليُعالج مرة أخرى', onclick: () => requeue([x]) }, 'إعادة المعالجة')
      : x.status === 'pending' && !st.running && st.items.slice(0, i).some((y) => y.status === 'pending')
        ? el('button', { class: 'btn small cq-from', type: 'button', title: 'استبعاد كل من قبله ممن ينتظر، فتبدأ المعالجة من هذا الصف', onclick: () => fromHere(x, i) }, 'ابدأ من هنا') : '';
    if (!list.length) { body.replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'muted' }, q ? 'لا يوجد في الملف اسم أو رقم بهذا البحث.' : 'لا توجد أرقام بهذا التصنيف.'))); return; }
    body.replaceChildren(...list.map(([x, i]) => el('tr', { class: [i === st.idx && st.running ? 'cq-now' : '', x.status === 'excluded' ? 'cq-excl' : ''].join(' ').trim() || undefined },
      el('td', { class: 'cq-selcol' }, pickable(x) ? el('input', { type: 'checkbox', class: 'cq-psel', 'aria-label': 'تحديد ' + (x.name || x.id), checked: sel.has(x) || undefined,
        onchange: (e) => { if (e.target.checked) sel.add(x); else sel.delete(x); render(); } }) : ''),
      el('td', { class: 'num cq-rowno' }, data(FO.rowLabel(x, multi))), el('td', {}, data(x.name || '—')), el('td', { class: 'num' }, data(x.id || '—')),
      el('td', {}, state(x)), el('td', { class: 'cq-acts' }, acts(x, i)))));
  }
  function sortBy(key) {
    if (st.running) return;
    const dir = st.sort && st.sort.key === key ? -st.sort.dir : 1;
    st.sort = { key, dir };
    FO.sortItems(st.items, key, dir);
    st.idx = -1;
    render();
  }
  const prevNote = (t) => { const m = $('#bpPrevNote'); if (m) m.textContent = t; };
  function setExcluded(list, on) {
    let n = 0;
    for (const x of list) {
      if (on && x.status === 'pending') { x.status = 'excluded'; n++; if (st.next === x) st.next = null; } else if (!on && x.status === 'excluded') { x.status = 'pending'; n++; }
    }
    st.sel.clear();
    prevNote(n ? (on ? `استُبعد ${fmtN(n)} — لن يُعالج.` : `أُرجع ${fmtN(n)} إلى الطابور.`) : '');
    render(); syncStart();
  }
  function onlySelected(list) {
    const keep = new Set(list), out = st.items.filter((x) => x.status === 'pending' && !keep.has(x));
    for (const x of list) if (x.status === 'excluded') x.status = 'pending';
    out.forEach((x) => { x.status = 'excluded'; });
    st.sel.clear();
    prevNote(`ستُعالج الأرقام المحددة فقط — استُبعد ${fmtN(out.length)} غيرها (يمكن إرجاعها).`);
    render(); syncStart();
  }
  /** «استعلم الآن» (nothing running: starts with this number) / «اجعله التالي» (during a run: right after the current one). */
  function queryNow(x) {
    if (!x || x.status !== 'pending') return;
    st.next = x;
    if (st.running) { prevNote(`الرقم ${x.id} سيُعالج بعد المهمة الحالية.`); render(); return; }
    const why = blocker();
    if (why) { st.next = null; prevNote(why); syncStart(); render(); return; }
    start();
  }
  function fromHere(x, i) {
    const before = st.items.slice(0, i).filter((y) => y.status === 'pending');
    before.forEach((y) => { y.status = 'excluded'; });
    prevNote(`تبدأ المعالجة من الصف ${FO.rowLabel(x, FO.multiSheet(st.items))} — استُبعد ${fmtN(before.length)} قبله (يمكن إرجاعهم).`);
    render(); syncStart();
  }

  /* ---------------- wiring ---------------- */
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return; // only this window's own messages (the extension's content script posts here)
    const d = ev.data;
    if (typeof d === 'string' && PINGS.has(d)) return onPing(); // the heartbeat sent as plain text
    if (!d || typeof d !== 'object') return;
    if (PINGS.has(d.type)) onPing();
    else if (d.type === MSG.done) onDone(d);
  });
  $('#bpFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) onFile(f); e.target.value = ''; });
  const drop = $('#bpDrop');
  ['dragover', 'dragenter'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  $('#bpPause').addEventListener('click', () => (st.running ? pause() : start()));
  $('#bpSkip').addEventListener('click', skip);
  $('#bpRetry').addEventListener('click', retryErrors);
  $('#bpExport').addEventListener('click', () => { const f = st.filter || 'all'; exportRows(resultRows().filter((r) => S.passes(f, r.m)), FILTER_NAME[f] || f); });
  $('#bpExportIns').addEventListener('click', () => exportRows(resultRows().filter((r) => r.m.kind === 'insured'), 'من لديهم تأمين'));
  $('#bpGoLogin').addEventListener('click', () => { if (window.UIShell) window.UIShell.go('cq'); const a = $('#cqAuth'); if (a) a.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  window.addEventListener('beforeunload', (e) => { if (st.running || st.items.some((x) => x.save === 'saving' || x.save === 'unsaved')) { e.preventDefault(); e.returnValue = ''; } });
  if (sb) {
    sb.auth.getSession().then(({ data: d }) => setUser(d && d.session ? d.session.user : null)).catch(() => setUser(null));
    sb.auth.onAuthStateChange((_ev, session) => setUser(session ? session.user : null));
  } else setUser(null);
})();
