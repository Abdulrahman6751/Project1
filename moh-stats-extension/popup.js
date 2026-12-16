/* النافذة المنبثقة: قراءة الإكسل، اختيار التاريخ، حفظ المهمة، فتح صفحة الدخول */
(function () {
  const C = globalThis.MOH_CONFIG;
  const U = globalThis.MOH_UTIL;
  const $ = (id) => document.getElementById(id);
  const store = chrome.storage.local;
  const today = U.todayISO();

  let parsed = null;   // نتيجة قراءة الإكسل
  let files = []; // [{name, buf}]

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const list = (arr) => `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const currentForm = () => C.forms.find((f) => f.id === $('form').value);

  function describeDate(iso) {
    return `ميلادي ${U.formatGregorian(iso, C.formPage.dateFormat)} — هجري ${U.formatHijri(iso, C.formPage.hijriCalendar)}`;
  }

  async function init() {
    for (const f of C.forms) $('form').add(new Option(f.title, f.id));
    $('date').max = today;
    $('date').value = today;
    $('dateInfo').textContent = describeDate(today);

    const s = await store.get(['username', 'savedPassword', 'lastFormId', 'job']);
    if (s.username) $('username').value = s.username;
    if (s.lastFormId && C.forms.some((f) => f.id === s.lastFormId)) $('form').value = s.lastFormId;
    if (s.savedPassword) { $('savePw').checked = true; $('pwBox').classList.remove('hidden'); $('password').value = s.savedPassword; }
    showJob(s.job);

    if (!globalThis.XLSX) {
      $('fileMsg').innerHTML = '<div class="err">لم أجد مكتبة SheetJS. ضع الملف <b>xlsx.full.min.js</b> داخل مجلد <b>lib</b> في الإضافة ثم أعد تحميلها.</div>';
      $('file').disabled = true;
    }
  }

  function showJob(job) {
    const box = $('jobBox');
    if (!job || !job.active) { box.classList.add('hidden'); return; }
    const day = job.days[job.d];
    box.className = 'warn';
    box.innerHTML = `يوجد عمل جارٍ: اليوم ${job.d + 1}/${job.days.length} (${esc(day ? day.date : '-')})، السجل ${job.r + 1}/${day ? day.records.length : 0}.
      <div class="row" style="margin-top:6px"><button id="stopJob" class="secondary">إيقاف العمل الجاري</button></div>`;
    $('stopJob').onclick = async () => { await store.remove('job'); showJob(null); };
  }

  // تقارير النظام: كل ملف يوم، ويُدمج الكل
  function readReports(form) {
    const out = { mode: 'report', days: [], pii: [], errors: [], info: [], unknownHeaders: [], sheets: [] };
    for (const f of files) {
      const r = MOH_EXCEL.parseWorkbook(f.buf, C, form);
      const tag = (m) => `${f.name}: ${m}`;
      out.pii.push(...r.pii.map(tag));
      out.errors.push(...r.errors.map(tag));
      out.info.push(...r.info.map(tag));
      for (const d of r.days) {
        if (out.days.some((x) => x.date === d.date)) out.errors.push(tag(`يوم ${d.date} مكرر في أكثر من ملف`));
        else out.days.push({ ...d, label: `${d.date} (${f.name})` });
      }
    }
    out.days.sort((a, b) => (a.date < b.date ? -1 : 1));
    return out;
  }

  async function readFile(sheetName) {
    let form = currentForm();
    $('fileMsg').innerHTML = '';
    parsed = null;
    // تعرّف تلقائي على النموذج من محتوى أول ملف
    if (!sheetName && files.length) {
      const wb = XLSX.read(files[0].buf, { type: 'array' });
      const txt = U.norm(XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]));
      const match = C.forms.find((f) => f.report && f.report.detect.every((d) => txt.includes(U.norm(d))));
      if (match && match.id !== form.id) { $('form').value = match.id; form = match; }
    }
    try {
      parsed = MOH_EXCEL.parseWorkbook(files[0].buf, C, form, sheetName);
      if (parsed.mode === 'report') parsed = readReports(form);
      else if (files.length > 1) parsed.errors.push('عدة ملفات مدعومة لتقارير النظام فقط. اختر ملفاً واحداً للجدول البسيط.');
    } catch (e) {
      $('fileMsg').innerHTML = `<div class="err">تعذّرت قراءة الملف: ${esc(e.message)}</div>`;
      updateStart();
      return;
    }

    if (parsed.sheets.length > 1 && parsed.mode !== 'sheetPerDay') {
      $('sheetRow').classList.remove('hidden');
      if (!sheetName) {
        $('sheet').innerHTML = '';
        for (const n of parsed.sheets) $('sheet').add(new Option(n, n));
      }
    } else {
      $('sheetRow').classList.add('hidden');
    }

    let html = '';
    if (parsed.pii.length) html += `<div class="err"><b>الملف فيه بيانات شخصية — لن أستخدمه:</b>${list(parsed.pii)}احذف هذه الأعمدة/القيم واترك الإحصائيات المجمّعة فقط.</div>`;
    if (parsed.errors.length) html += `<div class="err">${list(parsed.errors)}</div>`;
    const recCount = parsed.days.reduce((a, d) => a + d.records.length, 0);
    if (!recCount) html += '<div class="err">لم أجد بيانات. تأكد أن أسماء الأعمدة مثل أسماء الحقول في المنصة (مثلاً: عدد الزيارات، سعودي-ذكر).</div>';
    else {
      const modeText = { singleDay: 'يوم واحد', dateColumn: 'عدة أيام (عمود تاريخ)', sheetPerDay: 'عدة أيام (كل يوم ورقة)', report: `تقرير النظام — ${esc(form.title)}` }[parsed.mode];
      html += `<div class="ok">التنظيم: ${modeText} — ${parsed.days.length} يوم، ${recCount} سجل${form.repeatKey ? ` (سجل لكل «${esc(form.repeatKey)}»)` : ''}.</div>`;
    }
    // فحص مسبق لكل السجلات (مجاميع وصيغة) قبل الدخول للمنصة
    const pre = [];
    for (const d of parsed.days) for (const rec of d.records) {
      const name = form.repeatKey ? rec.values[form.repeatKey] : `صف ${rec.row}`;
      const num = (l) => { const n = U.checkNumber(rec.values[l]); return n.ok ? Number(n.text) : null; };
      for (const f of form.fields) {
        if (f.type !== 'number') continue;
        const v = rec.values[f.label];
        if (v === undefined) continue;
        const n = U.checkNumber(v);
        if (!n.ok) pre.push(`${d.date} — ${name}: «${f.label}» ${n.empty ? 'فارغة' : n.reason}`);
      }
      for (const ch of form.checks || []) {
        const parts = ch.parts.map(num), total = num(ch.total);
        if (parts.includes(null) || total === null) continue;
        const sum = parts.reduce((a, b) => a + b, 0);
        if (sum !== total) pre.push(`${d.date} — ${name}: ${ch.name} (${sum} ≠ ${total})`);
      }
    }
    if (pre.length) html += `<div class="warn"><b>سجلات فيها ملاحظات (لن تُرسل، وتقدر تتخطاها وتدخلها يدوياً):</b>${list(pre.slice(0, 30))}${pre.length > 30 ? `… و${pre.length - 30} أخرى` : ''}</div>`;

    if (parsed.unknownHeaders.length) html += `<div class="warn">أعمدة ليست في config.js (سأحاول مطابقتها باسمها الظاهر في المنصة، وإن لم أجدها يتوقف الإرسال):${list(parsed.unknownHeaders)}</div>`;
    if (parsed.info.length) html += `<div class="muted">${list(parsed.info)}</div>`;
    $('fileMsg').innerHTML = html;

    // التاريخ
    const multi = parsed.mode !== 'singleDay';
    $('singleDate').classList.toggle('hidden', multi);
    $('multiDate').classList.toggle('hidden', !multi);
    if (multi) {
      $('days').innerHTML = '';
      parsed.days.forEach((d, i) => {
        const future = d.date > today;
        const lab = document.createElement('label');
        lab.innerHTML = `<input type="checkbox" data-i="${i}" ${future ? 'disabled' : parsed.mode === 'report' ? 'checked' : ''}>
          <span>${esc(describeDate(d.date))} — ${d.records.length} سجل ${future ? '<b>(مستقبلي — ممنوع)</b>' : ''}</span>`;
        $('days').appendChild(lab);
      });
      $('days').addEventListener('change', updateStart);
    }
    updateStart();
  }

  function selectedDays() {
    if (!parsed) return [];
    if (parsed.mode === 'singleDay') {
      const date = $('date').value;
      if (!date || !parsed.days.length) return [];
      return [{ date, records: parsed.days[0].records }];
    }
    return [...$('days').querySelectorAll('input:checked')].map((cb) => parsed.days[Number(cb.dataset.i)])
      .map((d) => ({ date: d.date, records: d.records }));
  }

  function updateStart() {
    const msgs = [];
    if (!parsed) msgs.push('اختر ملف الإكسل.');
    else if (parsed.pii.length || parsed.errors.length) msgs.push('صحّح الملف أولاً.');
    const days = selectedDays();
    if (parsed && !days.length) msgs.push('اختر يوماً واحداً على الأقل.');
    if (days.some((d) => d.date > today)) msgs.push('لا يُقبل تاريخ مستقبلي.');
    if (!$('username').value.trim()) msgs.push('اكتب اسم المستخدم.');
    $('start').disabled = msgs.length > 0;
    $('startMsg').innerHTML = msgs.length ? `<div class="muted">${list(msgs)}</div>` : '';
  }

  $('form').onchange = () => { store.set({ lastFormId: $('form').value }); if (files.length) readFile(); };
  $('file').onchange = async (e) => {
    files = [];
    for (const f of e.target.files) files.push({ name: f.name, buf: new Uint8Array(await f.arrayBuffer()) });
    if (files.length) readFile();
  };
  $('sheet').onchange = () => readFile($('sheet').value);
  $('date').onchange = () => {
    const v = $('date').value;
    if (v > today) { $('date').value = today; }
    $('dateInfo').textContent = $('date').value ? describeDate($('date').value) : '';
    updateStart();
  };
  $('username').oninput = updateStart;
  $('savePw').onchange = () => $('pwBox').classList.toggle('hidden', !$('savePw').checked);
  $('clear').onclick = async () => { await store.remove('savedPassword'); $('password').value = ''; $('savePw').checked = false; $('pwBox').classList.add('hidden'); };

  $('start').onclick = async () => {
    const days = selectedDays();
    if (!days.length || days.some((d) => d.date > U.todayISO())) return;
    const form = currentForm();
    await store.set({ username: $('username').value.trim(), lastFormId: form.id });
    if ($('savePw').checked && $('password').value) await store.set({ savedPassword: $('password').value });
    else await store.remove('savedPassword');

    const job = {
      active: true,
      formId: form.id,
      days: days.map((d) => ({ date: d.date, records: d.records })),
      d: 0, r: 0,
      phase: 'needDate',
      added: {},        // عدد السجلات التي أضفناها لكل يوم في هذه المهمة
      log: [],
      createdAt: Date.now(),
    };
    await store.set({ job });
    chrome.tabs.create({ url: C.baseUrl + C.pages.login });
    window.close();
  };

  // ===== وضع الفحص =====
  async function scanInit() {
    const { scanMode, scans = [] } = await store.get(['scanMode', 'scans']);
    $('scanMode').checked = !!scanMode;
    $('scanCount').textContent = scans.length ? `${scans.length} صفحة مفحوصة` : '';
  }
  async function showScanInTab() {
    const box = $('scanMsg');
    const say = (cls, t) => { box.innerHTML = `<div class="${cls}">${t}</div>`; };
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !/^https?:\/\/systems\.moh\.gov\.sa\//i.test(tab.url)) {
      return say('err', 'التبويب المفتوح ليس صفحة المنصة. افتح تبويب المنصة (systems.moh.gov.sa) ثم اضغط أيقونة الإضافة من هناك.');
    }
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: 'scanShow' });
      if (r && r.ok) return say('ok', '✅ ظهر المربع الأزرق أسفل يمين الصفحة.');
      return say('err', `هذه الصفحة (${esc(r ? r.path : '')}) ليست من النظام الإحصائي. اضغط «النظام الإحصائي» حتى يصير العنوان فيه /HISS/ ثم جرّب.`);
    } catch (e) {
      return say('err', 'الإضافة لم تُحمَّل في هذه الصفحة بعد. اضغط F5 في صفحة المنصة، ثم افتح الإضافة واضغط هذا الزر مرة ثانية.');
    }
  }
  $('scanShow').onclick = async () => { await store.set({ scanMode: true }); $('scanMode').checked = true; showScanInTab(); };
  $('scanMode').onchange = async () => { await store.set({ scanMode: $('scanMode').checked }); if ($('scanMode').checked) showScanInTab(); };
  $('scanDl').onclick = async () => {
    const { scans = [] } = await store.get('scans');
    if (!scans.length) { $('scanCount').textContent = 'لا توجد نتائج بعد'; return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(scans, null, 1)], { type: 'application/json' }));
    a.download = `moh-scan-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  $('scanClear').onclick = async () => { await store.remove(['scans', 'explore', 'crawl']); scanInit(); };
  scanInit();

  init();
})();
