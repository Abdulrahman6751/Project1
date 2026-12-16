/*
 * وضع الفحص: يقرأ حقول صفحة النموذج وخياراتها ويحفظها لملف، بدون الضغط على أي زر.
 * يعمل فقط في صفحات /HISS/ وفقط إذا فعّلته من النافذة المنبثقة.
 * لا يقرأ كلمات المرور ولا الحقول المخفية (__VIEWSTATE) ولا شريط الترحيب الذي فيه اسمك.
 */
(function () {
  const U = globalThis.MOH_UTIL;
  const store = chrome.storage.local;
  const onHiss = /^\/hiss\//i.test(location.pathname);
  // النافذة المنبثقة تسأل: هل الفحص متاح في هذه الصفحة؟
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === 'scanShow') {
      if (!onHiss) { reply({ ok: false, reason: 'notHiss', path: location.pathname }); return; }
      panel('');
      reply({ ok: true, path: location.pathname });
    }
  });
  if (!onHiss) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  const visible = (el) => {
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  // شريط الترحيب (اسم المستخدم) لا يُقرأ
  const isPrivate = (el) => !!el.closest('[id*="welcome" i], [id*="user" i], [class*="welcome" i]') || /مرحبا|welcome/i.test(clean(el.closest('tr, div, span')?.textContent).slice(0, 40));

  function labelFor(el) {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return clean(l.textContent); }
    // النص السابق في نفس الخلية، ثم الخلية السابقة
    let sib = el.previousElementSibling;
    for (let i = 0; i < 3 && sib; i++, sib = sib.previousElementSibling) {
      if (sib.matches('input,select,textarea')) break;
      const t = clean(sib.textContent); if (t) return t;
    }
    const td = el.closest('td, th');
    if (td) {
      let p = td.previousElementSibling;
      for (let i = 0; i < 2 && p; i++, p = p.previousElementSibling) {
        const t = clean([...p.childNodes].filter((n) => !(n.nodeType === 1 && n.matches('input,select,textarea'))).map((n) => n.textContent).join(' '));
        if (t) return t;
      }
    }
    return '';
  }
  const sectionOf = (el) => clean(el.closest('fieldset')?.querySelector('legend')?.textContent);

  function rowHtml(el) {
    const tr = el.closest('tr');
    if (!tr) return '';
    const c = tr.cloneNode(true);
    c.querySelectorAll('input[type=hidden], script, img').forEach((x) => x.remove());
    c.querySelectorAll('select').forEach((s) => { if (s.options.length > 15) s.innerHTML = `<option>… ${s.options.length} خيار (مسجلة في options)</option>`; });
    return c.outerHTML.replace(/\s+/g, ' ').slice(0, 1500);
  }

  // نسخة مختصرة للاستكشاف: خيارات القوائم فقط
  function scanSelects(note) {
    const selects = [...document.querySelectorAll('select')].filter((el) => !isPrivate(el) && !el.closest('#__moh_scan')).map((el) => ({
      id: el.id || '', name: el.name || '', label: labelFor(el), selected: el.value, visible: visible(el),
      options: [...el.options].map((o) => ({ value: o.value, text: clean(o.text) })),
    }));
    return { at: new Date().toISOString(), path: location.pathname, note, kind: 'selects', selects };
  }

  function scanPage(note) {
    const seenRows = new Set();
    const controls = [];
    for (const el of document.querySelectorAll('input, select, textarea')) {
      if (el.type === 'hidden' || el.type === 'password' || !visible(el) || isPrivate(el) || el.closest('#__moh_host, #__moh_scan')) continue;
      const base = {
        tag: el.tagName.toLowerCase(), type: el.type || '', id: el.id || '', name: el.name || '',
        label: labelFor(el), section: sectionOf(el),
        disabled: el.disabled, readOnly: !!el.readOnly,
        onchange: el.getAttribute('onchange') ? clean(el.getAttribute('onchange')).slice(0, 200) : '',
        onclick: el.getAttribute('onclick') ? clean(el.getAttribute('onclick')).slice(0, 200) : '',
        onfocus: el.getAttribute('onfocus') ? clean(el.getAttribute('onfocus')).slice(0, 200) : '',
        onmousedown: el.getAttribute('onmousedown') ? clean(el.getAttribute('onmousedown')).slice(0, 200) : '',
      };
      if (el.tagName === 'SELECT') {
        base.selected = el.value;
        base.options = [...el.options].map((o) => ({ value: o.value, text: clean(o.text) }));
      } else if (['submit', 'button', 'image', 'reset'].includes(el.type)) {
        base.value = el.value || el.alt || '';
      } else if (el.type === 'checkbox' || el.type === 'radio') {
        base.checked = el.checked; base.value = el.value;
      } else {
        base.value = el.value;
        base.maxLength = el.maxLength > 0 ? el.maxLength : null;
      }
      const tr = el.closest('tr');
      if (tr && !seenRows.has(tr)) { seenRows.add(tr); base.rowHtml = rowHtml(el); }
      controls.push(base);
    }
    const buttons = [...document.querySelectorAll('button, a[onclick], a[href^="javascript"]')]
      .filter((b) => visible(b) && !isPrivate(b) && clean(b.textContent))
      .map((b) => ({ tag: b.tagName.toLowerCase(), id: b.id || '', text: clean(b.textContent).slice(0, 80), href: (b.getAttribute('href') || '').slice(0, 200) }));
    const legends = [...document.querySelectorAll('fieldset legend')].map((l) => clean(l.textContent));
    const tables = [...document.querySelectorAll('table[id]')].filter(visible).map((t) => ({
      id: t.id, rows: t.rows.length, header: t.rows[0] ? clean(t.rows[0].textContent).slice(0, 300) : '',
    }));
    // روابط القوائم (لمعرفة عناوين كل النماذج)
    const menu = [...document.querySelectorAll('a[href]')]
      .map((a) => ({ text: clean(a.textContent), href: a.getAttribute('href') }))
      .filter((a) => a.text && /aspx/i.test(a.href) && !/logout|signout|خروج/i.test(a.text + a.href));
    // رسائل ظاهرة باللون الأحمر أو الأخضر (تنبيهات المنصة)
    const messages = [...document.querySelectorAll('span, div, font, td')]
      .filter((e) => visible(e) && e.children.length === 0 && clean(e.textContent) && /red|green|#f00|#ff0000|#008000/i.test((e.getAttribute('style') || '') + (e.getAttribute('color') || '') + getComputedStyle(e).color.replace(/\s/g, '').replace('rgb(255,0,0)', 'red').replace('rgb(0,128,0)', 'green')))
      .map((e) => clean(e.textContent).slice(0, 200)).slice(0, 30);
    const titleEl = [...document.querySelectorAll('td, span, div, h1, h2, h3')].find((e) => /نموذج رقم/.test(e.textContent) && e.textContent.length < 300);
    return {
      at: new Date().toISOString(), path: location.pathname, query: location.search ? '(موجود)' : '',
      formTitle: titleEl ? clean(titleEl.textContent) : document.title, note: note || '',
      legends, controls, buttons, tables, messages, menu,
    };
  }

  async function saveScan(scan) {
    const { scans = [] } = await store.get('scans');
    scans.push(scan);
    await store.set({ scans });
    return scans.length;
  }

  function download(data) {
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `moh-scan-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- الواجهة ----------
  let host, root;
  function panel(msg) {
    if (!host) {
      host = document.createElement('div');
      host.id = '__moh_scan';
      host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483646;';
      root = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }
    const selects = [...document.querySelectorAll('select')].filter((s) => visible(s) && s.options.length > 1);
    root.innerHTML = `<style>.b{direction:rtl;font:13px/1.6 Tahoma,sans-serif;width:330px;background:#fff;border:2px solid #2f6fb3;border-radius:8px;padding:10px;box-shadow:0 6px 24px rgba(0,0,0,.25);color:#1d2733}
      button{font:inherit;padding:5px 10px;margin:3px 0 3px 4px;border-radius:5px;border:1px solid #2f6fb3;background:#2f6fb3;color:#fff;cursor:pointer} button.s{background:#fff;color:#1d2733;border-color:#c3ccd5}
      select{font:inherit;width:100%;margin:4px 0} .m{color:#5b6773;font-size:12px} .ok{color:#1d5e35}</style>
      <div class="b"><b>🔍 وضع الفحص</b> <span class="m">(لا يضغط «اضافة» ولا «بحث»)</span>
      <div id="msg" class="m">${msg || ''}</div>
      <button id="crawl">اختر النماذج وافحصها تلقائياً</button><button class="s" id="crawlStop">إيقاف</button><br>
      <button class="s" id="scan">افحص هذه الصفحة فقط</button><button class="s" id="dl">تنزيل النتائج</button>
      ${selects.length ? `<div class="m" style="margin-top:6px">قائمة رئيسية لها قائمة فرعية؟ اخترها وسأمرّ على كل خياراتها وأسجّل الفرعية:</div>
      <select id="sel">${selects.map((s, i) => `<option value="${i}">${esc(labelFor(s) || s.id || s.name)} (${s.options.length} خيار)</option>`).join('')}</select>
      <button class="s" id="explore">استكشف كل الخيارات</button>` : ''}
      </div>`;
    root.getElementById('scan').onclick = async () => {
      const n = await saveScan(scanPage());
      root.getElementById('msg').innerHTML = `<span class="ok">✅ تم. عدد الصفحات المفحوصة: ${n}</span>`;
    };
    root.getElementById('crawl').onclick = pickForms;
    root.getElementById('crawlStop').onclick = async () => { await store.remove(['crawl', 'explore']); panel('تم الإيقاف.'); };
    root.getElementById('dl').onclick = async () => { const { scans = [] } = await store.get('scans'); download(scans); };
    const ex = root.getElementById('explore');
    if (ex) ex.onclick = async () => {
      const s = selects[Number(root.getElementById('sel').value)];
      const key = s.id || s.name;
      if (!key) return;
      const values = [...s.options].map((o) => o.value).filter((v) => v !== '' && v !== '0' && v !== '-1');
      if (!window.confirm(`سأختار كل خيار من «${labelFor(s) || key}» (${values.length} خيار) واحداً واحداً وأسجّل ما يظهر. لن أضغط أي زر. متابعة؟`)) return;
      await store.set({ explore: { path: location.pathname, key, values, i: 0 } });
      exploreStep();
    };
  }

  // استكشاف القائمة الفرعية: يغيّر القائمة الرئيسية فقط (قد تعيد الصفحة التحميل)، ثم يفحص
  async function exploreStep() {
    const { explore } = await store.get('explore');
    if (!explore || explore.path.toLowerCase() !== location.pathname.toLowerCase()) return;
    const s = document.getElementById(explore.key) || document.getElementsByName(explore.key)[0];
    if (!s) { await store.remove('explore'); return panel('⛔ لم أجد القائمة بعد التحميل — توقف الاستكشاف.'); }
    if (explore.i >= explore.values.length) {
      await store.remove('explore');
      if (explore.thenCrawl) return crawlNext();
      return panel(`✅ انتهى الاستكشاف (${explore.values.length} خيار). اضغط «تنزيل النتائج».`);
    }
    const v = explore.values[explore.i];
    // بصمة القوائم الأخرى: لنعرف متى امتلأت القائمة الفرعية (قد تمتلئ بعد ثوانٍ بدون إعادة تحميل الصفحة)
    const sig = () => [...document.querySelectorAll('select')].filter((x) => (x.id || x.name) !== explore.key)
      .map((x) => `${x.id || x.name}:${[...x.options].map((o) => o.value + '=' + o.text).join('|')}`).join('#');
    let how = explore.reloaded ? 'reload' : 'same';
    if (s.value !== v) {
      let unloading = false;
      addEventListener('beforeunload', () => { unloading = true; }, { once: true });
      const before = sig();
      explore.reloaded = true; // إن أعادت الصفحة التحميل فالصفحة الجديدة تكمل وتعرف السبب
      await store.set({ explore });
      s.value = v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      how = 'nochange';
      for (let t = 0; t < 12000; t += 150) {
        await sleep(150);
        if (unloading) return;
        if (sig() !== before) { how = 'ajax'; break; }
      }
      if (how === 'ajax') { // انتظر حتى تثبت القائمة
        let last = sig();
        for (let t = 0; t < 5000; t += 400) { await sleep(400); const c = sig(); if (c === last) break; last = c; }
      }
    }
    await sleep(600);
    // بعض القوائم الفرعية لا تمتلئ إلا عند الضغط عليها: نضغط (بدون اختيار أي شيء) على كل قائمة فارغة وننتظر
    if (explore.clickTried !== v) {
      explore.clickTried = v;
      await store.set({ explore }); // إن أعادت الصفحة التحميل بسبب الضغط لا نكرر الضغط
      let unloading = false;
      addEventListener('beforeunload', () => { unloading = true; }, { once: true });
      const empties = [...document.querySelectorAll('select')].filter((x) => (x.id || x.name) !== explore.key && visible(x) && !x.disabled && !x.closest('#__moh_scan'));
      for (const o of empties) {
        const before = sig();
        o.dispatchEvent(new FocusEvent('focus'));
        o.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        o.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        o.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        let changed = false;
        for (let t = 0; t < 6000; t += 150) { await sleep(150); if (unloading) return; if (sig() !== before) { changed = true; break; } }
        if (changed) {
          let last = sig();
          for (let t = 0; t < 4000; t += 400) { await sleep(400); const c = sig(); if (c === last) break; last = c; }
          how += '+click';
        }
        o.dispatchEvent(new FocusEvent('blur'));
        o.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }
    }
    explore.reloaded = false;
    const cur = document.getElementById(explore.key) || document.getElementsByName(explore.key)[0] || s;
    const opt = [...cur.options].find((o) => o.value === v);
    const rec = scanSelects(`استكشاف: ${labelFor(cur) || explore.key} = ${opt ? clean(opt.text) : v}`);
    rec.mainValue = v;
    // لم يتغير شيء لا عند اختيار الرئيسي ولا عند الضغط على الفرعي: قد تكون الفرعية من الخيار السابق
    const subSig = sig();
    if (/^(nochange|same)$/.test(how) && explore.i > 0 && explore.lastSig === subSig) rec.warn = 'القوائم الأخرى مطابقة للخيار السابق ولم تتغير — قد لا تخص هذا الخيار';
    explore.lastSig = subSig;
    rec.how = how; // reload: أعادت الصفحة التحميل، ajax: تغيرت القوائم بدون تحميل، nochange: لم يتغير شيء خلال 12 ثانية
    await saveScan(rec);
    explore.i++;
    await store.set({ explore });
    panel(`جارٍ الاستكشاف ${explore.i}/${explore.values.length}… (آخر خيار: ${/^(nochange|same)$/.test(how) ? '⚠ القائمة الفرعية لم تتغير' : 'تم تسجيل الفرعي'})`);
    exploreStep();
  }

  // ================= فحص كل النماذج تلقائياً =================
  // يفتح كل نموذج من القائمة، يفحصه، يضغط «بحث» فقط (بالتاريخ الظاهر)، يفحصه مرة ثانية،
  // ويستكشف القوائم الرئيسية التي تغيّر غيرها. لا يضغط أي زر آخر أبداً.
  const SEARCH_WORDS = ['بحث', 'عرض', 'بحثوعرض', 'search'];
  const NEVER = ['اضافه', 'حفظ', 'تعديل', 'حذف', 'اعتماد', 'ارسال', 'save', 'add', 'delete', 'update', 'submit'];

  function menuForms() {
    const seen = new Set();
    return [...document.querySelectorAll('a[href]')]
      .map((a) => ({ text: clean(a.textContent), href: a.href }))
      .filter((a) => a.text && /\/hiss\/forms\/[^?#]+\.aspx/i.test(a.href) && !seen.has(a.href.split('#')[0]) && seen.add(a.href.split('#')[0]));
  }

  function searchButton() {
    const cands = [...document.querySelectorAll('input[type=submit], input[type=button], button')].filter((b) => {
      if (!visible(b) || b.disabled) return false;
      const t = U.norm(b.value || b.textContent);
      return SEARCH_WORDS.includes(t) && !NEVER.some((n) => t.includes(n));
    });
    return cands.length === 1 ? cands[0] : null;
  }

  // النماذج الـ14 التي أرسل المستخدم تقاريرها. يُعتبر الرابط منها فقط إذا طابق الرقمُ (بأي ترتيب) والاسمُ معاً،
  // لأن ترتيب الرقم داخل الصفحة يختلف من نموذج لآخر. نماذج بلا رقم في ملفاتها تُطابق بالاسم.
  const MY_FORMS = [
    { code: '4-1', kw: ['طوارى المرضيه', 'تسمم'] },
    { code: '4-2', kw: ['طوارى الجراحيه', 'طوارى الحوادث'] },
    { code: '13-1', kw: ['فحوص الاشعه'] },
    { code: '14-1', kw: ['مخبر', 'مختبر'] },
    { code: '18-1', kw: ['تاهيل'] },
    { code: '19-1', kw: ['نفسي'] },
    { code: '19-2', kw: ['نفسي'] },
    { code: '20-1', kw: ['اجتماعي'] },
    { code: '22-1', kw: ['صيدل'] },
    { code: '23-1', kw: ['وجبات'] },
    // أسماء 24-x من عناوين ملفاتها؛ طويلة ومميزة، فتُقبل بالاسم إذا لم تعرض الصفحة رقمها (مع تنبيه)
    { code: '24-1', kw: ['الحركه اليوميه للمرضي المنومين'], nameOk: true },
    { code: '24-2', kw: ['حركه المرضي المنومين اليوميه'], nameOk: true },
    { code: '24-3', kw: ['اشغال الاسره'], all: ['منومين'], nameOk: true },
    { name: 'العيادات الخارجية', kw: ['العيادات الخارجيه'], none: ['نفسي', 'اسنان', 'سكري'] },
  ];
  // رقم النموذج من «نموذج رقم ( GDSI - 4 - 1 )». قد يكون مخزّناً بالعكس «( 1 - 4 - GDSI )» أو بشرطة مختلفة.
  const codeOf = (t) => {
    const txt = U.latinDigits(t || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    const m = /\(([^)]*GDSI[^)]*)\)/i.exec(txt);
    let inner = m && m[1];
    if (!inner) { const g = txt.search(/GDSI/i); if (g < 0) return ''; inner = txt.slice(Math.max(0, g - 14), g + 18); }
    const nums = inner.match(/\d+/g);
    if (!nums || nums.length < 2) return '';
    const gdsiFirst = inner.search(/GDSI/i) < inner.search(/\d/);
    return (gdsiFirst ? nums : nums.slice().reverse()).map(Number).join('-');
  };
  const codeSort = (a, b) => { const [x1, y1] = a.split('-').map(Number), [x2, y2] = b.split('-').map(Number); return x1 - x2 || y1 - y2; };

  // يفتح صفحة النموذج بطلب قراءة فقط (GET) ليقرأ رقمه وعنوانه. لا يضغط أي زر.
  // يحترم ترميز الصفحة (قد يكون windows-1256)، ويبحث في نص الصفحة كاملاً لأن العنوان قد يكون مقسّماً على عدة عناصر.
  async function readTitle(href) {
    const diag = { status: 0, path: '', charset: '', hasWord: false };
    try {
      const r = await fetch(href, { credentials: 'same-origin', redirect: 'follow' });
      diag.status = r.status;
      diag.path = new URL(r.url).pathname;
      const buf = await r.arrayBuffer();
      let cs = (/charset=([\w-]+)/i.exec(r.headers.get('content-type') || '') || [])[1];
      if (!cs) {
        const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
        cs = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head) || [])[1];
      }
      diag.charset = cs || 'utf-8';
      let html;
      try { html = new TextDecoder(diag.charset).decode(buf); } catch (e) { html = new TextDecoder('utf-8').decode(buf); }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('script, style, select, ul, nav, [id*="menu" i]').forEach((e) => e.remove());
      const text = clean(doc.body ? doc.body.textContent : '');
      const i = text.search(/نموذج\s*رقم/);
      diag.hasWord = i >= 0;
      if (i < 0) return { title: '', read: false, diag };
      return { title: text.slice(i, i + 160), read: true, diag };
    } catch (e) { diag.error = String(e && e.message || e); return { title: '', read: false, diag }; }
  }

  async function pickForms() {
    const links = menuForms();
    if (!links.length) return panel('⛔ لم أجد روابط النماذج في القائمة. افتح الصفحة الرئيسية للنظام الإحصائي وأعد المحاولة.');
    for (let i = 0; i < links.length; i += 4) {
      panel(`جارٍ قراءة أرقام النماذج ${Math.min(i + 4, links.length)}/${links.length}…`);
      const part = await Promise.all(links.slice(i, i + 4).map((l) => readTitle(l.href)));
      part.forEach((t, k) => { const l = links[i + k]; l.title = t.title; l.code = codeOf(t.title); l.read = t.read; l.diag = t.diag; });
    }
    const rev = (c) => c.split('-').reverse().join('-');
    const has = (t, ws) => ws.some((w) => t.includes(U.norm(w)));
    const entryOf = (l) => {
      const t = U.norm(`${l.text} ${(l.title || '').slice(0, 110)}`);
      return MY_FORMS.find((f) => {
        if (!has(t, f.kw) || (f.none && has(t, f.none)) || (f.all && !f.all.every((w) => t.includes(U.norm(w))))) return false;
        if (!f.code) return true;
        if (l.code) return l.code === f.code || rev(l.code) === f.code;
        return !!f.nameOk; // الصفحة لا تعرض رقماً: يُقبل بالاسم فقط للأسماء المميزة
      });
    };
    links.forEach((l) => {
      l.entry = entryOf(l);
      l.byName = !!(l.entry && l.entry.code && !l.code);
      l.mine = !!l.entry;
    });
    // نموذج واحد طابقه أكثر من رابط؟ لا أختار أياً منها وأنبّه
    links.forEach((l) => { l.dup = l.mine && links.filter((x) => x.entry === l.entry).length > 1; });
    const unread = links.filter((l) => !l.read && !l.mine);
    const nocode = links.filter((l) => l.read && !l.code && !l.mine);
    const order = (l) => MY_FORMS.indexOf(l.entry);
    const mine = links.filter((l) => l.mine).sort((a, b) => order(a) - order(b));
    const others = links.filter((l) => !l.mine && l.read);
    const missing = MY_FORMS.filter((f) => !mine.some((l) => l.entry === f)).map((f) => f.code || f.name);
    const nameOf = (l) => esc(l.text);
    const note = (l) => (l.dup ? ' <span style="color:#8a1f1f">⚠ أكثر من نموذج يطابق هذا — اختر الصحيح بنفسك</span>'
      : l.byName ? ' <span style="color:#8a5a00">⚠ بالاسم فقط (الصفحة لا تعرض رقمها) — تأكد</span>' : '');
    const row = (l, checked) => `<label style="display:block;margin:2px 0"><input type="checkbox" data-h="${esc(l.href)}" ${checked ? 'checked' : ''}> ${l.mine && l.entry.code ? `<b>نموذج ${l.entry.code}</b> ` : ''}${nameOf(l)}${l.mine ? note(l) : ''}</label>`;
    panel('');
    const box = document.createElement('div');
    box.className = 'b';
    box.style.marginTop = '6px';
    box.innerHTML = `<b>نماذجك (${mine.length} من ${MY_FORMS.length})</b>
      ${missing.length ? `<div class="m" style="color:#8a1f1f">لم أجد: ${missing.map(esc).join('، ')}</div>` : ''}
      ${unread.length ? `<div class="m" style="color:#8a1f1f">لم أستطع قراءة رقم ${unread.length} من ${links.length} نموذج. تشخيص أول واحد: «${esc(unread[0].text)}» — الحالة ${unread[0].diag.status}، الصفحة ${esc(unread[0].diag.path)}، الترميز ${esc(unread[0].diag.charset)}${unread[0].diag.error ? `، خطأ: ${esc(unread[0].diag.error)}` : ''}. صوّر هذا السطر وأرسله.</div>` : ''}
      ${nocode.length ? `<div class="m" style="color:#8a5a00">قرأت عنوان ${nocode.length} نموذج بدون رقم. مثال: «${esc(nocode[0].title.slice(0, 70))}» [${[...nocode[0].title.slice(0, 40)].filter((c) => !/[\u0600-\u06FFA-Za-z0-9 ]/.test(c)).map((c) => c.charCodeAt(0).toString(16)).join(' ')}]</div>` : ''}
      <div style="max-height:260px;overflow:auto;margin:6px 0">${mine.map((l) => row(l, !l.dup)).join('')}
      ${unread.length ? `<div class="m" style="border-top:1px solid #ddd;margin-top:4px">نماذج لم أقرأ رقمها (اختر منها ما يخصك):</div>${unread.map((l) => row(l, false)).join('')}` : ''}
      <div id="oth" style="display:none;border-top:1px solid #ddd;margin-top:4px">${others.map((l) => row(l, false)).join('')}</div></div>
      <button id="go">افحص المختار</button><button class="s" id="showAll">أظهر باقي النماذج (${others.length})</button><button class="s" id="cancel">رجوع</button>`;
    root.appendChild(box);
    box.querySelector('#showAll').onclick = () => { box.querySelector('#oth').style.display = 'block'; };
    box.querySelector('#cancel').onclick = () => panel('');
    box.querySelector('#go').onclick = () => {
      const chosen = [...box.querySelectorAll('input[type=checkbox]:checked')].map((c) => links.find((l) => l.href === c.dataset.h));
      if (!chosen.length) return window.alert('لم تختر أي نموذج.');
      crawlStart(chosen.map((l) => ({ text: l.code ? `نموذج ${l.code} ${l.text}` : l.text, href: l.href })));
    };
  }

  async function crawlStart(links) {
    if (!window.confirm(`اخترت ${links.length} نموذجاً.\n\nسأفتحها واحداً واحداً، وأضغط «بحث» فقط بالتاريخ الظاهر، وأسجّل الخانات والقوائم.\nلن أضغط «اضافة» أو «حفظ» أو أي زر آخر.\n\nقد يأخذ هذا عدة دقائق. لا تستخدم المنصة في هذا التبويب حتى ينتهي. متابعة؟`)) return;
    await store.set({ crawl: { active: true, links, i: 0, phase: 'open', failed: [] } });
    location.href = links[0].href;
  }

  async function crawlNext() {
    const { crawl } = await store.get('crawl');
    if (!crawl || !crawl.active) return;
    crawl.i++;
    crawl.phase = 'open';
    if (crawl.i >= crawl.links.length) {
      crawl.active = false;
      await store.set({ crawl });
      const { scans = [] } = await store.get('scans');
      panel(`✅ انتهى فحص النماذج المختارة (${crawl.links.length}). ${crawl.failed.length ? `لم تفتح: ${crawl.failed.length}. ` : ''}عدد السجلات: ${scans.length}. اضغط «تنزيل النتائج».`);
      return;
    }
    await store.set({ crawl });
    location.href = crawl.links[crawl.i].href;
  }

  async function crawlStep() {
    const { crawl } = await store.get('crawl');
    if (!crawl || !crawl.active) return false;
    const link = crawl.links[crawl.i];
    const want = new URL(link.href).pathname.toLowerCase();
    panel(`فحص تلقائي ${crawl.i + 1}/${crawl.links.length}: ${esc(link.text)}`);
    if (location.pathname.toLowerCase() !== want) {
      crawl.failed.push(link.text);
      await saveScan({ at: new Date().toISOString(), path: location.pathname, note: `لم يفتح النموذج «${link.text}» (${want})`, kind: 'error' });
      await store.set({ crawl });
      await sleep(800);
      crawlNext();
      return true;
    }
    await sleep(800);
    if (crawl.phase === 'open') {
      await saveScan(scanPage(`${link.text} — قبل البحث`));
      const btn = searchButton();
      if (!btn) { crawl.phase = 'searched'; await store.set({ crawl }); return crawlStep(); }
      crawl.phase = 'searched';
      await store.set({ crawl });
      let unloading = false;
      addEventListener('beforeunload', () => { unloading = true; }, { once: true });
      btn.click();
      for (let t = 0; t < 5000 && !unloading; t += 100) await sleep(100);
      if (unloading) return true;
      return crawlStep();
    }
    if (crawl.phase === 'searched') {
      await saveScan(scanPage(`${link.text} — بعد البحث`));
      crawl.phase = 'explored';
      await store.set({ crawl });
      // قائمة تعيد تحميل الصفحة وفي الصفحة قائمة أخرى = غالباً رئيسية/فرعية
      // القائمة الفرعية قد تكون فارغة قبل اختيار الرئيسية، فنعدّ كل القوائم الظاهرة
      const selects = [...document.querySelectorAll('select')].filter((x) => visible(x));
      const main = selects.find((x) => x.options.length > 1 && /postback|submit/i.test(x.getAttribute('onchange') || '') && x.options.length <= 80);
      if (main && selects.length >= 2 && (main.id || main.name)) {
        const values = [...main.options].map((o) => o.value).filter((v) => v !== '' && v !== '0' && v !== '-1');
        await store.set({ explore: { path: location.pathname, key: main.id || main.name, values, i: 0, thenCrawl: true } });
        exploreStep();
        return true;
      }
      crawlNext();
      return true;
    }
    if (crawl.phase === 'explored') { exploreStep(); return true; }
    return false;
  }

  // تفعيل/إلغاء الفحص من النافذة يظهر/يخفي المربع بدون تحديث الصفحة
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch.scanMode) return;
    if (ch.scanMode.newValue) panel('');
    else if (host) { host.remove(); host = null; }
  });

  (async () => {
    const { scanMode, job } = await store.get(['scanMode', 'job']);
    if (!scanMode || (job && job.active)) return;
    panel();
    if (await crawlStep()) return;
    exploreStep();
  })();
})();
