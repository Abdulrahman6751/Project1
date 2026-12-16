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
    const selects = [...document.querySelectorAll('select')].filter((el) => visible(el) && !isPrivate(el)).map((el) => ({
      id: el.id || '', name: el.name || '', label: labelFor(el), selected: el.value,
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
    if (s.value !== v) {
      let unloading = false;
      addEventListener('beforeunload', () => { unloading = true; }, { once: true });
      s.value = v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      for (let t = 0; t < 3000 && !unloading; t += 100) await sleep(100);
      if (unloading) return; // الصفحة الجديدة تكمل
    }
    await sleep(500);
    const opt = [...s.options].find((o) => o.value === v);
    await saveScan(scanSelects(`استكشاف: ${labelFor(s) || explore.key} = ${opt ? clean(opt.text) : v}`));
    explore.i++;
    await store.set({ explore });
    panel(`جارٍ الاستكشاف ${explore.i}/${explore.values.length}…`);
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

  // كلمات النماذج التي أرسل المستخدم تقاريرها (تخمين أولي يراجعه المستخدم بنفسه)
  const MY_FORMS = ['طوارى', 'طوارئ', 'اشعه', 'مختبر', 'تاهيل', 'علاج طبيعي', 'نفسي', 'اجتماعي', 'صيدل', 'وجبات', 'تغذيه', 'تنويم', 'اسره', 'حركه', 'عيادات'];
  const NOT_MINE = ['اسنان'];
  function pickForms() {
    const links = menuForms();
    if (!links.length) return panel('⛔ لم أجد روابط النماذج في القائمة. افتح الصفحة الرئيسية للنظام الإحصائي وأعد المحاولة.');
    const keys = MY_FORMS.map(U.norm), bad = NOT_MINE.map(U.norm);
    const mine = (t) => { const n = U.norm(t); return keys.some((k) => n.includes(k)) && !bad.some((k) => n.includes(k)); };
    panel('');
    const box = document.createElement('div');
    box.className = 'b';
    box.style.marginTop = '6px';
    box.innerHTML = `<b>اختر النماذج المراد فحصها</b> <span class="m">(علّمت مبدئياً ما يشبه ملفاتك — راجعها)</span>
      <div style="max-height:260px;overflow:auto;margin:6px 0">${links.map((l, i) => `<label style="display:block"><input type="checkbox" data-i="${i}" ${mine(l.text) ? 'checked' : ''}> ${esc(l.text)}</label>`).join('')}</div>
      <button id="go">افحص المختار</button><button class="s" id="all">تحديد الكل</button><button class="s" id="none">إلغاء الكل</button><button class="s" id="cancel">رجوع</button>`;
    root.appendChild(box);
    const boxes = () => [...box.querySelectorAll('input[type=checkbox]')];
    box.querySelector('#all').onclick = () => boxes().forEach((c) => { c.checked = true; });
    box.querySelector('#none').onclick = () => boxes().forEach((c) => { c.checked = false; });
    box.querySelector('#cancel').onclick = () => panel('');
    box.querySelector('#go').onclick = () => {
      const chosen = boxes().filter((c) => c.checked).map((c) => links[Number(c.dataset.i)]);
      if (!chosen.length) return window.alert('لم تختر أي نموذج.');
      crawlStart(chosen);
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
