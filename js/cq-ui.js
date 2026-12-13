/* «استعلام بالجلسات» page: read ID numbers from an Excel file, then for each number ask the CHI Helper
   Chrome extension (window.postMessage, same window) to open the lookup and send back its CAPTCHA image,
   show the image to the employee, pass on the text they type, keep the result, and move on to the next
   number. The employee solves every CAPTCHA; nothing here solves one.
   Messages:  page → extension  START_QUERY_FROM_UI {idNumber} · SUBMIT_CAPTCHA_FROM_UI {text}
              extension → page  CAPTCHA_READY_TO_UI {image} · RESULT_READY_TO_UI {result | error}
   A new CAPTCHA_READY_TO_UI after an answer means a wrong code: the same number is asked again (not an error).
   Only messages from this window itself are accepted (the extension's content script posts here).
   Every final result (success or error) is saved at once to Supabase (table insurance_results, signed-in
   employees only — RLS «authenticated»), and the history section reads it back for every employee. */
(function () {
  'use strict';
  const C = window.ChiCore, E = window.PatientEngine;
  const $ = (s, r = document) => r.querySelector(s);
  if (!$('#v-cq') || !C || !E) return;

  const MSG = { start: 'START_QUERY_FROM_UI', submit: 'SUBMIT_CAPTCHA_FROM_UI', captcha: 'CAPTCHA_READY_TO_UI', result: 'RESULT_READY_TO_UI' };
  // waiting limits (a test may lower them through window.CQ_EXT_TIMEOUTS)
  const T = Object.assign({ captcha: 30000, result: 90000 }, window.CQ_EXT_TIMEOUTS || {});
  const STOP_AFTER_NET_ERRORS = 3; // the extension stopped answering: pause instead of failing every remaining number
  const TARGET_ORIGIN = /^https?:$/.test(location.protocol) ? location.origin : '*'; // file:// has no origin to name
  // Supabase project of the platform. The publishable key is public by design; access is decided by RLS
  // (insurance_results: authenticated users only), so nothing is readable before an employee signs in.
  const SB_URL = 'https://eqtsihgozsuhbmhcpubh.supabase.co';
  const SB_KEY = 'sb_publishable_MM5b7FwN5JWEZ5b0zEyuQw_l-epIX04';
  const TABLE = 'insurance_results';
  // Staff sign in with a username: Supabase Auth needs an email, so «name» is stored as «name@staff.local»
  // (never used for mail). A full email typed in the box is used as is.
  const USER_DOMAIN = 'staff.local';
  const toLogin = (v) => { const t = String(v || '').trim().toLowerCase(); return t.includes('@') ? t : `${t}@${USER_DOMAIN}`; };
  const shownName = (email) => String(email || '').replace(new RegExp('@' + USER_DOMAIN.replace('.', '\\.') + '$', 'i'), '');
  const HIST_PAGE = 100;
  const sb = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'nsp-cq-auth' } })
    : null;
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');
  const fmtDT = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-GB', { hour12: false }).replace(',', ''); };
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(Infinity)) if (k !== undefined && k !== null && k !== false && k !== '') n.append(k.nodeType ? k : String(k));
    return n;
  }
  const keep = (n) => { n.setAttribute('data-keep', ''); return n; };
  const data = (v) => keep(el('bdi', {}, v));

  const STATUS = { pending: 'بالانتظار', running: 'جارٍ الاستعلام', success: 'تم', failed: 'خطأ', skipped: 'تم التخطي', invalid: 'رقم غير صالح' };
  const SAVE = { saving: 'جارٍ الحفظ', saved: 'محفوظ', unsaved: 'لم يُحفظ' };
  const st = {
    fileName: '', items: [], idx: -1, running: false, busy: false,
    session: null,          // set while a CAPTCHA is on screen and waiting for the employee's answer
    wait: null,             // { kind: 'captcha'|'result', item, my, timer } — what the page expects from the extension
    extSeen: false,         // the extension has answered at least once since the page opened
    netErrors: 0, exported: true, seq: 0, // seq: drops a late answer after pause/resume or a new image
    user: null, staff: null,  // staff: true/false from public.is_staff(), null while unknown
    hist: { rows: [], q: '', more: false, loading: false },
  };

  /* ---------------- channel: CHI Helper extension ---------------- */
  class ChannelError extends Error { constructor(msg, net) { super(msg); this.net = !!net; } }
  const toExt = (msg) => window.postMessage(msg, TARGET_ORIGIN);
  function clearWait() { if (st.wait) { clearTimeout(st.wait.timer); st.wait = null; } }
  function waitFor(kind, item) {
    clearWait();
    const my = st.seq;
    st.wait = { kind, item, my, timer: setTimeout(() => onTimeout(kind, item, my), T[kind]) };
  }
  function onTimeout(kind, item, my) {
    if (!st.wait || st.wait.my !== my || st.wait.item !== item || !st.running) return;
    st.wait = null;
    if (!st.extSeen) return pause('لم ترد إضافة CHI Helper — تأكد أنها مثبتة ومفعّلة في Chrome وأن هذه الصفحة مفتوحة في Chrome، ثم اضغط «متابعة».');
    fail(item, new ChannelError(kind === 'captcha' ? 'لم تصل صورة التحقق من الإضافة في الوقت المحدد' : 'لم تصل النتيجة من الإضافة في الوقت المحدد', true));
  }
  function setExtSeen() {
    if (st.extSeen) return;
    st.extSeen = true;
    const b = $('#cqExtState'); if (b) { b.textContent = 'تعمل — وصل رد من الإضافة'; b.className = 'pill cq-sv-saved'; }
  }
  const WRONG_CODE = /رمز\s*(التحقق\s*)?(خاطئ|غير صحيح)|خطأ في (الرمز|رمز التحقق)|wrong (captcha|code)|invalid captcha|incorrect captcha/i;
  const pick = (d, keys) => { for (const k of keys) if (d[k] !== undefined && d[k] !== null && d[k] !== '') return d[k]; return undefined; };
  const sameNumber = (d, item) => { const n = pick(d, ['idNumber', 'id_number', 'id']); return n === undefined || C.normalizeId(n) === item.id; };

  function onCaptcha(d) {
    const w = st.wait, item = st.items[st.idx];
    if (!st.running || !w || !item || w.item !== item || !sameNumber(d, item)) return;
    const src = captchaSrc(pick(d, ['captcha_b64', 'captcha', 'image', 'base64', 'img', 'data']));
    clearWait();
    if (!src) return fail(item, new ChannelError('وصلت صورة تحقق غير صالحة من الإضافة'));
    st.netErrors = 0; st.busy = false; st.session = { at: Date.now() };
    showCaptcha(src);
    if (w.kind === 'result') {
      // an image after an answer = wrong code: ask again for the SAME number, not an error
      item.tries = (item.tries || 1) + 1;
      setMsg(`${String(pick(d, ['error', 'message']) || 'رمز خاطئ')} — أدخل الرمز الظاهر في الصورة الجديدة (المحاولة ${fmtN(item.tries)}).`, true);
    } else setMsg('');
  }

  function onResult(d) {
    const w = st.wait, item = st.items[st.idx];
    if (!st.running || !w || !item || w.item !== item || !sameNumber(d, item)) return;
    const err = pick(d, ['error']);
    const res = pick(d, ['result', 'html', 'text', 'data']);
    if (err !== undefined && res === undefined && pick(d, ['captcha_b64', 'captcha', 'image']) !== undefined) return onCaptcha(d); // wrong code sent as a result
    if (err !== undefined && res === undefined && WRONG_CODE.test(String(err))) {
      // wrong code reported first, new image to follow in its own CAPTCHA_READY_TO_UI: keep waiting for it, same number
      waitFor('result', item);
      setMsg(`${String(err)} — بانتظار صورة تحقق جديدة من الإضافة...`, true);
      return;
    }
    clearWait();
    st.busy = false; st.session = null;
    if (err !== undefined && res === undefined) return fail(item, new ChannelError(String(err)));
    const text = resultText(res);
    if (!text) return fail(item, new ChannelError('وصلت نتيجة فارغة من الإضافة'));
    st.netErrors = 0;
    Object.assign(item, { status: 'success', result: text, error: '', at: new Date().toISOString() });
    st.exported = false;
    setMsg('تم الاستعلام — الرقم التالي...');
    showLast(item);
    saveItem(item);
    next();
  }

  window.addEventListener('message', (ev) => {
    // only this window itself: the extension's content script posts here; frames and other sites are ignored
    if (ev.source !== window) return;
    if (TARGET_ORIGIN !== '*' && ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
    if (d.type === MSG.captcha) { setExtSeen(); onCaptcha(d); }
    else if (d.type === MSG.result) { setExtSeen(); onResult(d); }
  });

  /** captcha_b64 → a data: URL for an image only (raw base64 or an existing data:image/… URL). */
  function captchaSrc(b64) {
    const s = String(b64 || '').trim();
    if (/^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/.test(s)) return s.replace(/\s+/g, '');
    const raw = s.replace(/\s+/g, '');
    if (!raw || !/^[A-Za-z0-9+/]+=*$/.test(raw)) return '';
    const mime = raw.startsWith('/9j/') ? 'jpeg' : raw.startsWith('R0lG') ? 'gif' : raw.startsWith('UklG') ? 'webp' : raw.startsWith('Qk') ? 'bmp' : 'png';
    return `data:image/${mime};base64,${raw}`;
  }
  /** The extension's result as plain text: an HTML table becomes «cell | cell» lines (never inserted as HTML). */
  function resultText(r) {
    if (r === null || r === undefined) return '';
    if (typeof r !== 'string') return JSON.stringify(r, null, 2);
    const s = r.trim();
    if (!/<\s*(table|tr|td|th|div|span|p|br|li|b|strong)\b/i.test(s)) return s;
    const doc = new DOMParser().parseFromString(s, 'text/html'); // inert document: no scripts run, nothing loads
    doc.querySelectorAll('script,style,noscript,template').forEach((n) => n.remove());
    const rows = [...doc.querySelectorAll('tr')];
    const clean = (t) => t.replace(/[ \t\u00a0]+/g, ' ').trim();
    if (rows.length) return rows.map((tr) => [...tr.querySelectorAll('th,td')].map((c) => clean(c.textContent)).filter(Boolean).join(' | ')).filter(Boolean).join('\n');
    doc.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
    doc.querySelectorAll('p,div,li').forEach((b) => b.append('\n'));
    return doc.body.textContent.split('\n').map(clean).filter(Boolean).join('\n');
  }

  /* ---------------- file ---------------- */
  async function onFile(file) {
    const status = $('#cqStatus');
    if (st.running) { status.className = 'status err'; status.textContent = 'أوقف الاستعلام الجاري أولاً قبل رفع ملف جديد.'; return; }
    if (st.items.some((x) => x.save === 'unsaved' || x.save === 'saving') && !confirm('توجد نتائج لم تُحفظ في قاعدة البيانات بعد وستُمسح من الصفحة. متابعة؟')) return;
    status.className = 'status'; status.textContent = 'جاري قراءة الملف...';
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const book = E.readWorkbook(XLSX, wb);
      const R = C.buildRoster(book, E);
      const noId = R.sheets.filter((s) => s.idCol < 0 && s.headers.length);
      st.fileName = file.name;
      st.items = [
        ...R.people.map((p) => ({ id: p.id, name: p.names[0] || '', rows: p.sources.length, status: 'pending', result: '', error: '', at: '' })),
        ...R.others.map((p) => ({ id: C.displayId(p), name: p.names[0] || '', rows: p.sources.length, status: 'invalid', result: '', error: 'ليس رقم هوية وطنية أو إقامة صالحاً (فارغ أو رقم حدود أو جواز أو ناقص)', at: '' })),
      ];
      st.idx = -1; st.session = null; st.exported = true; st.netErrors = 0; st.last = null;
      $('#cqLast').hidden = true;
      status.textContent = '';
      if (!R.people.length) {
        status.className = 'status err';
        status.textContent = noId.length ? 'لم يُعثر على عمود «رقم الهوية» في الملف.' : 'لا توجد أرقام هوية أو إقامة صالحة في الملف.';
      }
      renderPreview(R);
      $('#cqRun').hidden = true;
      renderResults();
    } catch (e) {
      status.className = 'status err';
      status.textContent = 'تعذّرت قراءة الملف: ' + (e.message || e);
    }
  }

  function renderPreview(R) {
    const box = $('#cqPreview');
    const valid = st.items.filter((x) => x.status !== 'invalid');
    const invalid = st.items.length - valid.length;
    const cols = R.sheets.filter((s) => s.idCols && s.idCols.length).flatMap((s) => s.idCols.map((i) => String(s.headers[i] || ''))) ;
    const SHOW = 50;
    box.hidden = false;
    box.replaceChildren(
      el('div', { class: 'chi-roster-h' },
        el('div', {},
          el('h3', {}, 'معاينة قبل البدء'),
          el('p', { class: 'muted' }, data(st.fileName), ` — ${fmtN(R.counts.rows)} صفاً، ${fmtN(valid.length)} رقماً فريداً سيُستعلم عنه`,
            invalid ? ` · ${fmtN(invalid)} لا يُستعلم عنه (رقم غير صالح أو فارغ)` : '',
            R.counts.duplicateRows ? ` · ${fmtN(R.counts.duplicateRows)} صفاً مكرراً دُمج` : ''),
          cols.length ? el('p', { class: 'chi-natline' }, 'أعمدة الرقم المقروءة: ', cols.map((c, i) => [i ? '، ' : '', keep(el('b', {}, el('bdi', {}, c)))])) : ''),
        el('div', { class: 'chi-roster-act' },
          el('button', { class: 'btn primary', type: 'button', id: 'cqStart', onclick: start }, el('span', {}, 'بدء')))),
      el('div', { class: 'warn cq-hint', id: 'cqStartHint', role: 'status', hidden: true }),
      el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
        el('thead', {}, el('tr', {}, ['#', 'الاسم', 'رقم الهوية / الإقامة', 'الصفوف', 'الحالة'].map((h) => el('th', {}, h)))),
        el('tbody', {}, st.items.slice(0, SHOW).map((x, i) => el('tr', {},
          el('td', { class: 'num' }, i + 1), el('td', {}, data(x.name || '—')), el('td', { class: 'num' }, data(x.id || '—')),
          el('td', { class: 'num' }, fmtN(x.rows)), el('td', {}, x.status === 'invalid' ? el('span', { class: 'pill cq-s-invalid' }, STATUS.invalid) : 'سيُستعلم عنه')))))),
      st.items.length > SHOW ? el('p', { class: 'muted' }, `تُعرض أول ${fmtN(SHOW)} صفاً من ${fmtN(st.items.length)}.`) : '');
    syncStart();
  }

  function syncStart() {
    const b = $('#cqStart'); if (!b) return;
    const pending = st.items.some((x) => x.status === 'pending');
    const why = !pending ? 'لا توجد أرقام بانتظار الاستعلام.' : !sb ? 'تعذّر تحميل مكتبة قاعدة البيانات — أعد تحميل الصفحة.' : !st.user ? 'سجّل الدخول أولاً — النتائج تُحفظ في قاعدة البيانات باسم حسابك.' : st.staff === false ? 'حسابك غير مفعّل لهذه الصفحة — اطلب من المسؤول إضافته لقائمة الموظفين.' : !$('#cqAgree').checked ? 'فعّل الإقرار في «تنبيه حماية البيانات» أولاً.' : '';
    b.disabled = !!why || st.running;
    const h = $('#cqStartHint');
    h.hidden = st.running || !why;
    // say plainly why «بدء» is not available, with a shortcut to the box that fixes it
    const goto = !st.user || st.staff === false ? ['#cqAuth', '#cqEmail', 'الذهاب لتسجيل الدخول'] : !$('#cqAgree').checked ? ['.cq-consent', '#cqAgree', 'الذهاب للإقرار'] : null;
    h.replaceChildren(el('strong', {}, 'زر «بدء» غير متاح بعد'), el('span', {}, why),
      goto ? el('button', { class: 'btn small', type: 'button', onclick: () => { $(goto[0]).scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => $(goto[1]).focus(), 300); } }, goto[2]) : '');
  }

  /* ---------------- run ---------------- */
  const pendingLeft = () => st.items.filter((x) => x.status === 'pending' || x.status === 'running').length;

  function start() {
    syncStart();
    if ($('#cqStart').disabled) return;
    st.running = true; st.netErrors = 0;
    $('#cqRun').hidden = false; $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    $('#cqPause').textContent = 'إيقاف مؤقت';
    syncStart();
    $('#cqRun').scrollIntoView({ behavior: 'smooth', block: 'start' });
    next();
  }

  function pause(msg) {
    st.running = false;
    if (st.idx >= 0 && st.items[st.idx] && st.items[st.idx].status === 'running') st.items[st.idx].status = 'pending';
    clearWait();
    st.session = null; st.busy = false; st.seq++;
    showCaptcha(null);
    $('#cqPause').textContent = 'متابعة';
    setMsg(msg || 'الاستعلام متوقف مؤقتاً — اضغط «متابعة» للإكمال من حيث توقفت.', !!msg);
    renderProgress(); renderResults(); syncStart();
  }

  function next() {
    if (!st.running) return;
    const i = st.items.findIndex((x) => x.status === 'pending');
    if (i < 0) return finish();
    st.idx = i;
    st.items[i].status = 'running';
    renderProgress(); renderResults();
    requestCaptcha();
  }

  function finish() {
    clearWait();
    st.running = false; st.session = null; st.idx = -1;
    showCaptcha(null);
    $('#cqNow').textContent = '';
    $('#cqNowTitle').textContent = 'اكتمل الاستعلام';
    $('#cqPause').hidden = true; $('#cqSkip').hidden = true;
    const ok = st.items.filter((x) => x.status === 'success').length, bad = st.items.filter((x) => x.status === 'failed').length;
    const unsaved = st.items.filter((x) => x.save === 'unsaved').length;
    setMsg(`انتهى: ${fmtN(ok)} نتيجة، ${fmtN(bad)} خطأ.` + (unsaved ? ` تعذّر حفظ ${fmtN(unsaved)} في قاعدة البيانات — اضغط «إعادة الحفظ».` : ' كل النتائج محفوظة في قاعدة البيانات.'), !!unsaved);
    renderProgress(); renderResults(); syncStart();
  }

  function requestCaptcha() {
    const item = st.items[st.idx];
    if (!item || !st.running) return;
    st.session = null; st.busy = true;
    ++st.seq;
    $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    $('#cqNowTitle').textContent = 'الرقم الحالي';
    $('#cqNow').replaceChildren(data(item.id), ...(item.name ? [' — ', data(item.name)] : []));
    showCaptcha(null, 'جاري طلب صورة التحقق من الإضافة...');
    waitFor('captcha', item);
    toExt({ type: MSG.start, idNumber: item.id });
  }

  function submitAnswer(ev) {
    ev.preventDefault();
    const item = st.items[st.idx];
    const text = $('#cqAnswer').value.trim();
    if (!item || !st.session || st.busy || !text) { if (!text) $('#cqAnswer').focus(); return; }
    st.busy = true; st.session = null;
    $('#cqSend').disabled = true; $('#cqAnswer').disabled = true;
    setMsg('جاري إرسال الحل...');
    waitFor('result', item);
    toExt({ type: MSG.submit, text });
  }

  function fail(item, e) {
    Object.assign(item, { status: 'failed', error: e.message || String(e), at: new Date().toISOString() });
    st.exported = false; st.session = null;
    showLast(item);
    saveItem(item);
    if (e.net && ++st.netErrors >= STOP_AFTER_NET_ERRORS) {
      renderResults();
      return pause(`توقف الاستعلام بعد ${fmtN(st.netErrors)} أخطاء اتصال متتالية: ${item.error}`);
    }
    setMsg(`خطأ في الرقم ${item.id}: ${item.error} — الانتقال للرقم التالي.`, true);
    next();
  }

  function skip() {
    const item = st.items[st.idx];
    if (!item || !st.running) return;
    Object.assign(item, { status: 'skipped', error: 'تخطاه المستخدم', at: new Date().toISOString() });
    clearWait();
    st.session = null; st.busy = false; st.exported = false; st.seq++;
    setMsg('');
    next();
  }

  function showCaptcha(src, waitText) {
    const img = $('#cqImg'), wrap = $('#cqImgWrap');
    $('#cqAnswer').value = '';
    $('#cqCaptchaBox').hidden = !st.running;
    $('#cqSend').disabled = false; $('#cqAnswer').disabled = false;
    if (src) {
      img.src = src; img.hidden = false; wrap.dataset.wait = '';
      $('#cqForm').hidden = false;
      setTimeout(() => $('#cqAnswer').focus(), 0);
    } else {
      img.removeAttribute('src'); img.hidden = true; wrap.dataset.wait = waitText || '';
      $('#cqForm').hidden = true;
    }
  }
  /** The number just finished: its full result (or final error) stays on screen while the next number runs. */
  function showLast(item) {
    st.last = item;
    $('#cqLast').hidden = false;
    $('#cqLast').className = 'cq-last' + (item.status === 'success' ? '' : ' bad');
    $('#cqLastTitle').textContent = item.status === 'success' ? 'نتيجة الرقم السابق' : 'خطأ في الرقم السابق';
    $('#cqLastId').replaceChildren(data(item.id), ...(item.name ? [' — ', data(item.name)] : []));
    $('#cqLastBody').textContent = item.status === 'success' ? (item.result || '—') : item.error;
    renderLastSave();
  }
  function renderLastSave() {
    const x = st.last; if (!x || $('#cqLast').hidden) return;
    $('#cqLastSave').replaceChildren(x.save ? el('span', { class: 'pill cq-sv-' + x.save, title: x.saveErr || undefined }, SAVE[x.save]) : '');
  }
  function setMsg(text, err) { const m = $('#cqRunMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = text; }

  /* ---------------- progress & results ---------------- */
  function renderProgress() {
    const q = st.items.filter((x) => x.status !== 'invalid');
    const done = q.filter((x) => x.status === 'success' || x.status === 'failed' || x.status === 'skipped').length;
    const pct = q.length ? Math.round((done / q.length) * 100) : 0;
    $('#cqBar').style.width = pct + '%';
    $('#cqBar').parentElement.setAttribute('aria-valuenow', pct);
    const ok = q.filter((x) => x.status === 'success').length, bad = q.filter((x) => x.status === 'failed').length;
    $('#cqProgTxt').textContent = `${fmtN(done)} / ${fmtN(q.length)} (${pct}%) — متبقٍ ${fmtN(pendingLeft())} · نتائج ${fmtN(ok)} · أخطاء ${fmtN(bad)}`;
  }

  function renderResults() {
    const box = $('#cqResults');
    const touched = st.items.some((x) => x.status !== 'pending' && x.status !== 'invalid');
    box.hidden = !st.items.length || (!touched && !st.running);
    if (box.hidden) return;
    const failed = st.items.filter((x) => x.status === 'failed' || x.status === 'skipped').length;
    $('#cqRetry').hidden = !failed || st.running;
    $('#cqInfo').textContent = `${fmtN(st.items.length)} رقم`;
    $('#cqTable').replaceChildren(el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {}, ['#', 'رقم الهوية / الإقامة', 'الاسم', 'الحالة', 'النتيجة / الخطأ', 'وقت الاستعلام', 'قاعدة البيانات'].map((h) => el('th', {}, h)))),
      el('tbody', {}, st.items.map((x, i) => el('tr', { class: i === st.idx && st.running ? 'cq-now' : undefined },
        el('td', { class: 'num' }, i + 1),
        el('td', { class: 'num' }, data(x.id || '—')),
        el('td', {}, data(x.name || '—')),
        el('td', {}, el('span', { class: 'pill cq-s-' + x.status }, STATUS[x.status])),
        el('td', { class: 'cq-res' }, x.status === 'success' ? data(x.result || '—') : x.error ? el('span', { class: 'cq-err' }, data(x.error)) : ''),
        el('td', { class: 'num' }, data(fmtDT(x.at))),
        el('td', {}, x.save ? el('span', { class: 'pill cq-sv-' + x.save, title: x.saveErr || undefined }, SAVE[x.save]) : '')))))));
    $('#cqResave').hidden = !st.items.some((x) => x.save === 'unsaved');
    renderLastSave();
  }

  /* ---------------- database ---------------- */
  const dbErr = (e) => {
    const m = String((e && (e.message || e.error_description || e.msg)) || e || '');
    if (/row-level security|permission denied|JWT|not authorized/i.test(m)) return 'لا توجد صلاحية — تأكد أن حسابك مفعّل وسجّل الدخول من جديد';
    if (/Failed to fetch|NetworkError|network/i.test(m)) return 'تعذّر الاتصال بقاعدة البيانات';
    return m || 'خطأ غير معروف';
  };
  /** Save one final result (success or final error) right away. Unsaved ones stay marked and can be re-sent. */
  async function saveItem(item) {
    if (!sb || (item.status !== 'success' && item.status !== 'failed')) return;
    item.save = 'saving'; item.saveErr = '';
    renderResults();
    const row = { id_number: item.id, status: item.status, result: item.status === 'success' ? item.result : null, error: item.status === 'failed' ? item.error : null };
    try {
      const { data: ins, error } = await sb.from(TABLE).insert(row).select('id_number,status,result,error,created_at').single();
      if (error) throw error;
      item.save = 'saved';
      histPrepend(ins || Object.assign({ created_at: new Date().toISOString() }, row));
    } catch (e) {
      item.save = 'unsaved'; item.saveErr = dbErr(e);
      if (!st.running) setMsg('تعذّر حفظ بعض النتائج: ' + item.saveErr, true);
    }
    renderResults();
  }
  function resaveAll() { st.items.filter((x) => x.save === 'unsaved').forEach(saveItem); }

  /* ---------------- history (all employees) ---------------- */
  const HIST_STATUS = { success: 'تم', failed: 'خطأ' };
  function histMatches(r) { return !st.hist.q || String(r.id_number || '').includes(st.hist.q); }
  function histPrepend(r) { if (!st.user || !histMatches(r)) return; st.hist.rows.unshift(r); renderHist(); }
  async function loadHist(append) {
    if (!sb || !st.user || st.staff === false) { st.hist.rows = []; renderHist(); return; }
    if (st.hist.loading) return;
    st.hist.loading = true;
    $('#cqHistMsg').textContent = 'جاري التحميل...';
    const from = append ? st.hist.rows.length : 0;
    try {
      let q = sb.from(TABLE).select('id_number,status,result,error,created_at').order('created_at', { ascending: false }).range(from, from + HIST_PAGE - 1);
      if (st.hist.q) q = q.ilike('id_number', `%${st.hist.q}%`);
      const { data: rows, error } = await q;
      if (error) throw error;
      st.hist.rows = append ? st.hist.rows.concat(rows) : rows;
      st.hist.more = rows.length === HIST_PAGE;
      $('#cqHistMsg').textContent = '';
    } catch (e) {
      $('#cqHistMsg').textContent = 'تعذّر تحميل السجل: ' + dbErr(e);
    } finally { st.hist.loading = false; }
    renderHist();
  }
  function renderHist() {
    const box = $('#cqHistTable');
    $('#cqHistMore').hidden = !st.user || !st.hist.more;
    $('#cqHistRefresh').disabled = !st.user;
    $('#cqHistQ').disabled = !st.user;
    if (!st.user) { $('#cqHistInfo').textContent = ''; $('#cqHistMsg').textContent = 'سجّل الدخول لعرض الاستعلامات السابقة.'; box.replaceChildren(); return; }
    if (st.staff === false) { $('#cqHistInfo').textContent = ''; $('#cqHistMsg').textContent = 'حسابك غير مفعّل لعرض السجل.'; box.replaceChildren(); return; }
    $('#cqHistInfo').textContent = `${fmtN(st.hist.rows.length)} سجل` + (st.hist.more ? '+' : '');
    if (!st.hist.rows.length) { box.replaceChildren(el('p', { class: 'muted' }, st.hist.q ? 'لا توجد نتائج لهذا الرقم.' : 'لا توجد استعلامات محفوظة بعد.')); return; }
    box.replaceChildren(el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {}, ['رقم الهوية / الإقامة', 'الحالة', 'النتيجة / الخطأ', 'وقت الاستعلام'].map((h) => el('th', {}, h)))),
      el('tbody', {}, st.hist.rows.map((r) => el('tr', {},
        el('td', { class: 'num' }, data(r.id_number || '—')),
        el('td', {}, el('span', { class: 'pill cq-s-' + (r.status === 'success' ? 'success' : 'failed') }, HIST_STATUS[r.status] || data(r.status || '—'))),
        el('td', { class: 'cq-res' }, r.status === 'success' ? data(r.result || '—') : el('span', { class: 'cq-err' }, data(r.error || r.result || '—'))),
        el('td', { class: 'num' }, data(fmtDT(r.created_at)))))))));
  }

  /* ---------------- sign-in ---------------- */
  const authMsg = (text, err) => { const m = $('#cqAuthMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = text; };
  function setUser(u) {
    const changed = (st.user && st.user.id) !== (u && u.id);
    st.user = u || null;
    $('#cqLogin').hidden = !!st.user;
    $('#cqWho').hidden = !st.user;
    $('#cqWhoEmail').textContent = st.user ? shownName(st.user.email) : '';
    if (!st.user && st.running) pause('انتهت جلسة الدخول — سجّل الدخول ثم اضغط «متابعة».');
    syncStart();
    if (changed) { st.staff = null; st.hist.rows = []; checkStaff().then(() => loadHist()); } else renderHist();
  }
  /** Is this account on the staff list (public.is_staff)? Without it the database returns nothing and refuses saves. */
  async function checkStaff() {
    if (!sb || !st.user) return;
    try {
      const { data: ok, error } = await sb.rpc('is_staff');
      if (error) throw error;
      st.staff = ok === true;
    } catch (e) { st.staff = null; } // unknown (older database without the function): let RLS decide
    if (st.staff === false) authMsg('حسابك غير مفعّل لهذه الصفحة — اطلب من المسؤول إضافته لقائمة الموظفين.', true);
    syncStart();
  }
  async function login(ev) {
    ev.preventDefault();
    if (!sb) return authMsg('تعذّر تحميل مكتبة قاعدة البيانات — أعد تحميل الصفحة.', true);
    $('#cqLoginBtn').disabled = true; authMsg('جاري الدخول...');
    try {
      const { data: d, error } = await sb.auth.signInWithPassword({ email: toLogin($('#cqEmail').value), password: $('#cqPass').value });
      if (error) throw error;
      $('#cqPass').value = '';
      authMsg('');
      setUser(d.user);
    } catch (e) {
      const m = String(e.message || e);
      authMsg(/invalid login|invalid credentials/i.test(m) ? 'اسم المستخدم أو كلمة المرور غير صحيحة.' : /email not confirmed/i.test(m) ? 'لم يُؤكَّد البريد الإلكتروني لهذا الحساب بعد.' : 'تعذّر الدخول: ' + dbErr(e), true);
    } finally { $('#cqLoginBtn').disabled = false; }
  }
  async function logout() {
    if (st.running) pause();
    try { await sb.auth.signOut(); } catch (e) { /* local session is cleared anyway */ }
    setUser(null);
  }

  function retryFailed() {
    if (st.running) return;
    st.items.forEach((x) => { if (x.status === 'failed' || x.status === 'skipped') Object.assign(x, { status: 'pending', error: '', save: undefined, saveErr: '', tries: 0 }); });
    $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    renderProgress(); renderResults(); syncStart();
    start();
  }

  function exportXlsx() {
    if (!st.items.length) return;
    const rows = st.items.map((x) => ({
      'رقم الهوية': x.id, 'الاسم': x.name, 'الحالة': STATUS[x.status],
      'النتيجة': x.status === 'success' ? x.result : '', 'الخطأ': x.status === 'success' ? '' : x.error, 'وقت الاستعلام': fmtDT(x.at),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 14 }, { wch: 30 }, { wch: 14 }, { wch: 60 }, { wch: 40 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'النتائج');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
    XLSX.writeFile(wb, `استعلام أرقام الهوية - ${stamp}.xlsx`, { compression: true });
    st.exported = true;
  }

  /* ---------------- wiring ---------------- */
  try { localStorage.removeItem('nsp-cq-url'); } catch (e) { /* the old service URL is no longer used */ }
  $('#cqAgree').addEventListener('change', syncStart);
  $('#cqFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) onFile(f); e.target.value = ''; });
  const drop = $('#cqDrop');
  ['dragover', 'dragenter'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  $('#cqForm').addEventListener('submit', submitAnswer);
  $('#cqSkip').addEventListener('click', skip);
  $('#cqNewImg').addEventListener('click', () => { if (st.running && !st.busy) requestCaptcha(); });
  $('#cqPause').addEventListener('click', () => { if (st.running) pause(); else { $('#cqPause').textContent = 'إيقاف مؤقت'; start(); } });
  $('#cqRetry').addEventListener('click', retryFailed);
  $('#cqExport').addEventListener('click', exportXlsx);
  $('#cqResave').addEventListener('click', resaveAll);
  $('#cqLogin').addEventListener('submit', login);
  $('#cqLogout').addEventListener('click', logout);
  $('#cqHistRefresh').addEventListener('click', () => loadHist());
  $('#cqHistMore').addEventListener('click', () => loadHist(true));
  let histTimer = 0;
  $('#cqHistQ').addEventListener('input', () => {
    clearTimeout(histTimer);
    histTimer = setTimeout(() => { st.hist.q = C.normalizeId($('#cqHistQ').value) || $('#cqHistQ').value.replace(/\D/g, ''); loadHist(); }, 350);
  });
  // results are in the database now: warn only if something could not be saved (or is being saved)
  window.addEventListener('beforeunload', (e) => { if (st.items.some((x) => x.save === 'unsaved' || x.save === 'saving')) { e.preventDefault(); e.returnValue = ''; } });
  if (sb) {
    sb.auth.getSession().then(({ data: d }) => setUser(d && d.session ? d.session.user : null)).catch(() => setUser(null));
    sb.auth.onAuthStateChange((_ev, session) => setUser(session ? session.user : null));
  } else { authMsg('تعذّر تحميل مكتبة قاعدة البيانات.', true); renderHist(); }
})();
