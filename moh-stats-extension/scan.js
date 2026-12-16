/*
 * وضع الفحص: يقرأ حقول صفحة النموذج وخياراتها ويحفظها لملف، بدون الضغط على أي زر.
 * يعمل فقط في صفحات /HISS/ وفقط إذا فعّلته من النافذة المنبثقة.
 * لا يقرأ كلمات المرور ولا الحقول المخفية (__VIEWSTATE) ولا شريط الترحيب الذي فيه اسمك.
 */
(function () {
  const U = globalThis.MOH_UTIL;
  const store = chrome.storage.local;
  if (!/^\/hiss\//i.test(location.pathname)) return;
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
    return c.outerHTML.replace(/\s+/g, ' ').slice(0, 3000);
  }

  function scanPage(note) {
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
      base.rowHtml = rowHtml(el);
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
      <button id="scan">افحص هذه الصفحة</button><button class="s" id="dl">تنزيل النتائج</button>
      ${selects.length ? `<div class="m" style="margin-top:6px">قائمة رئيسية لها قائمة فرعية؟ اخترها وسأمرّ على كل خياراتها وأسجّل الفرعية:</div>
      <select id="sel">${selects.map((s, i) => `<option value="${i}">${esc(labelFor(s) || s.id || s.name)} (${s.options.length} خيار)</option>`).join('')}</select>
      <button class="s" id="explore">استكشف كل الخيارات</button>` : ''}
      </div>`;
    root.getElementById('scan').onclick = async () => {
      const n = await saveScan(scanPage());
      root.getElementById('msg').innerHTML = `<span class="ok">✅ تم. عدد الصفحات المفحوصة: ${n}</span>`;
    };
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
    if (explore.i >= explore.values.length) { await store.remove('explore'); return panel(`✅ انتهى الاستكشاف (${explore.values.length} خيار). اضغط «تنزيل النتائج».`); }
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
    await saveScan(scanPage(`استكشاف: ${labelFor(s) || explore.key} = ${opt ? clean(opt.text) : v}`));
    explore.i++;
    await store.set({ explore });
    panel(`جارٍ الاستكشاف ${explore.i}/${explore.values.length}…`);
    exploreStep();
  }

  (async () => {
    const { scanMode, job } = await store.get(['scanMode', 'job']);
    if (!scanMode || (job && job.active)) return;
    panel();
    exploreStep();
  })();
})();
