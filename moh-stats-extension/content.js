/* يعمل داخل صفحات المنصة: الدخول ← الرمز ← النظام الإحصائي ← النموذج ← التاريخ ← التعبئة ← التقرير ← الإرسال */
(function () {
  const C = globalThis.MOH_CONFIG;
  const U = globalThis.MOH_UTIL;
  const store = chrome.storage.local;
  const P = C.formPage;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const path = location.pathname.toLowerCase();
  const is = (p) => p && path === p.toLowerCase();
  // عند بدء انتقال الصفحة (إرسال نموذج/تحميل) نتوقف عن العمل في الصفحة القديمة؛ الصفحة الجديدة تكمل
  let unloading = false;
  addEventListener('beforeunload', () => { unloading = true; });
  addEventListener('pagehide', () => { unloading = true; });
  // ينتظر حتى ms، ويرجع true إذا بدأت الصفحة بالانتقال
  async function waitOrUnload(ms) {
    for (let t = 0; t < ms && !unloading; t += 100) await sleep(100);
    return unloading;
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ================= واجهة على الصفحة (Shadow DOM حتى لا تتأثر بتنسيق المنصة) =================
  let host, root;
  function ui(html) {
    if (!host) {
      host = document.createElement('div');
      host.id = '__moh_host';
      host.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;';
      root = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }
    root.innerHTML = `<style>
      .box{direction:rtl;font:13px/1.6 Tahoma,"Segoe UI",sans-serif;width:430px;max-height:80vh;overflow:auto;background:#fff;color:#1d2733;border:2px solid #238a52;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.25);padding:10px 12px}
      h3{margin:0 0 6px;font-size:14px} .err{color:#8a1f1f;background:#fdecec;padding:6px;border-radius:4px;margin:6px 0}
      .warn{color:#7a4100;background:#fff4e5;padding:6px;border-radius:4px;margin:6px 0} .ok{color:#1d5e35;background:#e9f7ee;padding:6px;border-radius:4px;margin:6px 0}
      .date{font-size:15px;font-weight:bold;background:#eef4ff;border:1px solid #9db8e8;padding:6px;border-radius:4px;margin:6px 0}
      ul{margin:2px 0;padding-inline-start:18px} button{font:inherit;padding:6px 12px;border-radius:5px;border:1px solid #1f6f43;background:#238a52;color:#fff;cursor:pointer;margin-inline-end:6px}
      button.sec{background:#fff;color:#1d2733;border-color:#c3ccd5} button:disabled{opacity:.4;cursor:not-allowed}
      input{font:inherit;font-size:18px;letter-spacing:3px;width:160px;padding:5px;text-align:center}
      table{border-collapse:collapse;width:100%;font-size:12px} td{border-bottom:1px solid #eee;padding:2px 4px}
      .muted{color:#5b6773;font-size:12px}</style><div class="box">${html}</div>`;
    return root;
  }
  const list = (arr) => `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;

  async function getJob() { return (await store.get('job')).job; }
  async function saveJob(job) { await store.set({ job }); }

  async function stop(job, title, details) {
    job.active = false;
    job.stoppedReason = title;
    await saveJob(job);
    ui(`<h3>⛔ توقفت</h3><div class="err"><b>${esc(title)}</b>${details ? `<div>${details}</div>` : ''}</div>
      <div class="muted">لم أكتب فوق أي بيانات. صحّح السبب ثم ابدأ من جديد من نافذة الإضافة.</div>
      <button class="sec" id="x">إغلاق</button>`).getElementById('x').onclick = () => host.remove();
  }

  function stopButton(r) {
    const b = r.getElementById('stopJob');
    if (b) b.onclick = async () => { await store.remove('job'); host.remove(); };
  }

  // ================= البحث عن العناصر =================
  function visible(el) {
    if (!el) return false;
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0);
  }

  function controlsIn(scope) {
    return [...scope.querySelectorAll('input, select, textarea')].filter((e) => e.type !== 'hidden' && e.type !== 'submit' && e.type !== 'button' && e.type !== 'image' && visible(e));
  }

  // عناصر نصها (بعد التوحيد) يساوي النص المطلوب، الأعمق فقط
  function textElements(text, scope = document.body) {
    const target = U.norm(text);
    if (!target) return [];
    const els = [...scope.querySelectorAll('td, th, span, label, div, b, strong, font, p, a, li')];
    return els.filter((el) => {
      if (!visible(el) || el.closest('#__moh_host')) return false;
      if (U.norm(el.textContent) !== target) return false;
      if (el.querySelector('input, select, textarea')) return false;
      // الأعمق: لا يوجد ابن بنفس النص
      return ![...el.children].some((ch) => U.norm(ch.textContent) === target);
    });
  }

  function sectionScopes(section) {
    if (!section) return [document.body];
    const target = U.norm(section);
    const scopes = [...document.querySelectorAll('fieldset')].filter((fs) => {
      const lg = fs.querySelector('legend');
      return lg && U.norm(lg.textContent) === target;
    });
    return scopes.length ? scopes : null;
  }

  // عنصر الإدخال المجاور للنص: في نفس الخلية بعده، أو في الخلية/الخليتين التاليتين قبل أي نص آخر.
  // لا نبحث أبعد من ذلك حتى لا نربط اسماً بخانة حقل آخر.
  function controlAfter(labelEl, kind) {
    const accept = (c) => {
      if (kind === 'select') return c.tagName === 'SELECT';
      if (kind === 'password') return c.type === 'password';
      if (kind === 'number' || kind === 'text') return c.tagName === 'TEXTAREA' || (c.tagName === 'INPUT' && /^(text|number|tel|)$/i.test(c.getAttribute('type') || ''));
      return true;
    };
    const forEl = labelEl.tagName === 'LABEL' && labelEl.htmlFor && document.getElementById(labelEl.htmlFor);
    if (forEl && accept(forEl)) return forEl;
    const walk = (start, max) => {
      let sib = start;
      for (let i = 0; i < max && sib; i++, sib = sib.nextElementSibling) {
        const c = (sib.matches('input,select,textarea') ? [sib].filter((x) => visible(x) && x.type !== 'hidden') : controlsIn(sib)).find(accept);
        if (c) return c;
        if (sib.tagName !== 'SELECT' && U.norm(sib.textContent)) return null; // وصلنا لنص حقل آخر
      }
      return null;
    };
    const inCell = walk(labelEl.nextElementSibling, 3);
    if (inCell) return inCell;
    const td = labelEl.closest('td, th');
    if (td) {
      const c = walk(td.nextElementSibling, 2);
      if (c) return c;
    }
    return null;
  }

  // يرجع { el } أو { error: 'notFound'|'duplicate', count }
  function locate({ selector, label, aliases, section, type }) {
    if (selector) {
      const all = [...document.querySelectorAll(selector)].filter(visible);
      if (all.length === 1) return { el: all[0], via: 'selector' };
      if (all.length > 1) return { error: 'duplicate', count: all.length };
    }
    const scopes = sectionScopes(section);
    if (!scopes) return { error: 'notFound', why: `لم أجد قسم «${section}»` };
    for (const name of [label, ...(aliases || [])]) {
      const controls = new Set();
      for (const sc of scopes) for (const t of textElements(name, sc)) {
        const c = controlAfter(t, type || 'any');
        if (c) controls.add(c);
      }
      if (controls.size === 1) return { el: [...controls][0], via: 'label' };
      if (controls.size > 1) return { error: 'duplicate', count: controls.size };
    }
    return { error: 'notFound' };
  }

  function findButton(text, selector) {
    if (selector) return document.querySelector(selector);
    const t = U.norm(text);
    const cands = [...document.querySelectorAll('input[type=submit], input[type=button], input[type=image], button, a')]
      .filter((b) => visible(b) && U.norm(b.value || b.textContent || b.alt || b.title) === t);
    return cands.length === 1 ? cands[0] : cands.length ? { duplicate: cands.length } : null;
  }

  function setValue(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  // نص الصفحة الظاهر بدون القوائم العلوية
  function pageText() {
    let txt = document.body.innerText || '';
    for (const sel of P.ignoreTextIn) for (const el of document.querySelectorAll(sel)) {
      const t = el.innerText;
      if (t) txt = txt.split(t).join(' ');
    }
    return U.norm(txt);
  }
  const hasAny = (txt, arr) => arr.filter((w) => txt.includes(U.norm(w)));

  // ================= التاريخ =================
  function dateInputs() {
    let g = P.gregorianSelector && document.querySelector(P.gregorianSelector);
    let h = P.hijriSelector && document.querySelector(P.hijriSelector);
    if (!g || !h) {
      for (const inp of document.querySelectorAll('input[type=text], input:not([type])')) {
        if (!visible(inp)) continue;
        const m = U.latinDigits(inp.value).match(/^\s*\d{1,2}\/\d{1,2}\/(\d{4})\s*$/);
        if (!m) continue;
        const y = +m[1];
        if (!g && y > 1900) g = inp;
        else if (!h && y >= 1300 && y <= 1600) h = inp;
      }
    }
    return { g, h };
  }

  function readPageDate() {
    const { g, h } = dateInputs();
    return {
      g: g ? g.value.trim() : null,
      h: h ? h.value.trim() : null,
      gISO: g ? U.parseDateText(g.value) : null,
      hISO: h ? U.parseDateText(h.value, P.hijriCalendar) : null,
    };
  }

  function dateMatches(iso) {
    const d = readPageDate();
    return d.gISO === iso && (d.h === null || d.hISO === iso);
  }

  function dateHtml(iso) {
    const d = readPageDate();
    const ok = dateMatches(iso);
    return `<div class="date">📅 التاريخ المختار: ${esc(U.formatGregorian(iso, P.dateFormat))} م — ${esc(U.formatHijri(iso, P.hijriCalendar))} هـ<br>
      التاريخ في المنصة: ${esc(d.g || '؟')} م — ${esc(d.h || '؟')} هـ ${ok ? '✅ متطابق' : '❌ غير متطابق'}</div>`;
  }

  // ================= الصفحات =================
  async function onLogin(job) {
    const u = locate({ selector: C.login.usernameSelector, label: C.login.usernameLabel, type: 'text' });
    if (!u.el) return stop(job, 'لم أجد خانة اسم المستخدم', 'ضع usernameSelector في config.js');
    setValue(u.el, (await store.get('username')).username || '');
    const { savedPassword } = await store.get('savedPassword');
    const p = locate({ selector: C.login.passwordSelector, label: C.login.passwordLabel, type: 'password' });
    if (savedPassword && p.el) setValue(p.el, savedPassword);
    const cap = locate({ selector: C.login.captchaSelector, label: C.login.captchaLabel, type: 'text' });
    const r = ui(`<h3>تسجيل الدخول</h3>
      <div class="ok">عبّأت اسم المستخدم${savedPassword && p.el ? ' وكلمة المرور' : ''}.</div>
      ${!savedPassword ? '<div class="muted">كلمة المرور: اتركها لمدير كلمات المرور في كروم أو اكتبها.</div>' : ''}
      <div class="warn">اكتب <b>رمز الصورة</b> بنفسك ثم اضغط «الدخول».</div>
      <button class="sec" id="stopJob">إلغاء المهمة</button>`);
    stopButton(r);
    if (cap.el) cap.el.focus();
  }

  async function onOtp(job) {
    const code = locate({ selector: C.otp.codeSelector, label: C.otp.codeLabel, type: 'text' });
    if (!code.el) return stop(job, 'لم أجد خانة رمز التحقق', 'ضع codeSelector في config.js');
    const r = ui(`<h3>رمز التحقق</h3><div>اكتب الرمز اللي وصلك برسالة نصية:</div>
      <div style="margin:8px 0"><input id="otp" inputmode="numeric" autocomplete="one-time-code"></div>
      <button id="go">تعبئة ومتابعة</button><button class="sec" id="stopJob">إلغاء المهمة</button>`);
    stopButton(r);
    const inp = r.getElementById('otp');
    inp.focus();
    const go = () => {
      const v = U.latinDigits(inp.value).trim();
      if (!v) return;
      setValue(code.el, v);
      const btn = findButton(C.otp.continueButtonText, C.otp.continueSelector);
      if (!btn || btn.duplicate) return stop(job, 'لم أجد زر «تابع»', 'اضغطه بنفسك، أو ضع continueSelector في config.js');
      btn.click();
    };
    r.getElementById('go').onclick = go;
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  }

  async function onApps(job) {
    let el = C.apps.systemLinkSelector && document.querySelector(C.apps.systemLinkSelector);
    if (!el) {
      const t = textElements(C.apps.systemLinkText);
      el = t[0] && (t[0].closest('a') || t[0].querySelector('a') || t[0]);
    }
    if (!el) return stop(job, 'لم أجد «النظام الإحصائي»', 'اضغطه بنفسك وسأكمل، أو ضع systemLinkSelector في config.js');
    ui('<h3>جارٍ فتح النظام الإحصائي…</h3>');
    await sleep(600);
    el.click();
  }

  async function onHissHome(job, form) {
    // نفضّل رابط القائمة (قد يحمل معاملات الجلسة)، وإلا المسار من config.js
    const target = U.norm(form.menuText);
    const a = [...document.querySelectorAll('a[href]')].find((x) => U.norm(x.textContent) === target);
    ui(`<h3>جارٍ فتح النموذج…</h3><div>${esc(form.title)}</div>`);
    await sleep(500);
    location.href = a ? a.href : C.baseUrl + form.url;
  }

  // ---------- صفحة النموذج ----------
  function fieldDef(form, label) {
    return form.fields.find((f) => U.norm(f.label) === U.norm(label)) || { label, type: 'any' };
  }

  // يختار خياراً من القائمة: تطابق تام أولاً (على كل الأسماء المرشحة: عربي/إنجليزي/رمز)، ثم احتواء فريد
  function chooseOption(select, raw, candidates) {
    const names = [...new Set([raw, ...(candidates || [])].filter((x) => x !== null && x !== undefined).map(U.norm).filter(Boolean))];
    const opts = [...select.options].filter((o) => o.value !== '' && U.norm(o.text) !== U.norm('اختر'));
    for (const n of names) {
      const hit = opts.filter((o) => U.norm(o.text) === n || U.norm(o.value) === n);
      if (hit.length === 1) return { opt: hit[0] };
    }
    const found = new Set();
    for (const n of names) {
      if (n.length < 4) continue;
      for (const o of opts) { const t = U.norm(o.text); if (t.includes(n) || (t.length >= 4 && n.includes(t))) found.add(o); }
    }
    if (found.size === 1) return { opt: [...found][0] };
    return { error: found.size ? `يطابق ${found.size} خيارات — حدّده بنفسك أو أضف اسماً في config.js` : 'غير موجود في القائمة' };
  }

  async function setDateAndSearch(job, iso) {
    const { g, h } = dateInputs();
    if (!g) return stop(job, 'لم أجد خانة التاريخ الميلادي', 'ضع gregorianSelector في config.js');
    if (iso > U.todayISO()) return stop(job, 'التاريخ مستقبلي', esc(iso));
    ui(`<h3>تحديد التاريخ…</h3>${dateHtml(iso)}`);
    setValue(g, U.formatGregorian(iso, P.dateFormat));
    await sleep(400);
    // إذا لم تحدّث المنصة الهجري تلقائياً نكتبه
    if (h && U.parseDateText(h.value, P.hijriCalendar) !== iso) setValue(h, U.formatHijri(iso, P.hijriCalendar));
    await sleep(300);
    if (!dateMatches(iso)) return stop(job, 'لم أستطع ضبط التاريخ في المنصة', dateHtml(iso));
    const btn = findButton(P.searchButtonText, P.searchSelector);
    if (!btn || btn.duplicate) return stop(job, 'لم أجد زر «بحث»', 'ضع searchSelector في config.js');
    job.phase = 'searching';
    await saveJob(job);
    btn.click();
    if (await waitOrUnload(P.postbackWaitMs)) return; // الصفحة الجديدة تكمل
    const j = await getJob();
    if (j?.active && j.phase === 'searching') return afterSearch(j, C.forms.find((f) => f.id === j.formId));
  }

  function existingRowCount() {
    if (!P.existingRowsSelector) return 0;
    const rows = [...document.querySelectorAll(P.existingRowsSelector)].filter(visible);
    return Math.max(0, rows.length - (rows.length ? P.existingRowsHeaderCount : 0));
  }

  async function afterSearch(job, form) {
    const day = job.days[job.d];
    if (!dateMatches(day.date)) return stop(job, 'تاريخ المنصة لا يطابق التاريخ المختار', dateHtml(day.date));
    const txt = pageText();
    const locked = hasAny(txt, P.lockedTexts);
    if (locked.length) return stop(job, 'المنصة تبيّن أن اليوم مقفل أو فيه بيانات سابقة', `نص ظاهر: ${esc(locked.join('، '))}${dateHtml(day.date)}`);
    const rows = existingRowCount();
    const ours = job.added[day.date] || 0;
    if (rows > ours) return stop(job, 'يوجد بيانات مدخلة سابقاً لهذا اليوم', `عدد الصفوف الظاهرة ${rows}، وأضفنا في هذه المهمة ${ours}.${dateHtml(day.date)}`);
    const submit = findButton(P.submitButtonText, P.submitSelector);
    if (!submit || submit.duplicate || submit.disabled) return stop(job, 'زر «اضافة» غير متاح — قد يكون اليوم مقفلاً', dateHtml(day.date));
    job.phase = 'fill';
    job.stage = 'select';
    await saveJob(job);
    return fill(job, form);
  }

  async function fill(job, form) {
    if (!(await getJob())?.active) return;
    const day = job.days[job.d];
    const rec = day.records[job.r];
    if (!dateMatches(day.date)) { job.phase = 'needDate'; await saveJob(job); return setDateAndSearch(job, day.date); }

    ui(`<h3>جارٍ التعبئة…</h3><div>السجل ${job.r + 1}/${day.records.length}</div>${dateHtml(day.date)}`);

    // 1) القوائم المنسدلة أولاً (قد تعيد تحميل الصفحة)
    for (const [label, raw] of Object.entries(rec.values)) {
      const f = fieldDef(form, label);
      if (f.type !== 'select' || raw === null) continue;
      const loc = locate({ ...f, type: 'select' });
      if (!loc.el) continue;
      const ch = chooseOption(loc.el, raw, label === form.repeatKey ? rec.keyCandidates : null);
      if (ch.opt && loc.el.value !== ch.opt.value) {
        setValue(loc.el, ch.opt.value);
        // إن كانت القائمة تعيد تحميل الصفحة نترك الصفحة الجديدة تكمل (وتفحص البيانات السابقة بعد التحميل)
        if (await waitOrUnload(2500)) return;
      }
    }

    // 2) قبل كتابة الأرقام: إذا وجدنا قيماً غير صفرية فهناك بيانات سابقة لهذا السجل
    if (job.stage === 'select') {
      const prefilled = [];
      for (const f of form.fields) {
        if (f.type !== 'number') continue;
        const loc = locate({ ...f, type: 'number' });
        const v = loc.el ? loc.el.value.trim() : '';
        if (v !== '' && v !== '0') prefilled.push({ label: f.label, v });
      }
      // بقايا السجل الذي أرسلناه للتو (إذا لم تفرّغ المنصة الخانات) ليست بيانات سابقة
      const leftovers = job.lastSent && prefilled.every(({ label, v }) => String(job.lastSent[label]) === v);
      if (prefilled.length && !leftovers) return stop(job, 'الخانات فيها أرقام مسبقاً — يبدو أن هذا السجل مُدخل', list(prefilled.map((x) => `${x.label} = ${x.v}`)) + dateHtml(day.date));
      job.stage = 'numbers';
      await saveJob(job);
    }

    // 3) الأرقام والنصوص
    const report = { filled: [], notFound: [], duplicates: [], empty: [], format: [], sums: [], outliers: [], pii: [], controls: {} };
    const declared = new Set(form.fields.map((f) => U.norm(f.label)));
    for (const f of form.fields) if (!(f.label in rec.values)) report.empty.push(`${f.label} (عمود غير موجود في الإكسل)`);

    for (const [label, raw] of Object.entries(rec.values)) {
      const f = fieldDef(form, label);
      if (!declared.has(U.norm(label))) f.type = 'any';
      if (raw === null || raw === undefined || String(raw).trim() === '') { report.empty.push(label); continue; }
      if (U.looksPersonal(raw)) { report.pii.push(label); continue; }
      const loc = locate(f);
      if (loc.error === 'notFound') { report.notFound.push(label + (loc.why ? ` — ${loc.why}` : '')); continue; }
      if (loc.error === 'duplicate') { report.duplicates.push(`${label} (${loc.count} حقول بنفس الاسم — حدّد section أو selector)`); continue; }
      const el = loc.el;
      if (el.tagName === 'SELECT') {
        const ch = chooseOption(el, raw, label === form.repeatKey ? rec.keyCandidates : null);
        if (!ch.opt) { report.format.push(`${label}: «${raw}» ${ch.error}`); continue; }
        if (el.value !== ch.opt.value) setValue(el, ch.opt.value);
        report.filled.push([label, ch.opt.text]);
      } else if (el.type === 'radio' || el.type === 'checkbox') {
        report.format.push(`${label}: نوع خيار غير مدعوم بعد`);
      } else {
        let text = String(raw).trim();
        if (f.type === 'number') {
          const n = U.checkNumber(raw);
          if (!n.ok) { report.format.push(`${label}: «${raw}» ${n.reason}`); continue; }
          text = n.text;
        }
        if (el.value !== text) setValue(el, text);
        if (el.value !== text) { report.format.push(`${label}: المنصة لم تقبل القيمة «${text}»`); continue; }
        report.filled.push([label, text]);
      }
      report.controls[label] = true;
    }

    // 4) المجاميع
    const num = (label) => { const n = U.checkNumber(rec.values[fieldDef(form, label).label]); return n.ok ? Number(n.text) : null; };
    for (const ch of form.checks || []) {
      const parts = ch.parts.map(num);
      const total = num(ch.total);
      if (parts.includes(null) || total === null) { report.sums.push(`${ch.name}: لا يمكن الفحص لوجود خانات فارغة/غير صحيحة`); continue; }
      const sum = parts.reduce((a, b) => a + b, 0);
      if (sum !== total) report.sums.push(`${ch.name}: المجموع ${sum} ≠ ${total}`);
    }

    // 5) الأرقام الشاذة مقارنة بآخر إدخال
    const key = `last_${form.id}`;
    const last = (await store.get(key))[key];
    const recKey = form.repeatKey ? U.norm(rec.values[form.repeatKey]) : '_';
    const prev = last && last.byKey && last.byKey[recKey];
    if (prev) {
      for (const f of form.fields) {
        if (f.type !== 'number') continue;
        const now = num(f.label); const was = prev[f.label];
        if (now === null || was === undefined) continue;
        const diff = Math.abs(now - was);
        const big = Math.max(now, was), small = Math.min(now, was);
        if (diff >= C.outlier.minDiff && (small === 0 || big / small >= C.outlier.ratio)) report.outliers.push(`${f.label}: ${now} (آخر إدخال ${was} بتاريخ ${last.byDate?.[recKey] || last.date})`);
      }
    }

    job.phase = 'review';
    await saveJob(job);
    showReport(job, form, rec, report, prev);
  }

  function showReport(job, form, rec, rep, prev) {
    const day = job.days[job.d];
    const dateOk = dateMatches(day.date);
    const issues = [
      ['حقول لم أجدها في المنصة', rep.notFound],
      ['حقول اسمها يتكرر', rep.duplicates],
      ['خانات فاضية في الإكسل (لن أعوّضها)', rep.empty],
      ['قيم بصيغة غلط', rep.format],
      ['المجاميع', rep.sums],
      ['أرقام شاذة مقارنة بآخر يوم', rep.outliers],
      ['قيم تشبه بيانات شخصية (لم تُدخل)', rep.pii],
    ];
    const blocking = !dateOk || issues.some(([, a]) => a.length);
    const keyLabel = form.repeatKey ? ` — ${esc(form.repeatKey)}: <b>${esc(rec.values[form.repeatKey])}</b>` : '';
    const r = ui(`<h3>تقرير قبل الإرسال — السجل ${job.r + 1}/${day.records.length}${keyLabel}</h3>
      <div class="muted">اليوم ${job.d + 1}/${job.days.length} — ${esc(form.title)}</div>
      ${dateHtml(day.date)}
      <div class="ok">عدد الحقول المعبأة: <b>${rep.filled.length}</b> من ${Object.keys(rec.values).length}${prev ? '' : ' — (لا توجد بيانات سابقة للمقارنة)'}</div>
      ${issues.filter(([, a]) => a.length).map(([t, a]) => `<div class="${t.includes('شاذة') ? 'warn' : 'err'}"><b>${t}:</b>${list(a)}</div>`).join('')}
      ${!blocking ? '<div class="ok">✅ لا توجد نواقص أو ملاحظات.</div>' : '<div class="err">زر الإرسال معطّل حتى تُصحَّح الملاحظات في الإكسل.</div>'}
      <details><summary>القيم المعبأة</summary><table>${rep.filled.map(([l, v]) => `<tr><td>${esc(l)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table></details>
      <div style="margin-top:8px"><button id="send" ${blocking ? 'disabled' : ''}>اعتمد وأرسل</button>${blocking ? '<button class="sec" id="skip">تخطَّ هذا السجل (أدخله يدوياً لاحقاً)</button>' : ''}<button class="sec" id="stopJob">إيقاف المهمة</button></div>`);
    stopButton(r);
    const skip = r.getElementById('skip');
    if (skip) skip.onclick = async () => {
      if (!window.confirm('تخطّي هذا السجل؟ لن يُدخل شيء منه، وسيظهر في القائمة النهائية لتدخله يدوياً.')) return;
      job.log.push(`⚠️ ${day.date} — سجل ${job.r + 1}${form.repeatKey ? ` (${rec.values[form.repeatKey]})` : ''}: تم تخطيه — أدخله يدوياً`);
      // الخانات معبأة بقيمه: نعتبرها بقايا حتى لا يتوقف السجل التالي
      job.lastSent = Object.fromEntries(rep.filled.map(([l, v]) => [l, v]));
      return advance(job, form);
    };
    r.getElementById('send').onclick = async () => {
      // تحقق أخير: التاريخ والقيم ما زالت كما هي
      if (!dateMatches(day.date)) return stop(job, 'تغيّر التاريخ في المنصة قبل الإرسال', dateHtml(day.date));
      for (const [label, val] of rep.filled) {
        const loc = locate(fieldDef(form, label));
        const cur = loc.el && (loc.el.tagName === 'SELECT' ? loc.el.selectedOptions[0]?.text : loc.el.value);
        if (!loc.el || U.norm(cur) !== U.norm(val)) return stop(job, `تغيّرت قيمة «${label}» في الصفحة قبل الإرسال`, `المتوقع ${esc(val)}، الموجود ${esc(cur)}`);
      }
      const g = U.formatGregorian(day.date, P.dateFormat), h = U.formatHijri(day.date, P.hijriCalendar);
      const ok = window.confirm(`تأكيد الإرسال إلى المنصة\n\nالتاريخ: ${g} م (${h} هـ)\n${form.repeatKey ? `${form.repeatKey}: ${rec.values[form.repeatKey]}\n` : ''}عدد الحقول: ${rep.filled.length}\n\nسيتم الضغط على «${P.submitButtonText}». هل تريد المتابعة؟`);
      if (!ok) return;
      const btn = findButton(P.submitButtonText, P.submitSelector);
      if (!btn || btn.duplicate) return stop(job, 'لم أجد زر «اضافة»', 'ضع submitSelector في config.js');
      job.phase = 'submitted';
      job.pending = Object.fromEntries(rep.filled.filter(([l]) => fieldDef(form, l).type === 'number').map(([l, v]) => [l, Number(v)]));
      await saveJob(job);
      btn.click();
      if (await waitOrUnload(P.postbackWaitMs)) return; // الصفحة الجديدة تكمل
      const j = await getJob();
      if (j?.active && j.phase === 'submitted') return afterSubmit(j, form);
    };
  }

  async function afterSubmit(job, form) {
    const day = job.days[job.d];
    const rec = day.records[job.r];
    const txt = pageText();
    const errs = hasAny(txt, P.errorTexts);
    if (errs.length) return stop(job, 'المنصة أظهرت رسالة خطأ بعد «اضافة»', `نص ظاهر: ${esc(errs.join('، '))} — تحقق من الصفحة.`);
    const confirmed = hasAny(txt, P.successTexts).length > 0;

    // حفظ آخر بيانات للمقارنة
    const key = `last_${form.id}`;
    const last = (await store.get(key))[key] || { byKey: {}, byDate: {} };
    const recKey = form.repeatKey ? U.norm(rec.values[form.repeatKey]) : '_';
    last.byKey[recKey] = job.pending || {};
    last.byDate = last.byDate || {};
    last.byDate[recKey] = day.date;
    last.date = day.date;
    await store.set({ [key]: last });

    job.added[day.date] = (job.added[day.date] || 0) + 1;
    job.lastSent = job.pending || {};
    job.log.push(`${day.date} — سجل ${job.r + 1}${form.repeatKey ? ` (${rec.values[form.repeatKey]})` : ''}: ${confirmed ? 'تمت الإضافة' : 'أُرسل (لم تظهر رسالة نجاح معروفة)'}`);
    delete job.pending;

    return advance(job, form);
  }

  async function advance(job, form) {
    job.r++;
    if (job.r >= job.days[job.d].records.length) { job.d++; job.r = 0; }
    if (job.d >= job.days.length) {
      job.active = false; job.phase = 'done';
      await saveJob(job);
      ui(`<h3>✅ انتهى</h3>${list(job.log)}<div class="muted">راجع الجدول في المنصة للتأكد.</div><button class="sec" id="x">إغلاق</button>`)
        .getElementById('x').onclick = () => host.remove();
      return;
    }
    job.phase = job.r === 0 ? 'needDate' : 'fill';
    job.stage = 'select';
    await saveJob(job);
    return onForm(job, form);
  }

  async function onForm(job, form) {
    const day = job.days[job.d];
    switch (job.phase) {
      case 'needDate': return setDateAndSearch(job, day.date);
      case 'searching': return afterSearch(job, form);
      case 'fill': return fill(job, form);
      case 'review': job.phase = 'fill'; job.stage = 'numbers'; await saveJob(job); return fill(job, form); // الصفحة أعيد تحميلها
      case 'submitted': return afterSubmit(job, form);
    }
  }

  // ================= الموجّه =================
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      const job = await getJob();
      if (!job || !job.active) return;
      const form = C.forms.find((f) => f.id === job.formId);
      if (!form) return stop(job, 'النموذج غير موجود في config.js');
      if (is(C.pages.login)) return await onLogin(job);
      if (is(C.pages.otp)) return await onOtp(job);
      if (is(C.pages.apps)) return await onApps(job);
      if (is(C.pages.hissHome)) return await onHissHome(job, form);
      if (is(form.url)) return await onForm(job, form);
    } catch (e) {
      const job = await getJob();
      if (job) await stop(job, 'خطأ غير متوقع', esc(e.message));
    } finally {
      running = false;
    }
  }

  run();
})();
