/* «التحقق من التأمين الصحي (كابتشا)» page: read ID numbers from an Excel file, then for each number ask the CHI Helper
   Chrome extension (window.postMessage, same window) to open the lookup and send back its CAPTCHA image,
   show the image to the employee, pass on the text they type, keep the result, and move on to the next
   number. The employee solves every CAPTCHA; nothing here solves one.
   Manual lookup (the stable flow):
     page → extension  START_QUERY_FROM_UI {idNumber}       extension → page  CAPTCHA_READY_TO_UI {b64}
     page → extension  SUBMIT_CAPTCHA_FROM_UI {text}        extension → page  RESULT_READY_TO_UI {result | error}
   A result is taken only after the employee has sent a code for that number; before that, only an error
   (e.g. the number was refused) is accepted. EXTENSION_PROCESSING_TO_UI just restarts the wait.
   A new CAPTCHA_READY_TO_UI after an answer means a wrong code: the same number is asked again (not an error).
   Only messages from this window itself are accepted (the extension's content script posts here).
   Every final result (success or error) is saved at once to Supabase (table insurance_results, signed-in
   employees only — RLS «authenticated»), and the history section reads it back for every employee. */
(function () {
  'use strict';
  const C = window.ChiCore, E = window.PatientEngine;
  const $ = (s, r = document) => r.querySelector(s);
  if (!$('#v-cq') || !C || !E) return;

  const MSG = { start: 'START_QUERY_FROM_UI', submit: 'SUBMIT_CAPTCHA_FROM_UI', captcha: 'CAPTCHA_READY_TO_UI', processing: 'EXTENSION_PROCESSING_TO_UI', connected: 'EXTENSION_CONNECTED', result: 'RESULT_READY_TO_UI' };
  const LOADING = 'جاري طلب صورة التحقق من الإضافة...', FETCHING = 'جاري جلب النتيجة... (قد تستغرق العملية حتى 30 ثانية)';
  // waiting limits (a test may lower them through window.CQ_EXT_TIMEOUTS)
  // every request waits up to 120 s; «لم تصل النتيجة» appears only once that time has really run out
  // the admin can change the wait in «لوحة الإدارة» (app_settings.wait_seconds); a test's CQ_EXT_TIMEOUTS wins
  const T = Object.assign({ captcha: 120000, result: 120000 }, window.CQ_EXT_TIMEOUTS || {});
  const T_FIXED = !!window.CQ_EXT_TIMEOUTS;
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
  const HIST_COLS = 'id,id_number,status,result,error,created_at,created_by,hidden_at,hidden_by';
  const sb = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'nsp-cq-auth' } })
    : null;
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');
  const fmtShort = (iso) => { const d = new Date(iso); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  /** date and time on two short lines (keeps the time column narrow) */
  const whenEl = (iso) => { const t = fmtShort(iso); if (!t) return ''; const [d, h] = t.split(' '); return el('span', { class: 'num cq-when2', title: fmtDT(iso) }, el('span', {}, d), el('span', {}, h)); };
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

  const STATUS = { pending: 'بالانتظار', running: 'جارٍ الاستعلام', success: 'تم', failed: 'خطأ', skipped: 'تم التخطي', invalid: 'رقم غير صالح', excluded: 'مستبعد' };
  const FO = window.FileOrder;
  const SAVE = { saving: 'جارٍ الحفظ', saved: 'محفوظ', unsaved: 'لم يُحفظ', deleted: 'حُذف من السجل', prev: 'استُعلم سابقاً' };
  const st = {
    fileName: '', items: [], idx: -1, running: false, busy: false,
    session: null,          // set while a CAPTCHA is on screen and waiting for the employee's answer
    wait: null,             // { kind: 'captcha'|'result', item, my, timer } — what the page expects from the extension
    extSeen: false, pingTimer: 0, // pingTimer: set once the extension's heartbeat has been seen         // the extension has answered at least once since the page opened
    netErrors: 0, exported: true, seq: 0, // seq: drops a late answer after pause/resume or a new image
    user: null, staff: null, admin: false, // admin: public.is_admin() — sees hidden records, restores, deletes for good, manages staff
    fileTok: 0,
    settings: { wait_seconds: 120, staff_can_hide: true, prev_days: 30, expiry_days: 30 }, // shared settings from public.app_settings
    names: {},              // user id → username (admin view of who hid a record)  // staff: true/false from public.is_staff(), null while unknown
    filter: 'all',          // results table: all | insured | none | error
    hist: { rows: [], q: '', more: false, loading: false, filter: 'all', sel: new Set(), from: '', to: '', asc: false, shown: [] }, // sel: ids of own rows ticked for deletion
  };

  /* ---------------- channel: CHI Helper extension ---------------- */
  class ChannelError extends Error { constructor(msg, net) { super(msg); this.net = !!net; } }
  const toExt = (msg) => window.postMessage(msg, TARGET_ORIGIN);
  function clearWait() { if (st.wait) { clearTimeout(st.wait.timer); clearInterval(st.wait.tick); st.wait = null; } }
  function waitFor(kind, item, fetching) {
    clearWait();
    const my = st.seq, ms = T[kind] || T.result, end = Date.now() + ms;
    // countdown shown next to the loading text, checked every second
    const tick = setInterval(() => { if (st.wait && st.wait.my === my) showCountdown(end); }, 1000);
    st.wait = { kind, item, my, end, tick, fetching: kind === 'result' && fetching, timer: setTimeout(() => onTimeout(kind, item, my), ms) };
    showCountdown(end);
  }
  function showCountdown(end) {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    // after the employee's code: the result wait is shown under the image
    if (st.wait && st.wait.kind === 'result' && st.wait.fetching) return setMsg(`${FETCHING} — المهلة المتبقية ${fmtN(left)} ث`);
    const wrap = $('#cqImgWrap'); if (!wrap || !wrap.classList.contains('cq-loading')) return;
    wrap.dataset.wait = `${wrap.dataset.base || ''} — المهلة المتبقية ${fmtN(left)} ث`;
  }
  function onTimeout(kind, item, my) {
    if (!st.wait || st.wait.my !== my || st.wait.item !== item || !st.running) return;
    st.wait = null;
    if (!st.extSeen) return pause('لم ترد إضافة CHI Helper — تأكد أنها مثبتة ومفعّلة في Chrome وأن هذه الصفحة مفتوحة في Chrome، ثم اضغط «متابعة».');
    fail(item, new ChannelError(kind === 'captcha' ? 'لم تصل صورة التحقق من الإضافة في الوقت المحدد' : 'لم تصل النتيجة من الإضافة في الوقت المحدد', true));
  }
  /** EXTENSION_PROCESSING_TO_UI: the extension is fetching the final result — say so and give it the full result time. */
  function onProcessing(d) {
    const w = st.wait, item = st.items[st.idx];
    if (!st.running || !w || !item || w.item !== item || !sameNumber(d, item)) return;
    waitFor(w.kind, item, true); // keep waiting: the full 120 s start again (after a code: «جاري جلب النتيجة...»)
  }
  function setExtSeen() {
    if (st.extSeen) return;
    st.extSeen = true;
    if (!st.pingTimer) extState(true, 'تعمل — وصل رد من الإضافة'); // no heartbeat yet: an answer still proves it is there
  }
  function extState(ok, text) { const b = $('#cqExtState'); if (b) { b.textContent = text; b.className = 'pill ' + (ok ? 'cq-sv-saved' : 'cq-sv-unsaved'); } }
  /* Heartbeat: the extension posts { type: 'EXTENSION_CONNECTED' } every 2 s. Green while they keep coming;
     red «الإضافة غير متصلة» when none has arrived for 5 s. */
  const PING_GRACE = Number(window.CQ_PING_GRACE) || 5000;
  function onPing() {
    setExtSeen();
    extState(true, 'الإضافة متصلة وجاهزة');
    clearTimeout(st.pingTimer);
    st.pingTimer = setTimeout(() => extState(false, 'الإضافة غير متصلة'), PING_GRACE);
  }
  const WRONG_CODE = /رمز\s*(التحقق\s*)?(خاطئ|غير صحيح)|خطأ في (الرمز|رمز التحقق)|wrong (captcha|code)|invalid captcha|incorrect captcha/i;
  const pick = (d, keys) => { for (const k of keys) if (d[k] !== undefined && d[k] !== null && d[k] !== '') return d[k]; return undefined; };
  const sameNumber = (d, item) => { const n = pick(d, ['idNumber', 'id_number', 'id']); return n === undefined || C.normalizeId(n) === item.id; };

  function onCaptcha(d) {
    const w = st.wait, item = st.items[st.idx];
    if (!st.running || !w || !item || w.item !== item || !sameNumber(d, item)) return;
    const src = captchaSrc(pick(d, ['b64', 'captcha_b64', 'captcha', 'image', 'base64', 'img', 'data']));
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

  const errText = (e) => (e && typeof e === 'object' ? String(e.message || e.error || JSON.stringify(e)) : String(e));
  function onResult(d) {
    const w = st.wait, item = st.items[st.idx];
    if (!st.running || !w || !item || w.item !== item || !sameNumber(d, item)) return;
    const err = pick(d, ['error']);
    const res = pick(d, ['result', 'html', 'text', 'data']);
    if (err !== undefined && res === undefined && pick(d, ['b64', 'captcha_b64', 'captcha', 'image']) !== undefined) return onCaptcha(d); // wrong code sent as a result
    if (err !== undefined && res === undefined && WRONG_CODE.test(String(err))) {
      // wrong code reported first, new image to follow in its own CAPTCHA_READY_TO_UI: keep waiting for it, same number
      waitFor('result', item);
      setMsg(`${String(err)} — بانتظار صورة تحقق جديدة من الإضافة...`, true);
      return;
    }
    if (w.kind !== 'result' && res !== undefined) return; // manual lookup: a result counts only after the employee's code
    clearWait();
    st.busy = false; st.session = null;
    if (err !== undefined) return fail(item, new ChannelError(errText(err))); // an error wins even when a result came with it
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
    if (d.type === MSG.connected) onPing();
    else if (d.type === MSG.captcha) { setExtSeen(); onCaptcha(d); }
    else if (d.type === MSG.processing) { setExtSeen(); onProcessing(d); }
    else if (d.type === MSG.result) { setExtSeen(); onResult(d); }
  });

  /** The extension sends raw base64 (event.data.b64, no data: prefix): shown as "data:image/png;base64," + b64.
      A value that already carries a data:image/… prefix is used as is, so the prefix is never added twice. */
  function captchaSrc(b64) {
    const s = String(b64 || '').trim();
    if (/^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/.test(s)) return s.replace(/\s+/g, '');
    const raw = s.replace(/\s+/g, '');
    if (!raw || !/^[A-Za-z0-9+/]+=*$/.test(raw)) return '';
    return 'data:image/png;base64,' + raw;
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

  /* ---------------- result → columns ---------------- */
  // The CHI page lists «label» then «value» on separate lines, under section headings such as
  // «البيانات الشخصية» and «بيانات التغطية». «label | value» (from an HTML table) and «label: value» are read too.
  const NO_INS = /ليس لديك تأمين|لا يوجد (لديك )?تأمين|لا توجد بيانات تأمين|غير مؤمن|no (active )?insurance/i;
  // a reply that is an error message, not an insurance answer («Error: …», «failed», «حدث خطأ», «تعذّر …»)
  const ERR_TEXT = /\b(errors?|failed|failure|exception|timed?[ -]?out|unauthori[sz]ed|forbidden|not found|bad request|server error|denied)\b|خط[أا]|فشل|تعذّ?ر|انتهت (المهلة|الجلسة)|رمز (التحقق )?(غير صحيح|خاطئ)|غير متاح(ة)? حالياً/i;
  const HEADING = /^(ال)?بيانات\s+(ال)?(شخصية|التغطية|الوثيقة|التأمين|المشترك)$|^(personal|coverage|policy|insurance)\s+(data|details|information)$/i;
  // The labels of the CHI result page, in the order they are shown (personal data, then coverage). A value can
  // take more than one line (the company name comes in Arabic, then English), so a line is a label only when it
  // is one of these; every other line belongs to the label above it.
  const LABELS = ['رقم بطاقة الأحوال / الإقامة', 'الاسم', 'اسم المشترك', 'الجنسية', 'تاريخ الميلاد', 'الجنس', 'نوع المشترك', 'صلة القرابة', 'رقم المشترك',
    'اسم شركة التأمين', 'الشبكة الطبية', 'رقم بوليصة التأمين', 'رقم الوثيقة', 'اسم حامل الوثيقة', 'الفئة', 'نسبة التحمل', 'حدود التغطية',
    'تاريخ بداية التأمين', 'تاريخ الرفع', 'تاريخ انتهاء التأمين', 'حالة الوثيقة', 'حالة التأمين'];
  const normLabel = (t) => String(t).replace(/[:：ـ]/g, '').replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').trim()
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
  const LABEL_OF = new Map(LABELS.map((l) => [normLabel(l), l]));
  const labelOrder = (k) => { const i = LABELS.indexOf(String(k).replace(/ \(\d+\)$/, '')); return i < 0 ? LABELS.length : i; };
  const parsed = new Map();
  /** → { kind: 'insured'|'none'|'unknown', fields: [[label, value]], note } */
  function parseResult(text) {
    const key = String(text || '');
    if (parsed.has(key)) return parsed.get(key);
    const lines = key.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    let out;
    const noLine = lines.find((l) => NO_INS.test(l));
    if (noLine) out = { kind: 'none', fields: [], note: noLine };
    else {
      const fields = [], seen = {}, extra = [];
      const add = (k, v) => {
        k = String(k).replace(/[:：]\s*$/, '').trim(); if (!k) return null;
        seen[k] = (seen[k] || 0) + 1;
        const f = [seen[k] > 1 ? `${k} (${seen[k]})` : k, String(v).trim()];
        fields.push(f); return f;
      };
      const known = lines.filter((l) => LABEL_OF.has(normLabel(l)) || LABEL_OF.has(normLabel(l.split(/[:：]/)[0]))).length;
      if (known < 2 && lines.some((l) => ERR_TEXT.test(l))) out = { kind: 'error', fields: [], note: key.trim() };
      else if (known >= 2) {
        // label dictionary: each known label opens a field, the lines under it (one or more) are its value
        let cur = null;
        for (const l of lines) {
          if (HEADING.test(l)) { cur = null; continue; }
          const cells = l.split(' | ');
          if (cells.length === 2) { add(LABEL_OF.get(normLabel(cells[0])) || cells[0], cells[1]); cur = null; continue; }
          const lab = LABEL_OF.get(normLabel(l));
          if (lab) { cur = add(lab, ''); continue; }
          const m = /^([^:：]{2,40})[:：]\s*(.+)$/.exec(l);
          if (m && LABEL_OF.has(normLabel(m[1]))) { cur = add(LABEL_OF.get(normLabel(m[1])), m[2]); continue; }
          if (cur) cur[1] = cur[1] ? `${cur[1]} / ${l}` : l; else extra.push(l);
        }
      } else {
        // unknown layout: «label | value», «label: value», else a label line followed by its value line
        let label = null;
        const flush = () => { if (label !== null) { extra.push(label); label = null; } };
        for (const l of lines) {
          if (HEADING.test(l)) { flush(); continue; }
          const cells = l.split(' | ');
          if (cells.length === 2) { flush(); add(cells[0], cells[1]); continue; }
          const m = label === null && /^([^:：]{2,40})[:：]\s*(.+)$/.exec(l);
          if (m && /[A-Za-z؀-ۿ]/.test(m[1])) { add(m[1], m[2]); continue; }
          if (label === null) label = l; else { add(label, l); label = null; }
        }
        flush();
      }
      if (!out) out = fields.some((f) => f[1]) ? { kind: 'insured', fields, note: extra.join(' · ') } : { kind: 'unknown', fields: [], note: key.trim() };
    }
    parsed.set(key, out);
    return out;
  }
  const INS = { insured: 'مؤمَّن', none: 'بدون تأمين', unknown: 'غير محدد', error: 'خطأ', pending: '—' };
  const FILTERS = [['all', 'الكل'], ['insured', 'مع تأمين'], ['none', 'بدون تأمين'], ['error', 'أخطاء'], ['exp', 'قريب الانتهاء / منتهي']];
  /** A date written as 2027-01-31, 2027/1/31 or 31/01/2027 (Gregorian only); null otherwise. */
  function parseDate(v) {
    const t = String(v || '');
    let m = t.match(/(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/), y, mo, d;
    if (m) { [y, mo, d] = [+m[1], +m[2], +m[3]]; } else if ((m = t.match(/(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/))) { [d, mo, y] = [+m[1], +m[2], +m[3]]; } else return null;
    if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31) return null; // a Hijri year is not compared
    return new Date(y, mo - 1, d);
  }
  /** Days until the insurance end date in the result fields (negative: already ended); null when there is none. */
  function expiryDays(fields) {
    const f = fields.find(([k]) => /انتهاء|expir/i.test(k));
    const d = f && parseDate(f[1]);
    if (!d) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return Math.round((d - today) / 864e5);
  }
  const expClass = (days) => (days === null || days === undefined ? '' : days < 0 ? 'gone' : days <= (Number(st.settings.expiry_days) || 30) ? 'soon' : '');
  const expText = (days) => (days < 0 ? `منتهي منذ ${fmtN(-days)} يوم` : days === 0 ? 'ينتهي اليوم' : `ينتهي خلال ${fmtN(days)} يوم`);
  const expPill = (m) => (m.exp ? el('span', { class: 'pill cq-exp-' + m.exp, title: 'تاريخ انتهاء التأمين' }, expText(m.expDays)) : '');
  /** One table row model for both tables: { id, name, kind, fields, note, ... } */
  function rowModel(status, result, error) {
    if (status === 'success') {
      const p = parseResult(result), expDays = p.kind === 'insured' ? expiryDays(p.fields) : null;
      return { kind: p.kind, fields: p.fields, note: p.note, expDays, exp: expClass(expDays) };
    }
    if (status === 'failed' && NO_INS.test(String(error || ''))) return { kind: 'none', fields: [], note: error };
    if (status === 'failed' || status === 'skipped' || status === 'invalid') return { kind: 'error', fields: [], note: error || result || '' };
    return { kind: 'pending', fields: [], note: '' };
  }
  /** a «success» whose text is an error message: counted, retried and filtered as an error */
  const errOk = (x) => x.status === 'success' && rowModel(x.status, x.result, x.error).kind === 'error';
  const isBad = (x) => x.status === 'failed' || errOk(x);
  const passes = (f, m) => f === 'all' || (f === 'exp' ? !!m.exp : f === m.kind);
  /** Field columns: every label in order of first appearance; the ID field is left out when it only repeats the ID column. */
  function fieldCols(rows) {
    const cols = [], dupId = {};
    for (const r of rows) for (const [k, v] of r.m.fields) {
      if (!cols.includes(k)) { cols.push(k); dupId[k] = true; }
      if (dupId[k] && C.normalizeId(v) !== r.id) dupId[k] = false;
    }
    return cols.filter((k) => !dupId[k]).map((k, i) => [k, i]).sort((a, b) => labelOrder(a[0]) - labelOrder(b[0]) || a[1] - b[1]).map((x) => x[0]);
  }
  const fieldOf = (m, k) => { const f = m.fields.find((x) => x[0] === k); return f ? f[1] : ''; };
  /* On screen the fields are grouped into a few columns so the table fits without scrolling sideways;
     the Excel exports keep one column per field (fieldCols / fieldOf). */
  const PERSON = ['اسم المشترك', 'الاسم', 'الجنسية', 'تاريخ الميلاد', 'الجنس', 'نوع المشترك', 'صلة القرابة'];
  const GROUPS = [
    { h: 'الشركة', main: 'اسم شركة التأمين', keys: ['اسم شركة التأمين', 'الشبكة الطبية', 'الفئة'] },
    { h: 'الوثيقة', keys: ['رقم بوليصة التأمين', 'رقم الوثيقة', 'رقم المشترك', 'اسم حامل الوثيقة', 'حالة الوثيقة', 'حالة التأمين'] },
    { h: 'التغطية', keys: ['نسبة التحمل', 'حدود التغطية'] },
    { h: 'مدة التأمين', keys: ['تاريخ بداية التأمين', 'تاريخ الرفع', 'تاريخ انتهاء التأمين'] },
  ];
  const SHORT = { 'الشبكة الطبية': 'الشبكة', 'رقم بوليصة التأمين': 'البوليصة', 'رقم الوثيقة': 'الوثيقة', 'رقم المشترك': 'المشترك', 'اسم حامل الوثيقة': 'حامل الوثيقة',
    'حالة الوثيقة': 'الحالة', 'حالة التأمين': 'الحالة', 'نسبة التحمل': 'التحمل', 'حدود التغطية': 'حد التغطية', 'تاريخ بداية التأمين': 'البداية', 'تاريخ الرفع': 'الرفع',
    'تاريخ انتهاء التأمين': 'الانتهاء', 'تاريخ الميلاد': 'الميلاد', 'صلة القرابة': 'القرابة' };
  const baseKey = (k) => String(k).replace(/ \(\d+\)$/, '');
  /** cols (fieldCols) → { person, groups: [{ h, main, keys }], other } holding only the labels present */
  function layoutCols(cols) {
    const used = new Set(), pick = (keys) => cols.filter((k) => keys.includes(baseKey(k)) && !used.has(k) && used.add(k));
    const person = pick(PERSON);
    const groups = GROUPS.map((g) => ({ h: g.h, main: g.main, keys: pick(g.keys) })).filter((g) => g.keys.length);
    return { person, groups, other: cols.filter((k) => !used.has(k)) };
  }
  /** «Arabic / English» → the Arabic part (the full text stays in the tooltip and the exports) */
  const shortVal = (v) => {
    const parts = String(v).split(' / ');
    if (parts.length !== 2) return String(v);
    const ar = parts.filter((p) => /[\u0600-\u06FF]/.test(p));
    return ar.length === 1 && /[A-Za-z]/.test(parts.find((p) => p !== ar[0]) || '') ? ar[0] : String(v);
  };
  /** one field as a line: «label value»; data-k / data-v carry the label and the full value */
  function kv(m, k, label) {
    const v = fieldOf(m, k); if (!v) return '';
    const sv = shortVal(v), b = baseKey(k), lab = label === false ? '' : label || SHORT[b] || b;
    return el('div', { class: 'cq-kv' + (/^[\d\s.,%\/:-]+$/.test(sv) ? ' cq-nw' : ''), 'data-k': k, 'data-v': v, title: sv !== v ? v : undefined },
      lab ? el('span', { class: 'cq-k' }, lab + (k !== b ? ` ${k.slice(b.length).trim()}` : '')) : '', /^[\d\s.,%\/:-]+$/.test(sv) ? el('bdi', { dir: 'ltr', 'data-keep': '' }, sv) : data(sv));
  }
  /** «المراجع»: ID, then the name, then gender / subscriber type … on one small line */
  function whoCell(id, name, m, lay) {
    const extra = lay.person.filter((k) => !(name && /^(الاسم|اسم المشترك)/.test(k)) && fieldOf(m, k));
    return el('td', { class: 'cq-ref' }, el('div', { class: 'cq-idv num' }, data(id || '—')),
      name ? el('div', { class: 'cq-nm' }, data(name)) : '',
      extra.length ? el('div', { class: 'cq-person' }, extra.map((k) => kv(m, k, /^(الاسم|اسم المشترك|الجنس|نوع المشترك)$/.test(baseKey(k)) ? false : undefined))) : '');
  }
  const groupHeads = (lay) => [...lay.groups.map((g) => g.h), ...(lay.other.length ? ['بيانات أخرى'] : [])];
  const groupCells = (m, lay) => [
    ...lay.groups.map((g) => el('td', { class: 'cq-grp' }, g.keys.map((k) => kv(m, k, k === g.main ? false : undefined)))),
    ...(lay.other.length ? [el('td', { class: 'cq-grp' }, lay.other.map((k) => kv(m, k, baseKey(k))))] : [])];
  function filterBar(cur, rows, onPick) {
    const n = (f) => rows.filter((r) => passes(f, r.m)).length;
    return el('div', { class: 'cq-filter', role: 'group', 'aria-label': 'عرض النتائج' },
      el('span', { class: 'muted' }, 'عرض:'),
      FILTERS.filter(([f]) => f !== 'exp' || cur === 'exp' || n('exp')).map(([f, t]) => el('button', { type: 'button', class: 'btn small' + (cur === f ? ' primary' : ''), 'aria-pressed': cur === f ? 'true' : 'false', 'data-f': f, onclick: () => onPick(f) },
        t, ' ', el('span', { class: 'cq-fn' }, `(${fmtN(n(f))})`))));
  }
  const insPill = (kind) => el('span', { class: 'pill cq-ins-' + kind }, INS[kind]);

  /* ---------------- file ---------------- */
  async function onFile(file, restored) {
    const status = $('#cqStatus');
    if (st.running) { status.className = 'status err'; status.textContent = 'أوقف الاستعلام الجاري أولاً قبل رفع ملف جديد.'; return; }
    if (st.items.some((x) => x.save === 'unsaved' || x.save === 'saving') && !confirm('توجد نتائج لم تُحفظ في قاعدة البيانات بعد وستُمسح من الصفحة. متابعة؟')) return;
    status.className = 'status'; status.textContent = 'جاري قراءة الملف...';
    try {
      const tok = ++st.fileTok;
      const buf = await file.arrayBuffer();
      if (tok !== st.fileTok) return; // another file was chosen meanwhile
      const wb = XLSX.read(buf, { type: 'array', cellDates: true });
      const book = E.readWorkbook(XLSX, wb);
      const R = C.buildRoster(book, E);
      const noId = R.sheets.filter((s) => s.idCol < 0 && s.headers.length);
      st.fileName = file.name;
      st.items = [
        ...R.people.map((p) => ({ id: p.id, name: p.names[0] || '', rows: p.sources.length, src: p.sources, status: 'pending', result: '', error: '', at: '' })),
        // any other number made only of digits (border number, other prefix, failed check digit) is queried too:
        // the CHI site answers for it; only an empty cell or one with letters (passport) is left out
        ...R.others.map((p) => {
          const n = C.normalizeId(C.displayId(p));
          return /^\d{6,15}$/.test(n)
            ? { id: n, name: p.names[0] || '', rows: p.sources.length, src: p.sources, status: 'pending', result: '', error: '', at: '', odd: true }
            : { id: C.displayId(p), name: p.names[0] || '', rows: p.sources.length, src: p.sources, status: 'invalid', result: '', error: 'لا يوجد رقم (خانة فارغة) أو فيه حروف مثل رقم الجواز', at: '' };
        }),
      ];
      FO.inFileOrder(st.items, R); // as in the Excel file, each with its real row number
      st.idx = -1; st.session = null; st.exported = true; st.netErrors = 0; st.last = null;
      st.sort = { key: 'row', dir: 1 }; st.psel = new Set();
      $('#cqLast').hidden = true;
      status.textContent = '';
      if (!R.people.length) {
        status.className = 'status err';
        status.textContent = noId.length ? 'لم يُعثر على عمود «رقم الهوية» في الملف.' : 'لا توجد أرقام هوية أو إقامة صالحة في الملف.';
      }
      st.R = R; st.prevChecked = false; st.prevChecking = false; st.next = null; st.fileBuf = buf; st.prevQ = '';
      if (restored) { status.className = 'status'; status.textContent = `استُرجع آخر ملف رفعته على هذا الجهاز: ${file.name} — «إلغاء الملف» يحذفه من الجهاز.`; }
      else if (R.people.length || R.others.length) keepFile(file.name, buf);
      renderPreview(R);
      $('#cqRun').hidden = true;
      renderResults();
      markPrevious();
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
    box.hidden = false;
    box.replaceChildren(
      el('div', { class: 'chi-roster-h' },
        el('div', {},
          el('h3', {}, 'معاينة قبل البدء'),
          el('p', { class: 'muted' }, data(st.fileName), ` — ${fmtN(R.counts.rows)} صفاً، ${fmtN(valid.length)} رقماً فريداً سيُستعلم عنه`,
            valid.some((x) => x.odd) ? ` (منها ${fmtN(valid.filter((x) => x.odd).length)} بصيغة غير معتادة، مثل رقم الحدود)` : '',
            invalid ? ` · ${fmtN(invalid)} لا يُستعلم عنه (خانة فارغة أو فيها حروف)` : '',
            R.counts.duplicateRows ? ` · ${fmtN(R.counts.duplicateRows)} صفاً مكرراً دُمج` : ''),
          el('p', { class: 'muted cq-prevline', id: 'cqPrevLine' }),
          cols.length ? el('p', { class: 'chi-natline' }, 'أعمدة الرقم المقروءة: ', cols.map((c, i) => [i ? '، ' : '', keep(el('b', {}, el('bdi', {}, c)))])) : ''),
        el('div', { class: 'chi-roster-act' },
          el('button', { class: 'btn', type: 'button', id: 'cqCancel', onclick: cancelFile }, el('span', {}, 'إلغاء الملف')),
          el('button', { class: 'btn primary', type: 'button', id: 'cqStart', onclick: start }, el('span', {}, 'بدء')))),
      el('div', { class: 'warn cq-hint', id: 'cqStartHint', role: 'status', hidden: true }),
      el('p', { class: 'chi-status', id: 'cqPrevNote', role: 'status', 'aria-live': 'polite' }),
      el('div', { class: 'cq-prevsearch' },
        el('span', { class: 'cq-histbulk', id: 'cqPrevBulk' }),
        el('input', { type: 'search', id: 'cqPrevQ', placeholder: 'ابحث بالاسم أو رقم الهوية', 'aria-label': 'ابحث في الملف بالاسم أو رقم الهوية', value: st.prevQ || '',
          oninput: (e) => { st.prevQ = e.target.value; syncPreview(); } }),
        el('span', { class: 'muted', id: 'cqPrevCount' })),
      el('div', { class: 'tscroll cq-prevscroll' }, el('table', { class: 'dt' },
        el('thead', { id: 'cqPrevHead' }),
        el('tbody', { id: 'cqPrevBody' }))));
    syncPreview();
    syncStart();
  }
  /** Preview rows follow the run: state of each number and a «استعلم الآن» button to take anyone out of order. */
  function syncPreview() {
    const body = $('#cqPrevBody'); if (!body) return;
    const ps = $('#cqPrevLine');
    const prevN = st.items.filter((x) => x.prev).length;
    if (ps) ps.textContent = !st.user ? '' : !st.prevChecked ? 'جاري التحقق من الأرقام المستعلم عنها سابقاً...'
      : prevN ? `${fmtN(prevN)} رقماً استُعلم عنه سابقاً (آخر ${fmtN(st.settings.prev_days)} يوماً) — لن يُعاد، ونتيجته في جدول النتائج.` : '';
    const state = (x) => x.status === 'invalid' ? el('span', { class: 'pill cq-s-invalid' }, STATUS.invalid)
      : x.prev ? el('span', { class: 'pill cq-sv-prev' }, SAVE.prev, x.at ? [' ', data(fmtShort(x.at))] : '')
      : x.status === 'pending' ? (x.odd ? 'سيُستعلم عنه (رقم بصيغة غير معتادة)' : 'سيُستعلم عنه')
      : el('span', { class: 'pill cq-s-' + x.status }, STATUS[x.status]);
    // search by name or number (digits typed in Arabic or with spaces are matched too)
    const q = String(st.prevQ || '').trim().toLowerCase(), qd = C.normalizeId(q) || q.replace(/\s/g, '');
    const hit = (x) => !q || String(x.name || '').toLowerCase().includes(q) || (qd && String(x.id || '').includes(qd));
    const list = st.items.map((x, i) => [x, i]).filter(([x]) => hit(x));
    const pc = $('#cqPrevCount'); if (pc) pc.textContent = q ? `${fmtN(list.length)} من ${fmtN(st.items.length)}` : '';
    // header: sortable columns + «select all shown»
    const multi = FO.multiSheet(st.items), sel = st.psel || (st.psel = new Set());
    for (const x of [...sel]) if (!st.items.includes(x)) sel.delete(x);
    const pickable = (x) => x.status !== 'invalid' && x.status !== 'running';
    const shownPick = list.map(([x]) => x).filter(pickable);
    const sortTh = (key, label) => {
      const on = st.sort && st.sort.key === key;
      return el('th', { 'aria-sort': on ? (st.sort.dir === 1 ? 'ascending' : 'descending') : 'none' },
        el('button', { type: 'button', class: 'cq-sortbtn' + (on ? ' on' : ''), 'data-sort': key, disabled: st.running || undefined, title: 'ترتيب حسب ' + label,
          onclick: () => sortBy(key) }, label, on ? (st.sort.dir === 1 ? ' ▲' : ' ▼') : ''));
    };
    $('#cqPrevHead').replaceChildren(el('tr', {},
      el('th', { class: 'cq-selcol' }, el('input', { type: 'checkbox', id: 'cqPrevAll', 'aria-label': 'تحديد كل الظاهرين', title: 'تحديد كل الظاهرين',
        checked: shownPick.length && shownPick.every((x) => sel.has(x)) || undefined,
        onchange: (e) => { shownPick.forEach((x) => (e.target.checked ? sel.add(x) : sel.delete(x))); syncPreview(); } })),
      sortTh('row', 'صف Excel'), sortTh('name', 'الاسم'), sortTh('id', 'رقم الهوية / الإقامة'),
      el('th', {}, 'الصفوف'), el('th', {}, 'الحالة'), el('th', {})));
    // bulk actions for the ticked numbers
    const n = sel.size, picked = [...sel];
    const canEx = picked.filter((x) => x.status === 'pending').length, canBack = picked.filter((x) => x.status === 'excluded').length;
    $('#cqPrevBulk').replaceChildren(...(!n ? [] : [
      el('span', { class: 'muted' }, `المحدد: ${fmtN(n)}`),
      canEx ? el('button', { class: 'btn small cq-delbtn', type: 'button', id: 'cqPrevExclude', title: 'لن يُستعلم عنها (مثلاً استُعلم عنها خارج المنصة)', onclick: () => setExcluded(picked, true) }, `استبعاد (${fmtN(canEx)})`) : '',
      canBack ? el('button', { class: 'btn small', type: 'button', id: 'cqPrevInclude', onclick: () => setExcluded(picked, false) }, `إرجاع (${fmtN(canBack)})`) : '',
      el('button', { class: 'btn small', type: 'button', id: 'cqPrevOnly', title: 'يُستبعد كل من لم يُحدد ممن ينتظر', onclick: () => onlySelected(picked) }, 'الاستعلام عن المحدد فقط'),
      el('button', { class: 'btn small', type: 'button', onclick: () => { sel.clear(); syncPreview(); } }, 'إلغاء التحديد')]));
    if (q && !list.length) { body.replaceChildren(el('tr', {}, el('td', { colspan: 7, class: 'muted' }, 'لا يوجد في الملف اسم أو رقم بهذا البحث.'))); return; }
    body.replaceChildren(...list.map(([x, i]) => el('tr', { class: [i === st.idx && st.running ? 'cq-now' : '', x.status === 'excluded' ? 'cq-excl' : ''].join(' ').trim() || undefined },
      el('td', { class: 'cq-selcol' }, pickable(x) ? el('input', { type: 'checkbox', class: 'cq-psel', 'aria-label': 'تحديد ' + (x.name || x.id), checked: sel.has(x) || undefined,
        onchange: (e) => { if (e.target.checked) sel.add(x); else sel.delete(x); syncPreview(); } }) : ''),
      el('td', { class: 'num cq-rowno' }, data(FO.rowLabel(x, multi))), el('td', {}, data(x.name || '—')), el('td', { class: 'num' }, data(x.id || '—')),
      el('td', { class: 'num' }, fmtN(x.rows)), el('td', {}, state(x)), el('td', { class: 'cq-acts' }, nowBtn(x), fromBtn(x, i)))));
  }
  /** Sort the list (and so the order of the run) by Excel row, name or number; a second click reverses it. */
  function sortBy(key) {
    if (st.running) return;
    const dir = st.sort && st.sort.key === key ? -st.sort.dir : 1;
    st.sort = { key, dir };
    FO.sortItems(st.items, key, dir);
    st.idx = -1;
    renderResults();
  }
  /** «استبعاد»: not queried (e.g. already looked up outside the platform); «إرجاع» puts it back in the queue. */
  function setExcluded(list, on) {
    let n = 0;
    for (const x of list) {
      if (on && x.status === 'pending') { x.status = 'excluded'; n++; if (st.next === x) st.next = null; }
      else if (!on && x.status === 'excluded') { x.status = 'pending'; n++; }
    }
    st.psel.clear();
    setPrevNote(n ? (on ? `استُبعد ${fmtN(n)} — لن يُستعلم عنه.` : `أُرجع ${fmtN(n)} إلى قائمة الانتظار.`) : '');
    renderProgress(); renderResults(); syncStart();
  }
  function onlySelected(list) {
    const keep = new Set(list);
    const out = st.items.filter((x) => x.status === 'pending' && !keep.has(x));
    for (const x of list) if (x.status === 'excluded') x.status = 'pending';
    for (const x of out) { x.status = 'excluded'; if (st.next === x) st.next = null; }
    st.psel.clear();
    setPrevNote(`سيُستعلم عن المحدد فقط — استُبعد ${fmtN(out.length)} غيره (يمكن إرجاعهم).`);
    renderProgress(); renderResults(); syncStart();
  }
  /** «ابدأ من هنا»: everyone still waiting above this row (in the order shown) is set aside. */
  function fromBtn(x, i) {
    if (x.status !== 'pending' || st.running || !st.items.slice(0, i).some((y) => y.status === 'pending')) return '';
    return el('button', { class: 'btn small cq-from', type: 'button', title: 'استبعاد كل من قبله ممن ينتظر، فيبدأ الاستعلام من هذا الصف',
      onclick: () => { const before = st.items.slice(0, i).filter((y) => y.status === 'pending'); setExcluded(before, true); setPrevNote(`يبدأ الاستعلام من الصف ${FO.rowLabel(x, FO.multiSheet(st.items))} — استُبعد ${fmtN(before.length)} قبله (يمكن إرجاعهم).`); } }, 'ابدأ من هنا');
  }
  const setPrevNote = (t) => { const m = $('#cqPrevNote'); if (m) m.textContent = t; };
  /** The per-row button: «استعلم الآن» (idle) / «التالي» (during a run) for a waiting number; «استعلام من جديد» for an earlier result. */
  function nowBtn(x) {
    if (x.status === 'pending') {
      if (st.next === x) return el('span', { class: 'pill cq-s-running' }, 'التالي');
      return el('button', { class: 'btn small cq-pick', type: 'button', title: 'الاستعلام عن هذا الشخص قبل غيره', onclick: () => queryNow(x) }, st.running ? 'اجعله التالي' : 'استعلم الآن');
    }
    if (x.prev) return el('button', { class: 'btn small cq-again', type: 'button', onclick: () => queryNow(x) }, 'استعلام من جديد');
    if (x.status === 'excluded') return el('button', { class: 'btn small cq-back', type: 'button', onclick: () => setExcluded([x], false) }, 'إرجاع');
    return '';
  }
  /** Take one number out of order: now if nothing is running, otherwise right after the current one. */
  function queryNow(x) {
    if (!x || x.status === 'invalid' || x.status === 'running') return;
    if (x.prev) {
      if (!confirm(`الرقم ${x.id} استُعلم عنه سابقاً${x.at ? ' (' + fmtDT(x.at) + ')' : ''}. الاستعلام عنه من جديد؟`)) return;
      Object.assign(x, { status: 'pending', prev: false, result: '', error: '', save: undefined, saveErr: '', tries: 0, at: '' });
      st.exported = false;
    }
    if (x.status !== 'pending') return;
    st.next = x;
    if (st.running) { setMsg(`${x.id} هو التالي بعد الرقم الحالي.`); renderResults(); return; }
    $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    $('#cqPause').textContent = 'إيقاف مؤقت';
    start();
    if (!st.running) { st.next = null; renderResults(); if ($('#cqStartHint')) $('#cqStartHint').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }
  /** Numbers of this file that already have a saved successful result (any employee, last app_settings.prev_days days)
   *  are marked «استُعلم سابقاً» with that result, so a run that was stopped (or a page that was closed)
   *  carries on with the rest when the file is uploaded again. */
  async function markPrevious() {
    if (!sb || !st.user || st.staff === false || st.running || st.prevChecked || !st.items.length) { syncPreview(); return; }
    if (!(Number(st.settings.prev_days) > 0)) { st.prevChecked = true; syncPreview(); return; } // the admin set 0: always query again
    const items = st.items, want = [...new Set(items.filter((x) => x.status === 'pending').map((x) => x.id))];
    st.prevChecking = true; syncStart(); syncPreview();
    const since = new Date(Date.now() - Number(st.settings.prev_days) * 864e5).toISOString(), found = new Map();
    try {
      for (let i = 0; i < want.length; i += 100) {
        const { data: rows, error } = await sb.from(TABLE).select('id_number,result,created_at').in('id_number', want.slice(i, i + 100))
          .eq('status', 'success').gte('created_at', since).order('created_at', { ascending: false });
        if (error) throw error;
        for (const r of rows || []) if (!found.has(r.id_number)) found.set(r.id_number, r);
      }
      if (st.items !== items) return; // another file was uploaded meanwhile
      for (const x of items) {
        const r = found.get(x.id);
        if (r && x.status === 'pending') Object.assign(x, { status: 'success', prev: true, result: r.result || '', error: '', at: r.created_at, save: 'prev' });
      }
      st.prevChecked = true;
    } catch (e) {
      if (st.items !== items) return;
      st.prevChecked = true;
      $('#cqStatus').className = 'status err';
      $('#cqStatus').textContent = 'تعذّر التحقق من الأرقام المستعلم عنها سابقاً (' + dbErr(e) + ') — سيُستعلم عن الكل.';
    } finally {
      if (st.items === items) { st.prevChecking = false; syncPreview(); renderResults(); syncStart(); }
    }
  }

  /** Drop the uploaded file and everything read from it (results already saved stay in the database). */
  function cancelFile() {
    if (st.running && !confirm('الاستعلام جارٍ الآن. إيقافه وإلغاء الملف؟')) return;
    if (st.items.some((x) => x.save === 'unsaved' || x.save === 'saving') && !confirm('توجد نتائج لم تُحفظ في قاعدة البيانات بعد وستُمسح من الصفحة. متابعة؟')) return;
    clearWait();
    Object.assign(st, { running: false, busy: false, session: null, items: [], idx: -1, fileName: '', last: null, netErrors: 0, exported: true, filter: 'all', next: null, R: null, prevChecking: false, prevChecked: false, fileBuf: null, prevQ: '' });
    dropFile();
    st.seq++;
    ['#cqPreview', '#cqRun', '#cqResults', '#cqLast'].forEach((s) => { $(s).hidden = true; });
    $('#cqPreview').replaceChildren();
    $('#cqTable').replaceChildren();
    const status = $('#cqStatus'); status.className = 'status'; status.textContent = 'أُلغي الملف — يمكنك رفع ملف آخر.';
    setMsg('');
  }

  /** Why a run cannot start now ('' when it can). */
  function startBlocker() {
    const pending = st.items.some((x) => x.status === 'pending');
    return st.prevChecking ? 'جاري التحقق من الأرقام المستعلم عنها سابقاً...'
      : !pending ? (st.items.some((x) => x.prev) ? 'كل أرقام الملف استُعلم عنها سابقاً — نتائجها في جدول النتائج.' : 'لا توجد أرقام بانتظار الاستعلام.') : !sb ? 'تعذّر تحميل مكتبة قاعدة البيانات — أعد تحميل الصفحة.' : !st.user ? 'سجّل الدخول أولاً — النتائج تُحفظ في قاعدة البيانات باسم حسابك.' : st.staff === false ? 'حسابك غير مفعّل لهذه الصفحة — اطلب من المسؤول إضافته لقائمة الموظفين.' : '';
  }
  function syncStart() {
    const b = $('#cqStart'); if (!b) return;
    const why = startBlocker();
    b.disabled = !!why || st.running;
    const cb = $('#cqCancel'); if (cb) cb.hidden = st.running;
    const h = $('#cqStartHint');
    h.hidden = st.running || !why;
    // say plainly why «بدء» is not available, with a shortcut to the box that fixes it
    const goto = !st.user || st.staff === false ? ['#cqAuth', '#cqEmail', 'الذهاب لتسجيل الدخول'] : null;
    h.replaceChildren(el('strong', {}, 'زر «بدء» غير متاح بعد'), el('span', {}, why),
      goto ? el('button', { class: 'btn small', type: 'button', onclick: () => { $(goto[0]).scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => $(goto[1]).focus(), 300); } }, goto[2]) : '');
  }

  /* ---------------- run ---------------- */
  const pendingLeft = () => st.items.filter((x) => x.status === 'pending' || x.status === 'running').length;

  function start() {
    syncStart();
    const why = st.running ? 'running' : startBlocker();
    if (why) { if (why !== 'running' && !$('#cqStart')) setMsg(why, true); return; }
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
    // a number chosen with «استعلم الآن» / «اجعله التالي» goes first, then the file order
    let i = st.next && st.next.status === 'pending' ? st.items.indexOf(st.next) : -1;
    st.next = null;
    if (i < 0) i = st.items.findIndex((x) => x.status === 'pending');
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
    const ok = st.items.filter((x) => x.status === 'success' && !errOk(x)).length, bad = st.items.filter(isBad).length;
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
    showCaptcha(null, LOADING);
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

  /** Next to the input: the number being asked and how many are left after it. */
  function renderFormNow() {
    const item = st.items[st.idx]; if (!item) return;
    const left = st.items.filter((x) => x.status === 'pending').length;
    $('#cqFormNow').replaceChildren(el('span', {}, 'رقم الهوية: ', el('b', {}, data(item.id))), el('span', {}, 'المتبقي بعده: ', el('b', {}, fmtN(left))));
  }
  function showCaptcha(src, waitText) {
    const img = $('#cqImg'), wrap = $('#cqImgWrap');
    $('#cqAnswer').value = '';
    $('#cqCaptchaBox').hidden = !st.running;
    $('#cqSend').disabled = false; $('#cqAnswer').disabled = false;
    if (src) {
      img.src = src; img.hidden = false; wrap.dataset.wait = ''; wrap.classList.remove('cq-loading');
      $('#cqForm').hidden = false;
      renderFormNow();
      setTimeout(() => $('#cqAnswer').focus(), 0);
    } else {
      img.removeAttribute('src'); img.hidden = true; wrap.dataset.wait = waitText || ''; wrap.dataset.base = waitText || '';
      wrap.classList.toggle('cq-loading', !!waitText);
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
    const m = rowModel(item.status, item.result, item.error), body = $('#cqLastBody');
    body.className = 'cq-last-body' + (m.kind === 'insured' ? ' cq-fields' : '');
    if (m.kind === 'insured') body.replaceChildren(...m.fields.map(([k, v]) => el('div', {}, el('span', { class: 'muted' }, data(k)), el('b', {}, data(v || '—')))));
    else body.replaceChildren(el('div', { class: 'cq-last-note' }, insPill(m.kind), ' ', data(m.note || '—')));
    renderLastSave();
  }
  function renderLastSave() {
    const x = st.last; if (!x || $('#cqLast').hidden) return;
    $('#cqLastSave').replaceChildren(x.save ? el('span', { class: 'pill cq-sv-' + x.save, title: x.saveErr || undefined }, SAVE[x.save]) : '');
  }
  function setMsg(text, err) { const m = $('#cqRunMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = text; }

  /* ---------------- progress & results ---------------- */
  function renderProgress() {
    const q = st.items.filter((x) => x.status !== 'invalid' && x.status !== 'excluded');
    const done = q.filter((x) => x.status === 'success' || x.status === 'failed' || x.status === 'skipped').length;
    const pct = q.length ? Math.round((done / q.length) * 100) : 0;
    $('#cqBar').style.width = pct + '%';
    $('#cqBar').parentElement.setAttribute('aria-valuenow', pct);
    const ok = q.filter((x) => x.status === 'success' && !errOk(x)).length, bad = q.filter(isBad).length;
    $('#cqProgTxt').textContent = `${fmtN(done)} / ${fmtN(q.length)} (${pct}%) — متبقٍ ${fmtN(pendingLeft())} · نتائج ${fmtN(ok)} · أخطاء ${fmtN(bad)}`;
  }

  function renderResults() {
    const box = $('#cqResults');
    const touched = st.items.some((x) => x.status !== 'pending' && x.status !== 'invalid' && x.status !== 'excluded');
    box.hidden = !st.items.length || (!touched && !st.running);
    if (box.hidden) { syncPreview(); $('#cqExportOrig').hidden = true; return; }
    const failed = st.items.filter((x) => x.status === 'failed' || x.status === 'skipped' || errOk(x)).length;
    $('#cqRetry').hidden = !failed || st.running;
    $('#cqInfo').textContent = `${fmtN(st.items.length)} رقم`;
    const rows = st.items.map((x, i) => ({ x, i, id: x.id, m: rowModel(x.status, x.result, x.error) }));
    $('#cqFilter').replaceChildren(filterBar(st.filter, rows, (f) => { st.filter = f; renderResults(); }));
    const shown = rows.filter((r) => passes(st.filter, r.m));
    const lay = layoutCols(fieldCols(rows)), multiR = FO.multiSheet(st.items);
    $('#cqTable').replaceChildren(!shown.length ? el('p', { class: 'muted' }, 'لا توجد أرقام بهذا التصنيف.') : el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {}, ['صف', 'المراجع', 'التأمين', ...groupHeads(lay), 'ملاحظة', 'الوقت'].map((h) => el('th', {}, data(h))))),
      el('tbody', {}, shown.map(({ x, i, m }) => el('tr', { class: i === st.idx && st.running ? 'cq-now' : undefined },
        el('td', { class: 'num cq-rowno', title: 'صف Excel' }, data(FO.rowLabel(x, multiR))),
        whoCell(x.id, x.name, m, lay),
        // insurance once there is a result; before that the run state (waiting / running / skipped / invalid)
        el('td', {}, m.kind === 'pending' || x.status === 'skipped' || x.status === 'invalid' ? el('span', { class: 'pill cq-s-' + x.status }, STATUS[x.status]) : [insPill(m.kind), expPill(m)]),
        groupCells(m, lay),
        el('td', { class: 'cq-res' }, m.note ? el('span', { class: m.kind === 'error' ? 'cq-err' : undefined }, data(m.note)) : '',
          (x.status === 'failed' || x.status === 'skipped' || errOk(x)) ? el('button', { class: 'btn small cq-again', type: 'button', onclick: () => requery(x) }, 'إعادة استعلام') : nowBtn(x)),
        el('td', { class: 'cq-when' }, x.at ? whenEl(x.at) : '',
          x.save ? el('span', { class: 'pill cq-sv-' + x.save, title: x.saveErr || undefined }, SAVE[x.save]) : '')))))));
    $('#cqResave').hidden = !st.items.some((x) => x.save === 'unsaved');
    $('#cqExportOrig').hidden = !st.fileBuf || !st.R;
    renderLastSave();
    syncPreview();
  }

  /* ---------------- database ---------------- */
  const dbErr = (e) => {
    const m = String((e && (e.message || e.error_description || e.msg)) || e || '');
    if (/[\u0600-\u06FF]/.test(m)) return m; // our own database messages are already in Arabic
    if (/row-level security|permission denied|JWT|not authorized|not allowed/i.test(m)) return 'لا توجد صلاحية — تأكد أن حسابك مفعّل وسجّل الدخول من جديد';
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
      const { data: ins, error } = await sb.from(TABLE).insert(row).select(HIST_COLS).single();
      if (error) throw error;
      item.save = 'saved'; item.dbId = ins && ins.id;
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
  // the chosen days are local calendar days (yyyy-mm-dd); the query uses [start of «من», start of the day after «إلى»)
  const dayStart = (ymd, plus) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d + (plus || 0)); };
  const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dmyOf = (ymd) => ymd.split('-').reverse().join('/');
  function histRange() {
    const h = st.hist;
    return { gte: h.from ? dayStart(h.from).toISOString() : '', lt: h.to ? dayStart(h.to, 1).toISOString() : '' };
  }
  function histMatches(r) {
    const { gte, lt } = histRange(), t = new Date(r.created_at).toISOString();
    return (!st.hist.q || String(r.id_number || '').includes(st.hist.q)) && (!gte || t >= gte) && (!lt || t < lt);
  }
  function histPrepend(r) { if (!st.user || !histMatches(r)) return; if (st.hist.asc) { if (!st.hist.more) st.hist.rows.push(r); } else st.hist.rows.unshift(r); renderHist(); }
  /** «اليوم» / «أمس» / «كل الأيام» or the «من» / «إلى» boxes. */
  function setHistDays(from, to) {
    if (from && to && from > to) [from, to] = [to, from];
    st.hist.from = from || ''; st.hist.to = to || '';
    st.hist.sel.clear();
    loadHist();
  }
  function syncHistDates() {
    const h = st.hist, today = ymdOf(new Date()), yest = ymdOf(dayStart(today, -1));
    const on = !h.from && !h.to ? 'all' : h.from === today && h.to === today ? 'today' : h.from === yest && h.to === yest ? 'yesterday' : '';
    document.querySelectorAll('#cqHistDates [data-day]').forEach((b) => { b.classList.toggle('primary', b.dataset.day === on); b.setAttribute('aria-pressed', b.dataset.day === on ? 'true' : 'false'); b.disabled = !st.user; });
    $('#cqHistFrom').value = h.from; $('#cqHistTo').value = h.to;
    $('#cqHistFrom').disabled = $('#cqHistTo').disabled = $('#cqHistOrder').disabled = !st.user;
    $('#cqHistOrder').textContent = h.asc ? 'الأقدم أولاً' : 'الأحدث أولاً';
    $('#cqHistExport').disabled = !st.user || !h.shown.length;
  }
  const histDaysText = () => { const h = st.hist; return !h.from && !h.to ? '' : h.from === h.to ? `يوم ${dmyOf(h.from)}` : `${h.from ? 'من ' + dmyOf(h.from) : ''}${h.from && h.to ? ' ' : ''}${h.to ? 'إلى ' + dmyOf(h.to) : ''}`; };
  async function loadHist(append) {
    if (!sb || !st.user || st.staff === false) { st.hist.rows = []; renderHist(); return; }
    if (st.hist.loading) return;
    st.hist.loading = true;
    $('#cqHistMsg').textContent = 'جاري التحميل...';
    const from = append ? st.hist.rows.length : 0;
    try {
      let q = sb.from(TABLE).select(HIST_COLS).order('created_at', { ascending: st.hist.asc }).range(from, from + HIST_PAGE - 1);
      if (st.hist.q) q = q.ilike('id_number', `%${st.hist.q}%`);
      const { gte, lt } = histRange();
      if (gte) q = q.gte('created_at', gte);
      if (lt) q = q.lt('created_at', lt);
      const { data: rows, error } = await q;
      if (error) throw error;
      st.hist.rows = append ? st.hist.rows.concat(rows) : rows;
      loadNames();
      st.hist.more = rows.length === HIST_PAGE;
      $('#cqHistMsg').textContent = '';
    } catch (e) {
      $('#cqHistMsg').textContent = 'تعذّر تحميل السجل: ' + dbErr(e);
    } finally { st.hist.loading = false; }
    renderHist();
  }
  // «حذف» hides a record (any employee, any record): it stays in the database and only the admin still sees it.
  // The admin can restore a hidden record or delete it for good.
  function renderHist() {
    const box = $('#cqHistTable');
    $('#cqHistMore').hidden = !st.user || !st.hist.more;
    $('#cqHistRefresh').disabled = !st.user;
    $('#cqHistQ').disabled = !st.user;
    const bar = $('#cqHistBulk');
    st.hist.shown = [];
    try { renderHistBody(box, bar); } finally { syncHistDates(); }
  }
  function renderHistBody(box, bar) {
    if (!st.user || st.staff === false) { $('#cqHistFilter').replaceChildren(); bar.replaceChildren(); }
    if (!st.user) { $('#cqHistInfo').textContent = ''; $('#cqHistMsg').textContent = 'سجّل الدخول لعرض الاستعلامات السابقة.'; box.replaceChildren(); return; }
    if (st.staff === false) { $('#cqHistInfo').textContent = ''; $('#cqHistMsg').textContent = 'حسابك غير مفعّل لعرض السجل.'; box.replaceChildren(); return; }
    const visible = st.hist.rows.filter((r) => !r.hidden_at), hiddenRows = st.hist.rows.filter((r) => r.hidden_at);
    const days = histDaysText();
    $('#cqHistInfo').textContent = `${fmtN(visible.length)} سجل` + (st.hist.more ? '+' : '') + (days ? ` · ${days}` : '') + (st.admin && hiddenRows.length ? ` · ${fmtN(hiddenRows.length)} محذوف` : '');
    if (st.hist.filter === 'hidden' && (!st.admin || !hiddenRows.length)) st.hist.filter = 'all';
    if (!st.hist.rows.length) { $('#cqHistFilter').replaceChildren(); bar.replaceChildren(); box.replaceChildren(el('p', { class: 'muted' }, st.hist.q ? 'لا توجد نتائج لهذا الرقم' + (histDaysText() ? ' في التاريخ المختار.' : '.') : histDaysText() ? 'لا توجد استعلامات في التاريخ المختار.' : 'لا توجد استعلامات محفوظة بعد.')); return; }
    const model = (r) => ({ r, id: r.id_number, m: rowModel(r.status === 'success' ? 'success' : 'failed', r.result, r.error) });
    const rows = visible.map(model);
    const fb = filterBar(st.hist.filter, rows, (f) => { st.hist.filter = f; st.hist.sel.clear(); renderHist(); });
    if (st.admin && hiddenRows.length) fb.append(el('button', { type: 'button', class: 'btn small cq-hidbtn' + (st.hist.filter === 'hidden' ? ' primary' : ''), 'aria-pressed': st.hist.filter === 'hidden' ? 'true' : 'false', 'data-f': 'hidden',
      onclick: () => { st.hist.filter = 'hidden'; st.hist.sel.clear(); renderHist(); } }, 'المحذوفة ', el('span', { class: 'cq-fn' }, `(${fmtN(hiddenRows.length)})`)));
    $('#cqHistFilter').replaceChildren(fb);
    const inHidden = st.hist.filter === 'hidden';
    const shown = inHidden ? hiddenRows.map(model) : rows.filter((x) => passes(st.hist.filter, x.m));
    const lay = layoutCols(fieldCols(inHidden ? hiddenRows.map(model) : rows));
    st.hist.shown = shown;
    for (const id of [...st.hist.sel]) if (!shown.some((x) => x.r.id === id)) st.hist.sel.delete(id);
    const n = st.hist.sel.size, ids = () => [...st.hist.sel];
    bar.replaceChildren(...(!n ? [] : inHidden
      ? [el('button', { class: 'btn small', type: 'button', id: 'cqHistRestoreSel', onclick: () => histAction('restore', ids()) }, `استعادة المحدد (${fmtN(n)})`),
         el('button', { class: 'btn small cq-delbtn', type: 'button', id: 'cqHistPurgeSel', onclick: () => histAction('purge', ids()) }, `حذف نهائي للمحدد (${fmtN(n)})`)]
      : [canHide() ? el('button', { class: 'btn small cq-delbtn', type: 'button', id: 'cqHistDel', onclick: () => histAction('hide', ids()) }, `حذف المحدد (${fmtN(n)})`) : '',
         st.admin ? el('button', { class: 'btn small cq-delbtn', type: 'button', id: 'cqHistPurgeSel', onclick: () => histAction('purge', ids()) }, `حذف نهائي للمحدد (${fmtN(n)})`) : '']));
    if (!shown.length) { box.replaceChildren(el('p', { class: 'muted' }, 'لا توجد سجلات بهذا التصنيف.')); return; }
    const ticks = canHide(); // nothing to do with a ticked row when deleting is switched off for staff
    if (!ticks) st.hist.sel.clear();
    const allTicked = shown.every((x) => st.hist.sel.has(x.r.id));
    const tick = (r) => el('input', { type: 'checkbox', class: 'cq-hsel', 'aria-label': 'تحديد السجل', checked: st.hist.sel.has(r.id) || undefined,
      onchange: (e) => { if (e.target.checked) st.hist.sel.add(r.id); else st.hist.sel.delete(r.id); renderHist(); } });
    const actions = (r) => r.hidden_at
      ? [el('button', { class: 'btn small cq-restore', type: 'button', onclick: () => histAction('restore', [r.id]) }, 'استعادة'),
         el('button', { class: 'btn small cq-purge', type: 'button', onclick: () => histAction('purge', [r.id]) }, 'حذف نهائي')]
      : [canHide() ? el('button', { class: 'btn small cq-del', type: 'button', title: 'يُخفى السجل من المنصة ويبقى محفوظاً', onclick: () => histAction('hide', [r.id]) }, 'حذف') : '',
         st.admin ? el('button', { class: 'btn small cq-purge', type: 'button', onclick: () => histAction('purge', [r.id]) }, 'حذف نهائي') : ''];
    box.replaceChildren(el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {},
        ticks ? el('th', { class: 'cq-selcol' }, el('input', { type: 'checkbox', id: 'cqHistAll', 'aria-label': 'تحديد كل السجلات الظاهرة', title: 'تحديد كل السجلات الظاهرة', checked: allTicked || undefined,
          onchange: (e) => { shown.forEach((x) => (e.target.checked ? st.hist.sel.add(x.r.id) : st.hist.sel.delete(x.r.id))); renderHist(); } })) : '',
        ['المراجع', 'التأمين', ...groupHeads(lay), 'ملاحظة', 'وقت الاستعلام', ''].map((h) => el('th', {}, data(h))))),
      el('tbody', {}, shown.map(({ r, m }) => el('tr', { class: r.hidden_at ? 'cq-hidden' : undefined },
        ticks ? el('td', { class: 'cq-selcol' }, r.id ? tick(r) : '') : '',
        whoCell(r.id_number, '', m, lay),
        el('td', {}, insPill(m.kind), expPill(m)),
        groupCells(m, lay),
        el('td', { class: 'cq-res' }, m.note ? el('span', { class: m.kind === 'error' ? 'cq-err' : undefined }, data(m.note)) : '',
          !r.hidden_at && r.status !== 'success' && C.normalizeId(r.id_number) ? el('button', { class: 'btn small cq-again', type: 'button', onclick: () => requeryId(C.normalizeId(r.id_number)) }, 'إعادة استعلام') : ''),
        el('td', { class: 'num cq-when' }, whenEl(r.created_at),
          r.hidden_at ? el('span', { class: 'pill cq-sv-deleted cq-hidinfo' }, 'حُذف ', data(fmtShort(r.hidden_at)), st.names[r.hidden_by] ? [' — ', data(st.names[r.hidden_by])] : '') : ''),
        el('td', { class: 'cq-acts cq-acts-v' }, r.id ? actions(r) : '')))))));
  }
  /** hide (any employee) · restore / purge (admin). Asks first; the page follows what the database confirms. */
  async function histAction(kind, ids) {
    ids = ids.filter((id) => st.hist.rows.some((r) => r.id === id));
    if (!ids.length || !sb) return;
    const many = ids.length > 1 ? `${fmtN(ids.length)} سجلات` : 'هذا السجل';
    const ask = { hide: `حذف ${many}؟ سيختفي من المنصة لكل الموظفين ويبقى محفوظاً في قاعدة البيانات.`,
      restore: `استعادة ${many}؟ سيظهر من جديد لكل الموظفين.`,
      purge: `حذف ${many} نهائياً من قاعدة البيانات؟ لا يمكن التراجع.` }[kind];
    if (!confirm(ask)) return;
    $('#cqHistMsg').textContent = kind === 'restore' ? 'جاري الاستعادة...' : 'جاري الحذف...';
    try {
      let done = 0;
      if (kind === 'purge') {
        const { data: gone, error } = await sb.from(TABLE).delete().in('id', ids).select('id');
        if (error) throw error;
        const g = new Set((gone || []).map((x) => x.id)); done = g.size;
        st.hist.rows = st.hist.rows.filter((r) => !g.has(r.id));
        st.items.forEach((x) => { if (x.dbId && g.has(x.dbId)) x.save = 'deleted'; });
      } else {
        const { data: cnt, error } = await sb.rpc(kind === 'hide' ? 'hide_results' : 'restore_results', { p_ids: ids });
        if (error) throw error;
        done = Number(cnt) || 0;
        const set = new Set(ids), now = new Date().toISOString();
        if (kind === 'hide') {
          // staff no longer see hidden records; the admin keeps them, marked
          st.hist.rows = st.admin ? st.hist.rows.map((r) => (set.has(r.id) ? Object.assign({}, r, { hidden_at: now, hidden_by: st.user.id }) : r)) : st.hist.rows.filter((r) => !set.has(r.id));
          st.names[st.user.id] = shownName(st.user.email);
          st.items.forEach((x) => { if (x.dbId && set.has(x.dbId)) x.save = 'deleted'; });
        } else {
          st.hist.rows = st.hist.rows.map((r) => (set.has(r.id) ? Object.assign({}, r, { hidden_at: null, hidden_by: null }) : r));
          st.items.forEach((x) => { if (x.dbId && set.has(x.dbId)) x.save = 'saved'; });
        }
      }
      ids.forEach((id) => st.hist.sel.delete(id));
      const verb = { hide: 'حُذف', restore: 'استُعيد', purge: 'حُذف نهائياً' }[kind];
      $('#cqHistMsg').textContent = `${verb} ${fmtN(done)} سجل.` + (done < ids.length ? ` (${fmtN(ids.length - done)} لم يتغير)` : '');
      renderResults();
    } catch (e) {
      $('#cqHistMsg').textContent = 'تعذّر تنفيذ الطلب: ' + dbErr(e);
    }
    renderHist();
    if (st.admin) renderAdmin();
  }
  /** Admin: usernames of whoever hid records. */
  async function loadNames() {
    if (!st.admin) return;
    const want = [...new Set(st.hist.rows.map((r) => r.hidden_by).filter((u) => u && !st.names[u]))];
    if (!want.length) return;
    try { const { data: d } = await sb.rpc('admin_usernames', { p_ids: want }); (d || []).forEach((x) => { st.names[x.user_id] = x.username; }); renderHist(); } catch (e) { /* names are a nicety */ }
  }

  /* ---------------- staff accounts (admin only) ---------------- */
  const staffMsg = (t, err) => { const m = $('#cqStaffMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = t; };
  let staffRows = [];
  async function renderStaff(reload = true) {
    const box = $('#cqStaff'); if (!box) return;
    box.hidden = !st.admin;
    if (!st.admin) { staffRows = []; $('#cqStaffTable').replaceChildren(); return; }
    if (reload) {
      try { const { data: d, error } = await sb.rpc('admin_list_staff'); if (error) throw error; staffRows = d || []; }
      catch (e) { staffMsg('تعذّر تحميل قائمة الموظفين: ' + dbErr(e), true); }
    }
    const act = (label, cls, fn) => el('button', { class: 'btn small ' + cls, type: 'button', onclick: fn }, label);
    $('#cqStaffTable').replaceChildren(el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
      el('thead', {}, el('tr', {}, ['اسم المستخدم', 'ملاحظة', 'الصلاحية', 'آخر دخول', ''].map((h) => el('th', {}, h)))),
      el('tbody', {}, staffRows.map((u) => {
        const me = st.user && u.user_id === st.user.id;
        return el('tr', {},
          el('td', {}, data(u.username), me ? ' (أنت)' : ''),
          el('td', {}, data(u.note || '')),
          el('td', {}, el('span', { class: 'pill ' + (u.is_admin ? 'cq-sv-saved' : 'cq-s-pending') }, u.is_admin ? 'مسؤول' : 'موظف')),
          el('td', { class: 'num' }, data(u.last_sign_in_at ? fmtDT(u.last_sign_in_at) : '—')),
          el('td', { class: 'cq-acts' },
            act('تغيير كلمة المرور', '', () => staffCall('pw', u)),
            me ? '' : act(u.is_admin ? 'إلغاء المسؤول' : 'جعله مسؤولاً', '', () => staffCall('admin', u)),
            me ? '' : act('إزالة', 'cq-purge', () => staffCall('remove', u))));
      })))));
  }
  async function staffCall(kind, u) {
    try {
      if (kind === 'pw') {
        const pw = prompt(`كلمة المرور الجديدة لـ ${u.username} (8 أحرف على الأقل):`);
        if (pw === null) return;
        const { error } = await sb.rpc('admin_reset_staff_password', { p_user: u.user_id, p_password: pw });
        if (error) throw error;
        staffMsg(`تم تغيير كلمة مرور ${u.username}.`);
      } else if (kind === 'admin') {
        const { error } = await sb.rpc('admin_set_staff_admin', { p_user: u.user_id, p_admin: !u.is_admin });
        if (error) throw error;
        staffMsg(u.is_admin ? `${u.username} صار موظفاً عادياً.` : `${u.username} صار مسؤولاً.`);
      } else if (kind === 'remove') {
        if (!confirm(`إزالة ${u.username} من قائمة الموظفين؟ لن يستطيع الدخول للصفحة أو رؤية السجل. سجلاته تبقى.`)) return;
        const { error } = await sb.rpc('admin_remove_staff', { p_user: u.user_id });
        if (error) throw error;
        staffMsg(`أُزيل ${u.username} من قائمة الموظفين.`);
      }
    } catch (e) { staffMsg('تعذّر التنفيذ: ' + dbErr(e), true); }
    renderStaff(); renderAdmin();
  }
  async function addStaff(ev) {
    ev.preventDefault();
    const user = $('#cqNewUser').value.trim().toLowerCase(), pw = $('#cqNewPass').value;
    if (!/^[a-z0-9._-]{3,32}$/.test(user)) return staffMsg('اسم المستخدم: 3 إلى 32 حرفاً إنجليزياً أو رقماً أو . _ -', true);
    if (pw.length < 8) return staffMsg('كلمة المرور 8 أحرف على الأقل.', true);
    $('#cqNewBtn').disabled = true;
    try {
      const { error } = await sb.rpc('admin_create_staff', { p_username: user, p_password: pw, p_note: $('#cqNewNote').value, p_admin: $('#cqNewAdmin').checked });
      if (error) throw error;
      $('#cqStaffAdd').reset();
      staffMsg(`أُنشئ الحساب ${user} — يدخل باسم المستخدم وكلمة المرور.`);
    } catch (e) { staffMsg('تعذّر إنشاء الحساب: ' + dbErr(e), true); }
    finally { $('#cqNewBtn').disabled = false; }
    renderStaff(); renderAdmin();
  }

  /* ---------------- shared settings + «لوحة الإدارة» (admin only) ---------------- */
  const canHide = () => st.admin || st.settings.staff_can_hide !== false;
  function applySettings(s) {
    st.settings = Object.assign({ wait_seconds: 120, staff_can_hide: true, prev_days: 30, expiry_days: 30 }, s || {});
    if (!T_FIXED) T.captcha = T.result = Math.max(30, Number(st.settings.wait_seconds) || 120) * 1000;
  }
  async function loadSettings() {
    if (!sb || !st.user) return applySettings(null);
    try {
      const { data: d, error } = await sb.from('app_settings').select('*').eq('id', 1).maybeSingle();
      if (error) throw error;
      applySettings(d);
    } catch (e) { applySettings(null); } // an older database without the table: defaults
  }
  const admMsg = (t, err) => { const m = $('#admMsg'); m.className = 'chi-status' + (err ? ' err' : ''); m.textContent = t; };
  const STAT_CARDS = [['records', 'سجلات ظاهرة', 'i-report'], ['success', 'نتائج ناجحة', 'i-check'], ['failed', 'أخطاء / بدون نتيجة', 'i-alert'],
    ['today', 'استعلامات اليوم', 'i-cal'], ['hidden', 'سجلات محذوفة (مخفية)', 'i-eye'], ['staff', 'الموظفون', 'i-users']];
  async function renderAdmin() {
    const nav = $('#navAdmin');
    if (nav) nav.hidden = !st.admin;
    if ($('#navAdminGroup')) $('#navAdminGroup').hidden = !st.admin;
    if (!st.admin) {
      $('#admStats').replaceChildren();
      if (window.UIShell && $('#v-admin').classList.contains('on')) window.UIShell.go('cq');
      return;
    }
    $('#admWait').value = st.settings.wait_seconds;
    $('#admCanHide').checked = st.settings.staff_can_hide !== false;
    $('#admPrevDays').value = st.settings.prev_days;
    $('#admExpiryDays').value = st.settings.expiry_days;
    loadActivity(); loadCounts();
    try {
      const { data: s, error } = await sb.rpc('admin_stats');
      if (error) throw error;
      $('#admStats').replaceChildren(...STAT_CARDS.map(([k, label, ic]) => el('div', { class: 'kpi', 'data-k': k },
        el('div', { class: 'kpi-ic' + (k === 'failed' || k === 'hidden' ? ' alert' : '') }, svgIcon(ic)),
        el('div', { class: 'v' }, fmtN(s && s[k])), el('div', { class: 'l' }, label),
        k === 'staff' && s ? el('div', { class: 'd' }, `منهم ${fmtN(s.admins)} مسؤول`) : '')));
    } catch (e) { $('#admStats').replaceChildren(el('p', { class: 'chi-status err' }, 'تعذّر تحميل الأرقام: ' + dbErr(e))); }
  }
  function svgIcon(id) {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', 'i'); use.setAttribute('href', '#' + id); svg.append(use); return svg;
  }
  async function saveSettings(ev) {
    ev.preventDefault();
    const num = (sel) => ($(sel).value.trim() === '' ? NaN : Math.round(Number($(sel).value)));
    const wait = num('#admWait'), prevDays = num('#admPrevDays'), expDays = num('#admExpiryDays');
    if (!(wait >= 30 && wait <= 600)) return admMsg('مهلة الانتظار بين 30 و600 ثانية.', true);
    if (!(prevDays >= 0 && prevDays <= 365)) return admMsg('مدة «استُعلم سابقاً» بين 0 و365 يوماً.', true);
    if (!(expDays >= 1 && expDays <= 365)) return admMsg('مدة «قريب الانتهاء» بين 1 و365 يوماً.', true);
    $('#admSave').disabled = true;
    try {
      const v = { wait_seconds: wait, staff_can_hide: $('#admCanHide').checked, prev_days: prevDays, expiry_days: expDays };
      const { error } = await sb.rpc('admin_save_settings', { p_wait_seconds: wait, p_staff_can_hide: v.staff_can_hide, p_prev_days: prevDays, p_expiry_days: expDays });
      if (error) throw error;
      applySettings(v);
      renderResults();
      loadActivity();
      admMsg('حُفظت الإعدادات — تسري على كل الموظفين عند دخولهم أو تحديث الصفحة.');
    } catch (e) { admMsg('تعذّر الحفظ: ' + dbErr(e), true); }
    finally { $('#admSave').disabled = false; }
    renderHist();
  }
  /** «عرض المحذوفة»: open the history on the hidden records. */
  function showHidden() {
    st.hist.filter = 'hidden'; st.hist.sel.clear();
    if (window.UIShell) window.UIShell.go('cq');
    renderHist();
    $('#cqHist').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (st.hist.filter !== 'hidden') $('#cqHistMsg').textContent = 'لا توجد سجلات محذوفة في الصفحات المحمّلة.';
  }

  const ACT = { hide: 'حذف سجلاً (إخفاء)', restore: 'استعاد سجلاً', purge: 'حذف سجلاً نهائياً', staff_add: 'أضاف موظفاً', staff_remove: 'أزال موظفاً',
    staff_admin: 'غيّر صلاحية المسؤول', staff_password: 'غيّر كلمة مرور', settings: 'غيّر الإعدادات' };
  function actDetail(a) {
    const d = a.details || {};
    if (d.id_number) return d.id_number;
    if (a.action === 'staff_admin') return `${d.username || ''} ← ${d.is_admin ? 'مسؤول' : 'موظف'}`;
    if (a.action === 'staff_add') return `${d.username || ''}${d.is_admin ? ' (مسؤول)' : ''}`;
    if (d.username) return d.username;
    if (a.action === 'settings') return `المهلة ${fmtN(d.wait_seconds)} ث · حذف الموظفين ${d.staff_can_hide ? 'مسموح' : 'موقوف'} · «استُعلم سابقاً» ${fmtN(d.prev_days)} يوم · «قريب الانتهاء» ${fmtN(d.expiry_days)} يوم`;
    return '';
  }
  async function loadActivity() {
    if (!st.admin) return;
    const box = $('#admLog');
    try {
      const { data: rows, error } = await sb.rpc('admin_activity', { p_limit: 200 });
      if (error) throw error;
      const f = st.logFilter || 'all';
      const shown = (rows || []).filter((a) => f === 'all' || (f === 'records' ? ['hide', 'restore', 'purge'].includes(a.action) : f === 'staff' ? a.action.startsWith('staff') : a.action === f));
      box.replaceChildren(!shown.length ? el('p', { class: 'muted' }, 'لا يوجد نشاط مسجّل بعد.') : el('div', { class: 'tscroll cq-prevscroll' }, el('table', { class: 'dt cq-dt' },
        el('thead', {}, el('tr', {}, ['الوقت', 'المستخدم', 'العملية', 'التفاصيل'].map((h) => el('th', {}, h)))),
        el('tbody', {}, shown.map((a) => el('tr', { 'data-a': a.action },
          el('td', { class: 'num' }, data(fmtDT(a.at))), el('td', {}, data(a.username || '—')),
          el('td', {}, ACT[a.action] || data(a.action)), el('td', {}, data(actDetail(a)))))))));
    } catch (e) { box.replaceChildren(el('p', { class: 'chi-status err' }, 'تعذّر تحميل سجل النشاط: ' + dbErr(e))); }
  }
  async function loadCounts() {
    if (!st.admin) return;
    const box = $('#admCounts');
    try {
      const { data: rows, error } = await sb.rpc('admin_staff_counts');
      if (error) throw error;
      box.replaceChildren(el('div', { class: 'tscroll' }, el('table', { class: 'dt cq-dt' },
        el('thead', {}, el('tr', {}, ['الموظف', 'اليوم', 'آخر 7 أيام', 'الإجمالي', 'آخر استعلام'].map((h) => el('th', {}, h)))),
        el('tbody', {}, (rows || []).map((u) => el('tr', {},
          el('td', {}, data(u.username)), el('td', { class: 'num' }, fmtN(u.today)), el('td', { class: 'num' }, fmtN(u.week)),
          el('td', { class: 'num' }, fmtN(u.total)), el('td', { class: 'num' }, data(u.last_at ? fmtDT(u.last_at) : '—'))))))));
    } catch (e) { box.replaceChildren(el('p', { class: 'chi-status err' }, 'تعذّر تحميل عدد الاستعلامات: ' + dbErr(e))); }
  }

  /* ---------------- the last uploaded file, kept on this device (IndexedDB) ----------------
     Restored only after a staff sign-in; removed by «إلغاء الملف» and by «تسجيل الخروج». */
  const IDB = { db: 'nsp-cq', store: 'files', key: 'last' };
  function idb(mode, fn) {
    return new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(IDB.db, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = () => req.result.createObjectStore(IDB.store);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction(IDB.store, mode), r = fn(tx.objectStore(IDB.store));
          tx.oncomplete = () => { resolve(r && 'result' in r ? r.result : null); req.result.close(); };
          tx.onerror = () => { resolve(null); req.result.close(); };
        } catch (e) { resolve(null); }
      };
    });
  }
  const keepFile = (name, buf) => idb('readwrite', (s) => s.put({ name, buf, at: Date.now() }, IDB.key));
  const dropFile = () => idb('readwrite', (s) => s.delete(IDB.key));
  async function restoreFile() {
    if (st.items.length || st.running || !st.user || st.staff === false) return;
    const f = await idb('readonly', (s) => s.get(IDB.key));
    if (!f || !f.buf || st.items.length || !st.user || st.fileTok) return; // a file was chosen meanwhile
    await onFile(new File([f.buf], f.name || 'ملف.xlsx'), true);
  }

  /** «تصدير الملف الأصلي مع النتائج»: the uploaded workbook as it was, with the result columns added at the right of every sheet. */
  function exportOriginal() {
    if (!st.fileBuf || !st.R) return;
    const wb = XLSX.read(st.fileBuf, { type: 'array', cellDates: true, cellStyles: true });
    const all = st.items.map((x) => ({ x, id: x.id, m: rowModel(x.status, x.result, x.error) }));
    const cols = fieldCols(all);
    const byRow = new Map();
    all.forEach((r) => (r.x.src || []).forEach((s) => byRow.set(s.sheet + '\u0000' + s.row, r)));
    const heads = ['نتيجة التأمين', 'انتهاء التأمين', ...cols, 'ملاحظة', 'وقت الاستعلام'];
    for (const sh of st.R.sheets) {
      const ws = wb.Sheets[sh.name];
      if (!ws || !ws['!ref'] || sh.idCol < 0 || !sh.headerRow) continue;
      const range = XLSX.utils.decode_range(ws['!ref']), c0 = range.e.c + 1;
      XLSX.utils.sheet_add_aoa(ws, [heads], { origin: { r: sh.headerRow - 1, c: c0 } });
      for (let r = sh.headerRow; r <= range.e.r; r++) {
        const hit = byRow.get(sh.name + '\u0000' + (r + 1));
        if (!hit) continue;
        const { x, m } = hit;
        const ins = x.status === 'invalid' ? STATUS.invalid : m.kind === 'pending' ? STATUS[x.status] : INS[m.kind];
        XLSX.utils.sheet_add_aoa(ws, [[ins, m.exp ? expText(m.expDays) : '', ...cols.map((k) => fieldOf(m, k)), m.note || '', fmtDT(x.at)]], { origin: { r, c: c0 } });
      }
      ws['!cols'] = (ws['!cols'] || []).slice(0, c0).concat(heads.map((h, i) => ({ wch: i === heads.length - 2 ? 40 : 20 })));
    }
    const base = String(st.fileName || 'الملف').replace(/\.[^.]+$/, '');
    XLSX.writeFile(wb, `${base} - مع نتائج التأمين.xlsx`, { compression: true });
    st.exported = true;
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
    if (changed) { st.staff = null; st.admin = false; st.hist.rows = []; st.hist.sel.clear(); $('#cqAdminBadge').hidden = true; renderStaff(); renderAdmin(); checkStaff().then(() => { loadHist(); if (st.items.length) markPrevious(); else restoreFile(); }); } else renderHist();
  }
  /** Is this account on the staff list (public.is_staff)? Without it the database returns nothing and refuses saves. */
  async function checkStaff() {
    if (!sb || !st.user) return;
    try {
      const { data: ok, error } = await sb.rpc('is_staff');
      if (error) throw error;
      st.staff = ok === true;
    } catch (e) { st.staff = null; } // unknown (older database without the function): let RLS decide
    try { const { data: a } = await sb.rpc('is_admin'); st.admin = a === true; } catch (e) { st.admin = false; }
    $('#cqAdminBadge').hidden = !st.admin;
    await loadSettings();
    renderStaff();
    renderAdmin();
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
    await dropFile(); // the kept file is not left for the next person on this device
    setUser(null);
  }

  /** «إعادة استعلام» on one row that ended in an error: it goes back in the queue (next in line if a run is going). */
  function requery(x) {
    if (x.status !== 'failed' && x.status !== 'skipped' && !errOk(x)) return;
    Object.assign(x, { prev: false, status: 'pending', error: '', save: undefined, saveErr: '', tries: 0, at: '' });
    st.exported = false;
    renderProgress(); renderResults(); syncStart();
    if (st.running) { setMsg(`أُضيف ${x.id} لإعادة الاستعلام.`); return; }
    $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    $('#cqPause').textContent = 'إيقاف مؤقت';
    start();
    if (!st.running && $('#cqStartHint')) $('#cqStartHint').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  /** From the history: put that number in the current list (or back in the queue if it is already there). */
  function requeryId(id) {
    let x = st.items.find((i) => i.id === id);
    if (x && (x.status === 'pending' || x.status === 'running')) return setMsg(`الرقم ${id} بانتظار الاستعلام بالفعل.`);
    if (!x) { x = { id, name: '', rows: 0, status: 'failed', result: '', error: '', at: '' }; st.items.push(x); }
    else if (x.status === 'success') Object.assign(x, { status: 'failed', prev: false });
    if (!st.fileName) st.fileName = 'إعادة استعلام من السجل';
    // pressed in the history shown on «الاستعلام الذكي»: the CAPTCHA lookup runs on its own page
    if (!$('#v-cq').classList.contains('on') && window.UIShell) window.UIShell.go('cq');
    $('#cqResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
    requery(x);
  }
  function retryFailed() {
    if (st.running) return;
    st.items.forEach((x) => { if (x.status === 'failed' || x.status === 'skipped' || errOk(x)) Object.assign(x, { status: 'pending', result: '', prev: false, error: '', save: undefined, saveErr: '', tries: 0 }); });
    $('#cqPause').hidden = false; $('#cqSkip').hidden = false;
    renderProgress(); renderResults(); syncStart();
    start();
  }

  function exportXlsx() {
    if (!st.items.length) return;
    // the rows shown under the current filter, one column per result field
    const all = st.items.map((x) => ({ x, id: x.id, m: rowModel(x.status, x.result, x.error) }));
    const shown = all.filter((r) => passes(st.filter, r.m));
    if (!shown.length) return;
    const cols = fieldCols(all);
    const rows = shown.map(({ x, m }) => Object.assign(
      { 'صف Excel': FO.rowLabel(x, FO.multiSheet(st.items)), 'رقم الهوية': x.id, 'الاسم': x.name, 'التأمين': m.kind === 'pending' ? STATUS[x.status] : INS[m.kind], 'انتهاء التأمين': m.exp ? expText(m.expDays) : '' },
      Object.fromEntries(cols.map((k) => [k, fieldOf(m, k)])),
      { 'ملاحظة': m.note, 'الحالة': STATUS[x.status], 'وقت الاستعلام': fmtDT(x.at) }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 9 }, { wch: 14 }, { wch: 30 }, { wch: 12 }, { wch: 18 }, ...cols.map(() => ({ wch: 22 })), { wch: 50 }, { wch: 12 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'النتائج');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
    XLSX.writeFile(wb, `التحقق من التأمين الصحي - ${stamp}.xlsx`, { compression: true });
    st.exported = true;
  }

  /** The history rows on screen (chosen days, chosen tab) to Excel. */
  function exportHist() {
    const shown = st.hist.shown;
    if (!shown.length) return;
    const cols = fieldCols(shown);
    const rows = shown.map(({ r, m }) => Object.assign(
      { 'رقم الهوية': r.id_number, 'التأمين': INS[m.kind], 'انتهاء التأمين': m.exp ? expText(m.expDays) : '' },
      Object.fromEntries(cols.map((k) => [k, fieldOf(m, k)])),
      { 'ملاحظة': m.note, 'وقت الاستعلام': fmtDT(r.created_at) }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 18 }, ...cols.map(() => ({ wch: 22 })), { wch: 50 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'السجل');
    const h = st.hist, tag = !h.from && !h.to ? 'كل الأيام' : h.from === h.to ? h.from : `${h.from || '…'} إلى ${h.to || '…'}`;
    XLSX.writeFile(wb, `سجل الاستعلامات - ${tag}.xlsx`, { compression: true });
  }

  /* ---------------- wiring ---------------- */
  try { localStorage.removeItem('nsp-cq-url'); } catch (e) { /* the old service URL is no longer used */ }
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
  $('#cqExportOrig').addEventListener('click', exportOriginal);
  $('#admLogFilter').addEventListener('change', (e) => { st.logFilter = e.target.value; loadActivity(); });
  $('#cqResave').addEventListener('click', resaveAll);
  $('#cqLogin').addEventListener('submit', login);
  $('#cqLogout').addEventListener('click', logout);
  $('#cqStaffAdd').addEventListener('submit', addStaff);
  $('#admSettings').addEventListener('submit', saveSettings);
  $('#admShowHidden').addEventListener('click', showHidden);
  $('#admRefresh').addEventListener('click', () => { renderAdmin(); renderStaff(); });
  $('#navAdmin').addEventListener('click', () => { renderAdmin(); renderStaff(); });
  $('#cqHistRefresh').addEventListener('click', () => loadHist());
  $('#cqHistMore').addEventListener('click', () => loadHist(true));
  document.querySelectorAll('#cqHistDates [data-day]').forEach((b) => b.addEventListener('click', () => {
    const today = ymdOf(new Date()), d = b.dataset.day === 'today' ? today : b.dataset.day === 'yesterday' ? ymdOf(dayStart(today, -1)) : '';
    setHistDays(d, d);
  }));
  $('#cqHistFrom').addEventListener('change', (e) => setHistDays(e.target.value, st.hist.to || e.target.value));
  $('#cqHistTo').addEventListener('change', (e) => setHistDays(st.hist.from || e.target.value, e.target.value));
  $('#cqHistOrder').addEventListener('click', () => { st.hist.asc = !st.hist.asc; loadHist(); });
  $('#cqHistExport').addEventListener('click', exportHist);
  let histTimer = 0;
  $('#cqHistQ').addEventListener('input', () => {
    clearTimeout(histTimer);
    histTimer = setTimeout(() => { st.hist.q = C.normalizeId($('#cqHistQ').value) || $('#cqHistQ').value.replace(/\D/g, ''); loadHist(); }, 350);
  });
  // results are in the database now: warn only if something could not be saved (or is being saved)
  window.addEventListener('beforeunload', (e) => { if (st.items.some((x) => x.save === 'unsaved' || x.save === 'saving')) { e.preventDefault(); e.returnValue = ''; } });
  // shared with the «الاستعلام الذكي» page (js/batch-ui.js): the same sign-in and the same result reading
  // «سجل الاستعلامات السابقة» is one section: it shows on the CAPTCHA page and, moved over, on «الاستعلام الذكي»
  const histHome = document.createComment('cqHist'); $('#cqHist').before(histHome);
  document.addEventListener('ui:view', (e) => {
    const h = $('#cqHist'), slot = $('#bpHistSlot');
    if (e.detail === 'batch' && slot) slot.append(h); else if (e.detail === 'cq') histHome.after(h);
  });
  window.CQShared = { filterBar, passes, expPill, expText, histPrepend, fmtDT, settings: () => st.settings, whenEl, sb, rowModel, insPill, fieldCols, fieldOf, layoutCols, whoCell, groupHeads, groupCells, dbErr, TABLE, HIST_COLS, STATUS, INS };
  if (sb) {
    sb.auth.getSession().then(({ data: d }) => setUser(d && d.session ? d.session.user : null)).catch(() => setUser(null));
    sb.auth.onAuthStateChange((_ev, session) => setUser(session ? session.user : null));
  } else { authMsg('تعذّر تحميل مكتبة قاعدة البيانات.', true); renderHist(); }
})();
