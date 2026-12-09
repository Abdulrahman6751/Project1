/* واجهة محلل المرضى غير السعوديين — كل المعالجة محلية في المتصفح */
(function () {
  'use strict';
  const E = window.PatientEngine;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const k in attrs) {
      if (k === 'class') n.className = attrs[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== undefined && attrs[k] !== null && attrs[k] !== false) n.setAttribute(k, attrs[k]);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : String(c));
    return n;
  };
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');
  const t = (s) => (window.I18N ? window.I18N.t(s) : s); // translate UI text drawn outside the DOM (charts, alerts)
  const ui = () => window.UIShell; // navigation / theme shell (js/shell.js)
  const icon = (id, cls = '') => { const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', ('i ' + cls).trim()); const u = document.createElementNS(NS, 'use'); u.setAttribute('href', '#' + id); svg.append(u); return svg; };
  const keep = (node) => { node.setAttribute('data-keep', ''); return node; }; // file data: never translated

  const state = { book: null, fileName: '', res: null, natOverrides: {}, mappingOverrides: {}, charts: {}, tab: 'patients' };

  /* ------------------------------ upload ------------------------------ */
  const drop = $('#drop'), fileInput = $('#file'), statusEl = $('#status');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
  fileInput.addEventListener('change', () => { if (fileInput.files[0]) loadFile(fileInput.files[0]); });
  $('#optId').addEventListener('change', () => { if (state.book) run(); });
  const newFile = () => { $('#results').hidden = true; fileInput.value = ''; statusEl.textContent = ''; if (ui()) ui().go('upload'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  $('#btnNew').addEventListener('click', newFile);
  $('#btnNew2').addEventListener('click', newFile);
  $('#btnReport').addEventListener('click', downloadReport);
  $('#btnReport2').addEventListener('click', downloadReport);
  document.addEventListener('ui:redraw', () => { if (state.res) renderCharts(); }); // theme or language changed
  $('#dlgClose').addEventListener('click', () => $('#dlg').close());

  function setStatus(msg, err) { statusEl.textContent = msg; statusEl.classList.toggle('err', !!err); }

  function loadFile(file) {
    setStatus(`جارٍ قراءة «${file.name}» ...`);
    const reader = new FileReader();
    reader.onerror = () => setStatus('تعذرت قراءة الملف.', true);
    reader.onload = () => {
      setTimeout(() => {
        try {
          const wb = XLSX.read(new Uint8Array(reader.result), { type: 'array', cellDates: true });
          state.book = E.readWorkbook(XLSX, wb);
          state.fileName = file.name;
          state.natOverrides = {}; state.mappingOverrides = {};
          resetAi();
          run();
          setStatus(`تم تحليل «${file.name}» بنجاح.`);
          if (ui()) ui().go('dash');
          window.scrollTo({ top: 0 });
        } catch (err) {
          console.error(err);
          setStatus('تعذر تحليل الملف: ' + (err && err.message ? err.message : err), true);
        }
      }, 30);
    };
    reader.readAsArrayBuffer(file);
  }

  function run() {
    state.res = E.analyze(state.book, { natOverrides: state.natOverrides, mappingOverrides: state.mappingOverrides, useIdFallback: $('#optId').checked });
    $('#results').hidden = false;
    renderRecon(); renderWarnings(); renderKpis(); renderCharts(); renderTabs();
    document.dispatchEvent(new CustomEvent('ui:analysis', { detail: { fileName: state.fileName, stats: state.res.stats } }));
  }

  /* ------------------------------ summary ----------------------------- */
  function renderRecon() {
    const s = state.res.stats;
    const part = (n, cls) => el('span', { class: cls, style: `flex:${n} 1 0`, title: fmtN(n) });
    const box = $('#recon'); box.replaceChildren(
      el('div', { class: 'hero-main' },
        el('span', { class: 'hero-badge' }, icon('i-check', 'sm'), el('span', {}, 'الملف: '), keep(el('bdi', {}, state.fileName))),
        el('h2', { class: 'hero-title' }, `${fmtN(s.patients)} مريضاً غير سعودي في ${fmtN(s.visits)} زيارة`),
        el('p', { class: 'hero-sub' }, `تمت مراجعة كل السجلات في جميع أوراق العمل (${fmtN(s.sheets)}) دون استثناء. كل رقم في هذه اللوحة قابل للتتبع حتى الصف الأصلي في ملف Excel.`),
        el('div', { class: 'hero-actions' },
          el('button', { class: 'btn on-dark', type: 'button', onclick: () => ui() && ui().go('data') }, icon('i-users', 'sm'), 'عرض قاعدة المرضى'),
          el('button', { class: 'btn ghost-dark', type: 'button', onclick: downloadReport }, icon('i-download', 'sm'), 'تحميل تقرير Excel الكامل'))),
      el('div', { class: 'recon-box' },
        el('div', { class: 'recon-top' }, el('span', { class: 'big' }, fmtN(s.totalRows)), el('span', { class: 'lbl' }, 'السجلات التي تمت مراجعتها'),
          el('span', { class: 'recon-pill ' + (s.reconciled ? 'ok' : 'bad') }, s.reconciled ? '✔ المجموع مطابق لعدد السجلات' : '✖ المجموع غير مطابق')),
        el('div', { class: 'ribbon', 'aria-hidden': 'true' }, part(s.nonSaudiRows, 'c-non'), part(s.saudiRows, 'c-sa'), part(s.unknownNatRows, 'c-un')),
        el('div', { class: 'leg' },
          el('div', {}, el('i', { class: 'c-non' }), 'غير سعودي (مستخرج): ', el('b', {}, fmtN(s.nonSaudiRows))),
          el('div', {}, el('i', { class: 'c-sa' }), 'سعودي (مستبعد): ', el('b', {}, fmtN(s.saudiRows))),
          el('div', {}, el('i', { class: 'c-un' }), 'جنسية غير محددة: ', el('b', {}, fmtN(s.unknownNatRows)))),
        el('div', { class: 'recon-foot' },
          el('span', {}, 'أوراق العمل: ', fmtN(s.sheets)),
          el('span', {}, `(تم تخطي ${fmtN(s.emptyRows)} صف فارغ و ${fmtN(s.repeatedHeaderRows)} صف عناوين مكرر)`))),
    );
  }

  function renderWarnings() {
    const w = $('#warnings'); w.replaceChildren();
    const res = state.res;
    const items = [...res.warnings];
    if (res.stats.unknownNatRows) items.push(`${fmtN(res.stats.unknownNatRows)} سجل بجنسية فارغة أو غامضة لم يُدرج ضمن النتائج — راجعها في تبويب «جنسية غير محددة» أو صنّف قيمها في «مراجعة قيم الجنسية».`);
    res.sheetReports.filter((r) => r.note).forEach((r) => items.push(`الورقة «${r.name}»: ${r.note}`));
    if (items.length) w.append(el('div', { class: 'warn' }, el('strong', {}, icon('i-alert', 'sm'), 'تنبيهات للتدقيق:'), el('ul', {}, items.map((t) => el('li', {}, t)))));
  }

  function kpi(label, value, detail, small, ic) {
    return el('div', { class: 'kpi' }, ic ? el('span', { class: 'kpi-ic' + (ic === 'i-alert' ? ' alert' : '') }, icon(ic)) : null, small ? keep(el('div', { class: 'v sm' }, value)) : el('div', { class: 'v' }, value), el('div', { class: 'l' }, label), detail ? el('div', { class: 'd' }, detail) : null);
  }
  function renderKpis() {
    const s = state.res.stats;
    const pct = (a) => (s.patients ? Math.round((a / s.patients) * 100) + '%' : '');
    $('#kpis').replaceChildren(
      kpi('إجمالي المرضى غير السعوديين', fmtN(s.patients), 'بدون تكرار (حسب رقم الملف الطبي)', false, 'i-users'),
      kpi('إجمالي الزيارات', fmtN(s.visits), null, false, 'i-cal'),
      kpi('عدد الجنسيات', fmtN(s.nationalityCount), null, false, 'i-globe'),
      kpi('مرضى لديهم تأمين', fmtN(s.insuredPatients), pct(s.insuredPatients), false, 'i-shield'),
      kpi('مرضى بدون تأمين', fmtN(s.uninsuredPatients), `${pct(s.uninsuredPatients)} — نقدي ${fmtN(s.cashPatients)}، بلا بيانات ${fmtN(s.missingInsPatients)}`, false, 'i-id'),
      kpi('أكثر شركة تأمين استقبالاً', s.topInsurer ? s.topInsurer.name : '—', s.topInsurer ? `${fmtN(s.topInsurer.patients)} مريض / ${fmtN(s.topInsurer.visits)} زيارة` : '', true, 'i-layers'),
      kpi('أكثر قسم استقبالاً', s.topDept ? s.topDept.name : '—', s.topDept ? `${fmtN(s.topDept.patients)} مريض / ${fmtN(s.topDept.visits)} زيارة` : '', true, 'i-hosp'),
      kpi('مرضى ببيانات ناقصة', fmtN(s.incompletePatients), `منهم ${fmtN(s.incompleteInsPatients)} ببيانات تأمين ناقصة`, false, 'i-alert'),
    );
  }

  /* ------------------------------ charts ------------------------------ */
  function barChart(id, items, onClick) {
    if (state.charts[id]) state.charts[id].destroy();
    const TOP = 15;
    let data = items.slice(0, TOP);
    if (items.length > TOP) {
      const rest = items.slice(TOP);
      data = [...data, { label: `${t('أخرى')} (${rest.length})`, value: rest.reduce((a, b) => a + b.value, 0), other: true }];
    }
    const ctx = document.getElementById(id);
    const css = getComputedStyle(document.documentElement);
    const cv = (n) => css.getPropertyValue(n).trim();
    const rtl = document.documentElement.dir !== 'ltr';
    ctx.parentElement.style.height = Math.max(160, data.length * 26 + 40) + 'px';
    state.charts[id] = new Chart(ctx, {
      type: 'bar',
      data: { labels: data.map((d) => d.label), datasets: [{ data: data.map((d) => d.value), backgroundColor: cv('--chart-bar'), hoverBackgroundColor: cv('--chart-bar-hover'), borderRadius: 4, borderSkipped: 'start', barThickness: 16 }] },
      options: {
        indexAxis: 'y', maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { rtl, callbacks: { label: (c) => ` ${fmtN(c.parsed.x)} ${t('مريض')}` } } },
        scales: {
          x: { beginAtZero: true, ticks: { precision: 0, color: cv('--ink-3'), font: { family: cv('--font') } }, grid: { color: cv('--chart-grid') }, border: { display: false }, reverse: rtl },
          y: { position: rtl ? 'right' : 'left', ticks: { color: cv('--ink'), font: { size: 12, family: cv('--font') } }, grid: { display: false }, border: { display: false } },
        },
        onClick: (e, els) => { if (els.length && onClick && !data[els[0].index].other) onClick(data[els[0].index]); },
        onHover: (e, els) => { e.native.target.style.cursor = els.length && onClick ? 'pointer' : 'default'; },
      },
    });
  }
  function renderCharts() {
    const r = state.res;
    barChart('chNat', r.nationalities.map((n) => ({ label: n.name, value: n.patients })), (d) => jumpTo('patients', { 'الجنسية': d.label }));
    barChart('chIns', r.insurance.map((e) => ({ label: e.name, value: e.patientCount })), (d) => jumpTo('patients', { 'شركة التأمين': d.label }));
    barChart('chDept', r.departments.map((d) => ({ label: d.name, value: d.patientCount })), (d) => jumpTo('patients', { 'القسم': d.label }));
    barChart('chCat', r.categories.map((c) => ({ label: c.name, value: c.patientCount })), (d) => jumpTo('patients', { 'فئة القسم': d.label }));
  }
  function jumpTo(tab, filters) {
    state.tab = tab; state.pendingFilters = filters; renderTabs();
    if (ui()) ui().go('data');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ------------------------------ table ------------------------------- */
  function displayVal(v) {
    if (v === null || v === undefined || v === '') return '';
    if (v instanceof Date) return E.fmtDate(v);
    return String(v);
  }

  /**
   * Generic sortable / searchable / filterable table with Excel export of the current view.
   * cfg: {desc, columns:[{label,get,comp,num,id}], rows, filters:[{label,get}], rowClass, onRowClick, exportName}
   */
  function dataTable(container, cfg) {
    const st = { q: '', f: {}, sort: null, dir: 1, page: 0, size: 50 };
    if (state.pendingFilters) { Object.assign(st.f, state.pendingFilters); state.pendingFilters = null; }
    const searchCache = new WeakMap();
    const rowText = (r) => {
      if (typeof r !== 'object') return '';
      let t = searchCache.get(r);
      if (t === undefined) { t = E.normText(cfg.columns.map((c) => displayVal(c.get(r))).join(' ')); searchCache.set(r, t); }
      return t;
    };
    const filterVals = (flt, r) => { const v = flt.get(r); return Array.isArray(v) ? v : [v]; };

    const search = el('input', { type: 'search', placeholder: 'بحث في جميع الأعمدة (اسم، رقم ملف، هوية، جوال ...)', 'aria-label': 'بحث' });
    search.addEventListener('input', () => { st.q = E.normText(search.value); st.page = 0; draw(); });
    const selects = (cfg.filters || []).map((flt) => {
      const counts = new Map();
      cfg.rows.forEach((r) => filterVals(flt, r).forEach((v) => counts.set(v || '(فارغ)', (counts.get(v || '(فارغ)') || 0) + 1)));
      const opts = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const sel = el('select', { 'aria-label': flt.label }, el('option', { value: '' }, `${flt.label}: الكل`), opts.map(([v, n]) => keep(el('option', { value: v }, `${v} (${fmtN(n)})`))));
      if (st.f[flt.label]) { if (!counts.has(st.f[flt.label])) sel.append(keep(el('option', { value: st.f[flt.label] }, st.f[flt.label]))); sel.value = st.f[flt.label]; }
      sel.addEventListener('change', () => { st.f[flt.label] = sel.value; st.page = 0; draw(); });
      return sel;
    });
    const info = el('span', { class: 'info' });
    const btnExp = el('button', { class: 'btn small', onclick: () => exportView() }, icon('i-download', 'sm'), 'تصدير العرض الحالي إلى Excel');
    const tbar = el('div', { class: 'tbar' }, search, selects, btnExp, info);
    const thead = el('thead'), tbody = el('tbody');
    const table = el('table', { class: 'dt' }, thead, tbody);
    const pager = el('div', { class: 'pager' });
    container.replaceChildren(...(cfg.desc ? [el('p', { class: 'tdesc' }, cfg.desc)] : []), tbar, el('div', { class: 'tscroll' }, table), pager);

    const headRow = el('tr', {}, el('th', {}, 'م'), cfg.columns.map((c, i) => el('th', { class: c.comp ? 'comp' : '', onclick: () => { if (st.sort === i) st.dir = -st.dir; else { st.sort = i; st.dir = 1; } draw(); }, title: 'اضغط للترتيب' }, c.label, el('span', { class: 'arr', 'data-i': i }, ''))));
    thead.append(headRow);

    function filtered() {
      let rows = cfg.rows;
      for (const flt of cfg.filters || []) {
        const want = st.f[flt.label];
        if (want) rows = rows.filter((r) => filterVals(flt, r).map((v) => v || '(فارغ)').includes(want));
      }
      if (st.q) rows = rows.filter((r) => rowText(r).includes(st.q));
      if (st.sort !== null) {
        const c = cfg.columns[st.sort];
        const key = (r) => { const v = c.get(r); return v instanceof Date ? v.getTime() : v; };
        rows = [...rows].sort((a, b) => {
          const x = key(a), y = key(b);
          const ex = x === '' || x === null || x === undefined, ey = y === '' || y === null || y === undefined;
          if (ex || ey) return ex === ey ? 0 : ex ? 1 : -1;
          if (typeof x === 'number' && typeof y === 'number') return (x - y) * st.dir;
          return String(x).localeCompare(String(y), 'ar', { numeric: true }) * st.dir;
        });
      }
      return rows;
    }
    function draw() {
      const rows = filtered();
      const pages = Math.max(1, Math.ceil(rows.length / st.size));
      if (st.page >= pages) st.page = pages - 1;
      const slice = rows.slice(st.page * st.size, (st.page + 1) * st.size);
      headRow.querySelectorAll('.arr').forEach((a) => { a.textContent = +a.dataset.i === st.sort ? (st.dir > 0 ? ' ▲' : ' ▼') : ''; });
      tbody.replaceChildren(...slice.map((r, i) => {
        const tr = el('tr', { class: [(cfg.rowClass && cfg.rowClass(r)) || '', cfg.onRowClick ? 'click' : ''].join(' ').trim() });
        if (cfg.onRowClick) { tr.addEventListener('click', () => cfg.onRowClick(r)); tr.title = 'اضغط لعرض كل التفاصيل والزيارات'; }
        tr.append(el('td', { class: 'num' }, st.page * st.size + i + 1));
        for (const c of cfg.columns) {
          const tv = displayVal(c.get(r));
          tr.append(tv === '' ? el('td', { class: 'empty-cell' }, '—') : keep(el('td', { class: c.num ? 'num' : '' }, tv)));
        }
        return tr;
      }));
      if (!slice.length) tbody.append(el('tr', {}, el('td', { colspan: cfg.columns.length + 1, class: 'empty-cell' }, 'لا توجد نتائج')));
      info.textContent = `${fmtN(rows.length)} من ${fmtN(cfg.rows.length)}`;
      const sizeSel = el('select', { 'aria-label': 'عدد الصفوف' }, [25, 50, 100, 250, 1000].map((n) => el('option', { value: n, selected: n === st.size ? 'selected' : null }, `${n} صف`)));
      sizeSel.addEventListener('change', () => { st.size = +sizeSel.value; st.page = 0; draw(); });
      pager.replaceChildren(
        el('button', { class: 'btn small', disabled: st.page === 0 ? 'disabled' : null, onclick: () => { st.page--; draw(); } }, '‹ السابق'),
        el('span', { class: 'muted' }, `صفحة ${fmtN(st.page + 1)} من ${fmtN(pages)}`),
        el('button', { class: 'btn small', disabled: st.page >= pages - 1 ? 'disabled' : null, onclick: () => { st.page++; draw(); } }, 'التالي ›'),
        sizeSel,
      );
    }
    function exportView() {
      const rows = filtered();
      const aoa = [['م', ...cfg.columns.map((c) => c.label)], ...rows.map((r, i) => [i + 1, ...cfg.columns.map((c) => { const v = c.get(r); return v === null || v === undefined ? '' : c.id ? String(v) : v; })])];
      const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: cfg.columns.length } }) };
      ws['!cols'] = aoa[0].map((h) => ({ wch: Math.min(Math.max(String(h).length + 4, 10), 40) }));
      for (let c = 0; c <= cfg.columns.length; c++) { const a = XLSX.utils.encode_cell({ r: 0, c }); if (ws[a]) ws[a].s = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '1F5FAD' } } }; }
      const wb = XLSX.utils.book_new(); wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(wb, ws, (cfg.exportName || 'بيانات').slice(0, 31));
      XLSX.writeFile(wb, `${cfg.exportName || 'بيانات'} - ${baseName()}.xlsx`, { cellDates: true });
    }
    draw();
  }

  /* ------------------------------ tabs -------------------------------- */
  function patientFilters() {
    return [
      { label: 'الجنسية', get: (p) => p.nationalities },
      { label: 'شركة التأمين', get: (p) => p.insurers },
      { label: 'وضع التأمين', get: (p) => E.insStateLabel(p) },
      { label: 'القسم', get: (p) => p.depts },
      { label: 'فئة القسم', get: (p) => p.deptCats },
    ];
  }
  const TABS = [
    { id: 'patients', label: 'جميع المرضى غير السعوديين', count: (r) => r.patients.length, render: (box, r) => dataTable(box, {
      desc: 'كل مريض في صف مستقل مع جميع أعمدته الأصلية. إذا اختلفت قيمة عمود بين زيارات المريض تظهر كل القيم مفصولة بـ « | » (بدءاً بالأحدث). اضغط على أي مريض لعرض زياراته كاملة. الصفوف الملونة عليها ملاحظات تدقيق.',
      columns: E.patientColumnSpec(r, E.patientQualityCols()), rows: r.patients, filters: patientFilters(), rowClass: (p) => (p.flags.length ? 'flag' : ''), onRowClick: showPatient, exportName: 'المرضى غير السعوديين' }) },
    { id: 'visits', label: 'تفاصيل الزيارات', count: (r) => r.visits.length, render: (box, r) => dataTable(box, {
      desc: 'كل زيارة لمريض غير سعودي كما وردت في الملف الأصلي، مع اسم الورقة ورقم الصف للمطابقة.',
      columns: E.visitColumnSpec(r), rows: r.visits, exportName: 'تفاصيل الزيارات',
      filters: [{ label: 'الجنسية', get: (v) => v.nat.canon }, { label: 'شركة التأمين', get: (v) => v.insName }, { label: 'القسم', get: (v) => v.dept }, { label: 'الورقة', get: (v) => v.sheet }],
      onRowClick: (v) => showPatient(r.patientMap.get(v.patientKey)) }) },
    { id: 'insurance', label: 'حسب شركة التأمين', count: (r) => r.insurance.filter((e) => e.kind === 'insured').length, render: (box, r) => dataTable(box, {
      desc: 'تم توحيد اختلاف كتابة أسماء الشركات (مثل: بوبا / BUPA / Bupa Arabia). عمود «الصيغ الأصلية» يوضح ما تم دمجه للتحقق. اضغط على شركة لعرض مرضاها.',
      columns: [
        { label: 'شركة التأمين', get: (e) => e.name }, { label: 'النوع', get: (e) => E.insKindLabel(e.kind) },
        { label: 'عدد المرضى', get: (e) => e.patientCount, num: true }, { label: 'عدد الزيارات', get: (e) => e.visits, num: true },
        { label: 'الأقسام', get: (e) => [...e.depts.entries()].map(([d, n]) => `${d} (${n})`).join('، ') },
        { label: 'الجنسيات', get: (e) => [...e.nats.entries()].map(([d, n]) => `${d} (${n})`).join('، ') },
        { label: 'الصيغ الأصلية في الملف', get: (e) => [...e.spellings.keys()].join(' | ') },
        { label: 'أسماء المرضى', get: (e) => e.patientNames.join('، ') },
      ], rows: r.insurance, exportName: 'حسب شركة التأمين', onRowClick: (e) => jumpTo('patients', { 'شركة التأمين': e.name }) }) },
    { id: 'depts', label: 'حسب القسم', count: (r) => r.departments.length, render: (box, r) => dataTable(box, {
      desc: 'الأقسام كما وردت فعلياً في الملف (أو العيادة عند غياب القسم)، مع فئة عامة مساعدة. اضغط على قسم لعرض مرضاه.',
      columns: [
        { label: 'القسم / العيادة', get: (d) => d.name }, { label: 'الفئة العامة', get: (d) => d.cat },
        { label: 'عدد المرضى', get: (d) => d.patientCount, num: true }, { label: 'عدد الزيارات', get: (d) => d.visits, num: true },
        { label: 'شركات التأمين', get: (d) => [...d.insurers.entries()].map(([n, c]) => `${n} (${c})`).join('، ') },
        { label: 'الصيغ الأصلية', get: (d) => [...d.spellings.keys()].join(' | ') },
      ], rows: r.departments, filters: [{ label: 'الفئة العامة', get: (d) => d.cat }], exportName: 'حسب القسم', onRowClick: (d) => jumpTo('patients', { 'القسم': d.name }) }) },
    { id: 'noins', label: 'بدون تأمين', count: (r) => r.patients.filter((p) => !p.hasInsurance).length, render: (box, r) => dataTable(box, {
      desc: 'المرضى الذين لا توجد لهم أي زيارة بشركة تأمين: إما مسجلون نقدي/كاش أو خانة التأمين فارغة.',
      columns: E.patientColumnSpec(r, [{ label: 'القيمة الأصلية في خانة التأمين', comp: true, get: (p) => [...new Set(p.visits.map((v) => v.insRaw).filter(Boolean))].join('، ') || '(فارغ)' }]),
      rows: r.patients.filter((p) => !p.hasInsurance), filters: patientFilters().filter((f) => f.label !== 'شركة التأمين'), onRowClick: showPatient, exportName: 'بدون تأمين' }) },
    { id: 'incomplete', label: 'بيانات ناقصة', count: (r) => r.patients.filter((p) => p.missing.length || p.insMissing.length || p.flags.length).length, render: (box, r) => {
      const rows = r.patients.filter((p) => p.missing.length || p.insMissing.length || p.flags.length);
      dataTable(box, {
        desc: 'المرضى الذين لديهم حقول فارغة (فقط للأعمدة الموجودة في ورقتهم)، أو بيانات تأمين ناقصة (بوليصة/فئة/حالة)، أو تعارضات مثل نفس رقم الملف بأسماء مختلفة.',
        columns: [...E.patientQualityCols(), ...E.patientColumnSpec(r)], rows, onRowClick: showPatient, rowClass: (p) => (p.flags.length ? 'flag' : ''), exportName: 'بيانات ناقصة',
        filters: [
          { label: 'الحقل الناقص', get: (p) => [...p.missing, ...p.insMissing.map((x) => 'تأمين: ' + x)] },
          { label: 'شركة التأمين', get: (p) => p.insurers },
          { label: 'ملاحظات', get: (p) => (p.flags.length ? 'عليه ملاحظات' : 'بدون ملاحظات') },
        ] });
    } },
    { id: 'unknown', label: 'جنسية غير محددة', count: (r) => r.unknownRows.length, render: (box, r) => dataTable(box, {
      desc: 'سجلات لم تُدرج ضمن غير السعوديين لأن الجنسية فارغة أو غامضة (مثل «مواطن»). لا نخمّن الجنسية — صنّف القيم يدوياً من تبويب «مراجعة قيم الجنسية» إن رغبت.',
      columns: E.unknownColumnSpec(r), rows: r.unknownRows, exportName: 'جنسية غير محددة',
      filters: [{ label: 'السبب', get: (v) => v.nat.reason }, { label: 'الورقة', get: (v) => v.sheet }] }) },
    { id: 'natreview', label: 'مراجعة قيم الجنسية', count: (r) => r.natReview.length, render: renderNatReview },
    { id: 'mapping', label: 'خريطة الأعمدة', count: () => null, render: renderMapping },
  ];

  function renderTabs() {
    const r = state.res;
    const tabs = $('#tabs');
    tabs.replaceChildren(...TABS.map((t) => {
      const c = t.count(r);
      return el('button', { role: 'tab', 'aria-selected': String(t.id === state.tab), onclick: () => { state.tab = t.id; renderTabs(); } }, t.label, c === null ? null : el('span', { class: 'count' }, `(${fmtN(c)})`));
    }));
    const t = TABS.find((x) => x.id === state.tab) || TABS[0];
    t.render($('#tabBody'), r);
  }

  function renderNatReview(box, r) {
    const sel = {};
    const rows = r.natReview.map((n) => {
      const s = el('select', { 'aria-label': 'تصنيف: ' + n.sample },
        el('option', { value: 'saudi' }, 'سعودي'), el('option', { value: 'nonsaudi' }, 'غير سعودي'), el('option', { value: 'unknown' }, 'غير محدد'));
      s.value = n.effective; sel[n.norm] = { s, auto: n.auto };
      return el('tr', {},
        keep(el('td', {}, n.sample)), keep(el('td', {}, n.spellings.join(' | '))), el('td', { class: 'num' }, fmtN(n.count)),
        el('td', {}, el('span', { class: 'pill ' + n.auto }, E.catLabel(n.auto))), el('td', {}, s), keep(el('td', {}, n.canon || '—')), el('td', { class: 'muted' }, n.reason));
    });
    const apply = () => {
      const ov = {};
      for (const k in sel) if (sel[k].s.value !== sel[k].auto) ov[k] = sel[k].s.value;
      state.natOverrides = ov; state.tab = 'natreview'; run();
    };
    box.replaceChildren(
      el('p', { class: 'tdesc' }, 'جميع القيم المختلفة الموجودة في أعمدة الجنسية وتصنيفها. إذا وجدت قيمة صُنفت خطأ غيّر تصنيفها ثم اضغط «إعادة التحليل». (القيم غير الموجودة في قاموس التوحيد تُعامل كجنسية غير سعودية وتُعرض كما هي — راجعها هنا.)'),
      el('div', { class: 'tbar' }, el('button', { class: 'btn primary', onclick: apply }, 'إعادة التحليل بالتصنيف المعدّل'), el('button', { class: 'btn', onclick: () => { state.natOverrides = {}; run(); } }, 'استعادة التصنيف التلقائي')),
      el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
        el('thead', {}, el('tr', {}, ['القيمة', 'كل الصيغ', 'عدد السجلات', 'التصنيف التلقائي', 'التصنيف المعتمد', 'الجنسية الموحدة', 'السبب'].map((h) => el('th', {}, h)))),
        el('tbody', {}, rows))),
    );
  }

  function renderMapping(box, r) {
    const allHeaders = [...new Set(state.book.sheets.flatMap((s) => s.headers))];
    const sels = {};
    const fieldRows = E.FIELDS.map((f) => {
      const s = el('select', { 'aria-label': f.label }, el('option', { value: '' }, '(تلقائي)'), el('option', { value: '__none__' }, '(تجاهل — لا يوجد)'), allHeaders.map((h) => keep(el('option', { value: h }, h))));
      s.value = state.mappingOverrides[f.key] || '';
      sels[f.key] = s;
      const detected = r.sheetReports.map((sr) => sr.mapping[f.key] ? `${sr.name}: ${sr.mapping[f.key]}` : null).filter(Boolean).join(' ، ');
      return el('tr', {}, el('td', {}, el('strong', {}, f.label)), detected ? keep(el('td', {}, detected)) : el('td', {}, el('span', { class: 'empty-cell' }, 'لم يُكتشف')), el('td', {}, s));
    });
    const apply = () => { const ov = {}; for (const k in sels) if (sels[k].value) ov[k] = sels[k].value; state.mappingOverrides = ov; state.tab = 'mapping'; run(); };
    box.replaceChildren(
      el('p', { class: 'tdesc' }, 'الأعمدة التي تعرّف عليها البرنامج في كل ورقة. إذا كان أحد الأعمدة مكتشفاً بشكل خاطئ أو غير مكتشف، اختره يدوياً ثم اضغط «تطبيق». جميع الأعمدة الأصلية تُعرض في النتائج دائماً بغض النظر عن هذا الربط.'),
      el('div', { class: 'tscroll' }, el('table', { class: 'dt' }, el('thead', {}, el('tr', {}, ['الحقل', 'العمود المكتشف (حسب الورقة)', 'تحديد يدوي'].map((h) => el('th', {}, h)))), el('tbody', {}, fieldRows))),
      el('div', { class: 'tbar', style: 'margin-top:10px' }, el('button', { class: 'btn primary', onclick: apply }, 'تطبيق وإعادة التحليل')),
      el('h3', {}, 'أوراق العمل'),
      el('div', { class: 'tscroll' }, el('table', { class: 'dt' },
        el('thead', {}, el('tr', {}, ['الورقة', 'صف العناوين', 'السجلات', 'سعودي', 'غير سعودي', 'غير محدد', 'صفوف فارغة', 'ملاحظة'].map((h) => el('th', {}, h)))),
        el('tbody', {}, r.sheetReports.map((sr) => el('tr', {}, el('td', {}, keep(el('bdi', {}, sr.name)), sr.hidden ? ' (مخفية)' : ''), el('td', { class: 'num' }, sr.headerRow ?? '—'), el('td', { class: 'num' }, fmtN(sr.dataRows)), el('td', { class: 'num' }, fmtN(sr.saudi)), el('td', { class: 'num' }, fmtN(sr.nonSaudi)), el('td', { class: 'num' }, fmtN(sr.unknown)), el('td', { class: 'num' }, fmtN(sr.empty)), el('td', {}, sr.note || '')))))),
    );
  }

  /* ------------------------------ patient dialog ---------------------- */
  function showPatient(p) {
    if (!p) return;
    const r = state.res;
    $('#dlgTitle').replaceChildren(p.name ? keep(el('bdi', {}, p.name)) : '(بدون اسم)', ' — ', keep(el('bdi', {}, p.mrn || p.idNumber || '')), ` — ${fmtN(p.visitCount)} زيارة`);
    const kv = E.patientColumnSpec(r, E.patientQualityCols()).map((c) => {
      const v = displayVal(c.get(p));
      return el('div', {}, el('span', {}, c.label), v === '' ? el('em', { class: 'empty-cell' }, 'فارغ') : keep(el('bdi', {}, v)));
    });
    const vbox = el('div');
    $('#dlgBody').replaceChildren(el('div', { class: 'kv' }, kv), el('h3', {}, 'جميع الزيارات'), vbox);
    dataTable(vbox, { columns: E.visitColumnSpec(r), rows: p.visits, exportName: 'زيارات ' + (p.name || p.mrn || 'مريض') });
    $('#dlg').showModal();
  }

  /* ------------------------------ AI assistant ----------------------- */
  const AI_URL = 'https://api.groq.com/openai/v1';
  const LS_KEY = 'nsp-groq-key', LS_MODEL = 'nsp-groq-model';
  const ai = { history: [] };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };
  const aiKey = $('#aiKey'), aiModel = $('#aiModel'), aiRemember = $('#aiRemember');

  (function initAi() {
    const saved = lsGet(LS_KEY);
    if (saved) { aiKey.value = saved; aiRemember.checked = true; }
    const m = lsGet(LS_MODEL);
    if (m) { if (![...aiModel.options].some((o) => o.value === m)) aiModel.append(el('option', { value: m }, m)); aiModel.value = m; }
    updateKeyState();
    aiKey.addEventListener('input', () => { if (aiRemember.checked) lsSet(LS_KEY, aiKey.value.trim() || null); updateKeyState(); });
    aiRemember.addEventListener('change', () => lsSet(LS_KEY, aiRemember.checked ? aiKey.value.trim() || null : null));
    aiModel.addEventListener('change', () => lsSet(LS_MODEL, aiModel.value));
    $('#aiModels').addEventListener('click', loadModels);
    $('#aiShow').addEventListener('click', (e) => {
      e.preventDefault();
      const pre = $('#aiPreview');
      pre.hidden = !pre.hidden;
      if (!pre.hidden && state.res) pre.textContent = E.aiSystemPrompt(state.res);
    });
    $('#aiForm').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#aiInput').value.trim(); if (q) { $('#aiInput').value = ''; askAi(q); } });
    const chips = ['ما أكثر 3 شركات تأمين وأكثر 3 أقسام؟', 'لخّص لي وضع التأمين للمرضى غير السعوديين', 'من هم المرضى المصريون بدون تأمين؟', 'ما أبرز مشاكل جودة البيانات في الملف؟', 'كم مريض لدى بوبا العربية في الطوارئ؟'];
    $('#aiChips').replaceChildren(...chips.map((c) => el('button', { type: 'button', onclick: () => askAi(c) }, c)));
  })();

  function updateKeyState() { $('#aiKeyState').textContent = aiKey.value.trim() ? 'تم إدخال مفتاح ✔' : 'لم يُدخل مفتاح'; }
  function resetAi() { ai.history = []; $('#aiLog').replaceChildren(); $('#aiPreview').hidden = true; }

  async function groq(path, body) {
    const key = aiKey.value.trim();
    if (!key) { $('#aiSettings').open = true; aiKey.focus(); throw new Error('أدخل مفتاح Groq API أولاً من «إعدادات الاتصال».'); }
    let r;
    try {
      r = await fetch(AI_URL + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new Error('تعذر الاتصال بخدمة Groq. تحقق من اتصال الإنترنت، أو أن شبكة العمل لا تحجب api.groq.com.');
    }
    const txt = await r.text();
    let data = null; try { data = JSON.parse(txt); } catch (e) { /* not json */ }
    if (!r.ok) {
      const msg = (data && data.error && data.error.message) || txt.slice(0, 300);
      if (r.status === 401) throw new Error('المفتاح غير صالح أو منتهي (401). تحقق من مفتاح Groq.');
      if (r.status === 429) throw new Error('تم تجاوز حد الاستخدام في Groq (429). انتظر قليلاً ثم أعد المحاولة.');
      const err = new Error(`خطأ من Groq (${r.status}): ${msg}`); err.status = r.status; err.raw = msg; throw err;
    }
    return data;
  }

  // shared with the insurance-verification page (headers and aggregates only — never IDs)
  window.NspAi = { groq, model: () => aiModel.value, hasKey: () => !!aiKey.value.trim() };

  async function loadModels() {
    try {
      const data = await groq('/models');
      const ids = (data.data || []).filter((m) => m.active !== false && !/whisper|tts|guard|playai|orpheus/i.test(m.id)).map((m) => m.id).sort();
      if (!ids.length) throw new Error('لم تُرجع الخدمة أي نموذج.');
      const cur = aiModel.value;
      aiModel.replaceChildren(...ids.map((id) => el('option', { value: id }, id)));
      aiModel.value = ids.includes(cur) ? cur : ids[0];
      lsSet(LS_MODEL, aiModel.value);
      addMsg('bot', `تم تحميل ${ids.length} نموذجاً.`);
    } catch (e) { addMsg('err', e.message); }
  }

  function addMsg(kind, text, extra) {
    const m = el('div', { class: 'msg ' + (kind === 'user' ? 'user' : kind === 'err' ? 'bot err' : 'bot') }, kind === 'err' ? text : keep(el('span', {}, text)));
    if (extra) m.append(extra);
    $('#aiLog').append(m);
    m.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return m;
  }

  function localResult(q) {
    const r = E.runAiQuery(state.res, q);
    const box = el('div', { class: 'local' },
      el('div', {}, 'النتيجة الدقيقة (محسوبة محلياً من الملف): ', el('b', {}, `${fmtN(r.patients.length)} مريض`), ' — ', el('b', {}, `${fmtN(r.visits.length)} زيارة`)),
      el('div', { class: 'muted' }, 'الشروط: ' + r.desc));
    if (r.errors.length) box.append(el('div', { class: 'muted' }, '⚠ تم تجاهل: ' + r.errors.join('؛ ')));
    if (r.patients.length) {
      const holder = el('div');
      const btn = el('button', { class: 'btn small', type: 'button', onclick: () => {
        btn.remove();
        dataTable(holder, { columns: E.patientColumnSpec(state.res, E.patientQualityCols()), rows: r.patients, onRowClick: showPatient, rowClass: (p) => (p.flags.length ? 'flag' : ''), exportName: 'نتيجة سؤال' });
      } }, 'عرض المرضى وبياناتهم الكاملة');
      box.append(el('div', { style: 'margin-top:6px' }, btn), holder);
    }
    return { box, r };
  }

  async function askAi(question) {
    if (!state.res) return;
    addMsg('user', question);
    const send = $('#aiSend'); send.disabled = true;
    const wait = addMsg('err', '… جارٍ التفكير'); wait.className = 'msg bot';
    const messages = [{ role: 'system', content: E.aiSystemPrompt(state.res) }, ...ai.history.slice(-8), { role: 'user', content: question }];
    if (document.documentElement.lang === 'en') messages.splice(1, 0, { role: 'system', content: 'The user interface is in English: write the "answer" field in English. Keep nationality, insurer and department names exactly as they appear in the data.' });
    const body = { model: aiModel.value, messages, temperature: 0.1, response_format: { type: 'json_object' } };
    try {
      let data;
      try { data = await groq('/chat/completions', body); }
      catch (e) { if (e.status === 400 && /response_format|json/i.test(e.raw || '')) { delete body.response_format; data = await groq('/chat/completions', body); } else throw e; }
      const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
      const reply = E.parseAiReply(content);
      wait.remove();
      let extra = null, note = '';
      if (reply.query) { const lr = localResult(reply.query); extra = lr.box; note = ` [نُفذ الاستعلام محلياً: ${lr.r.patients.length} مريض، ${lr.r.visits.length} زيارة]`; }
      addMsg('bot', reply.answer || '(لا يوجد نص)', extra);
      ai.history.push({ role: 'user', content: question }, { role: 'assistant', content: (reply.answer || '') + note });
    } catch (e) {
      wait.remove();
      addMsg('err', e.message);
    } finally { send.disabled = false; }
  }

  /* ------------------------------ report ------------------------------ */
  function baseName() { return state.fileName.replace(/\.[^.]+$/, ''); }
  function downloadReport() {
    const btns = [$('#btnReport'), $('#btnReport2')];
    const label = (b) => b.querySelector('span') || b;
    btns.forEach((b) => { b.disabled = true; label(b).textContent = 'جارٍ إنشاء التقرير ...'; });
    setTimeout(() => {
      try {
        const wb = E.buildReport(XLSX, state.res, { fileName: state.fileName, date: E.fmtDate(new Date()) });
        XLSX.writeFile(wb, `تقرير المرضى غير السعوديين - ${baseName()}.xlsx`, { cellDates: true, compression: true });
      } catch (e) { console.error(e); alert(t('تعذر إنشاء التقرير') + ': ' + e.message); }
      btns.forEach((b) => { b.disabled = false; label(b).textContent = 'تحميل تقرير Excel الكامل'; });
    }, 30);
  }
})();
