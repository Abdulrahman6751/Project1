/*
 * قراءة تقارير النظام الصحي المطبوعة (From Date / To Date، عناوين مدموجة تتكرر في كل صفحة).
 * يحدد كل عمود من نص عناوينه (حسب قواعد report.columns في config.js)، وكل صف أرقام = سجل.
 * لا يحسب ولا يعدّل أي رقم: يقرأ القيم كما هي.
 */
(function () {
  const U = globalThis.MOH_UTIL;

  const HIJRI_MONTHS = [
    ['محرم'], ['صفر'], ['ربيع الاول', 'ربيع اول'], ['ربيع الاخر', 'ربيع الثاني', 'ربيع ثاني'],
    ['جمادي الاولي', 'جمادي الاول'], ['جمادي الاخره', 'جمادي الثانيه', 'جمادي الاخر'], ['رجب'], ['شعبان'],
    ['رمضان'], ['شوال'], ['ذو القعده', 'ذي القعده'], ['ذو الحجه', 'ذي الحجه'],
  ].map((names) => names.map(U.norm));

  // "01-10-2026 00:00" أو "٢٠/ربيع الآخر/١٤٤٨ 00:00" → YYYY-MM-DD
  function parsePeriodDate(text, calendar) {
    const t = U.latinDigits(String(text));
    const hm = t.match(/(\d{1,2})\s*\/\s*([^\/\d]+?)\s*\/\s*(\d{4})/);
    if (hm) {
      const n = U.norm(hm[2]);
      const mi = HIJRI_MONTHS.findIndex((names) => names.includes(n));
      if (mi >= 0) return U.hijriToISO(+hm[3], mi + 1, +hm[1], calendar);
    }
    return U.parseDateText(t, calendar);
  }

  const isNumCell = (c) => c && (typeof c.v === 'number' || (typeof c.v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(U.latinDigits(c.v))));
  const isTextCell = (c) => c && typeof c.v === 'string' && c.v.trim() !== '' && !isNumCell(c);
  const STOP = ['العام', 'fromdate', 'todate', 'المرفقالصحي', 'ميلادي', 'الصفحه', 'طبعبواسطه', 'وقتالطباعه', 'تاريخالاعتماد', 'ason'].map(U.norm);
  const FOOTER = ['الصفحه', 'طبعبواسطه', 'وقتالطباعه', 'تاريخالاعتماد', 'مديرالمرفق', 'رئيسالقسم', 'معدالبيان', 'التوقيع', 'الاسم'];

  function parseReport(wb, cfg, form) {
    const XLSX = globalThis.XLSX;
    const R = form.report;
    const cal = cfg.formPage.hijriCalendar;
    const out = { records: [], errors: [], pii: [], info: [], period: null, detected: null };
    const ws = wb.Sheets[wb.SheetNames[0]];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const cell = (r, c) => ws[XLSX.utils.encode_cell({ r, c })];

    // الخلايا المدموجة: كل خلية → الخلية العليا اليسرى
    const cover = new Map();
    for (const m of ws['!merges'] || []) {
      for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) cover.set(r * 10000 + c, m.s);
    }
    const covered = (r, c) => { const s = cover.get(r * 10000 + c); return s ? cell(s.r, s.c) : cell(r, c); };

    const rowCells = (r) => { const a = []; for (let c = range.s.c; c <= range.e.c; c++) { const x = cell(r, c); if (x && x.v !== null && x.v !== undefined && String(x.v).trim() !== '') a.push([c, x]); } return a; };
    const allText = [];
    for (let r = range.s.r; r <= range.e.r; r++) for (const [, x] of rowCells(r)) if (isTextCell(x)) allText.push(String(x.v));

    // 1) التعرّف على النموذج
    const fullNorm = U.norm(allText.join(' '));
    out.detected = (R.detect || []).every((d) => fullNorm.includes(U.norm(d)));
    if (!out.detected) out.errors.push(`الملف لا يبدو أنه تقرير «${form.title}» (لم أجد: ${(R.detect || []).join('، ')})`);

    // 2) البيانات الشخصية
    const piiTokens = cfg.piiHeaders.map(U.norm);
    for (const t of allText) {
      const n = U.norm(t);
      if (piiTokens.some((p) => n.includes(p))) { out.pii.push(t.replace(/\s+/g, ' ').slice(0, 60)); }
    }

    // 3) فترة التقرير: يجب أن تكون يوماً واحداً
    let from = null, to = null;
    for (const t of allText) {
      const n = U.norm(t);
      if (n.startsWith('fromdate') || n.startsWith('منالتاريخ')) from = parsePeriodDate(t.split(/:/).slice(1).join(':'), cal);
      else if (n.startsWith('todate') || n.startsWith('حتيالان') || n.startsWith('حتيتاريخ') || n.startsWith('الىتاريخ')) to = parsePeriodDate(t.split(/:/).slice(1).join(':'), cal);
      else if (n.startsWith('ason')) from = to = parsePeriodDate(t.split(/:/).slice(1).join(':'), cal);
    }
    out.period = { from, to };
    if (!from || !to) out.errors.push('لم أستطع قراءة فترة التقرير (From Date / To Date)');
    else if (from !== to) out.errors.push(`التقرير يغطي فترة من ${from} إلى ${to}، وليس يوماً واحداً. صدّر التقرير من النظام بنفس التاريخ في «من» و«إلى».`);

    // 4) الصفوف: أرقام / نص فقط
    const kinds = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cells = rowCells(r);
      const nums = cells.filter(([, x]) => isNumCell(x));
      const texts = cells.filter(([, x]) => isTextCell(x)).map(([c, x]) => [c, String(x.v).trim()]);
      kinds[r] = { nums, texts, isData: nums.length >= (R.minNumbers || 3) };
    }

    // 5) لكل مجموعة صفوف بيانات: عناوينها هي الصفوف النصية فوقها مباشرة
    let r = range.s.r;
    while (r <= range.e.r) {
      if (!kinds[r].isData) { r++; continue; }
      const blockStart = r;
      let blockEnd = r;
      const dataCols = new Set(kinds[r].nums.map(([c]) => c));
      // يمتد المقطع مع صفوف الأرقام، وصفوف النص التي نصها خارج أعمدة الأرقام (ترجمة/اسم الصف)
      for (let n = r + 1; n <= range.e.r; n++) {
        const k = kinds[n];
        if (k.texts.some(([, t]) => FOOTER.some((f) => U.norm(t).startsWith(f)))) break;
        if (k.isData) { k.nums.forEach(([c]) => dataCols.add(c)); blockEnd = n; continue; }
        if (k.nums.length) break;
        if (k.texts.length && k.texts.some(([c]) => dataCols.has(c))) break; // عناوين جدول جديد
        if (!k.texts.length) { if (n + 1 <= range.e.r && kinds[n + 1].isData) continue; break; }
        blockEnd = n;
      }
      // صفوف العناوين
      const headerRows = [];
      for (let h = blockStart - 1; h >= Math.max(range.s.r, blockStart - 10); h--) {
        if (kinds[h].isData) break;
        if (kinds[h].texts.some(([, t]) => STOP.some((s) => U.norm(t).startsWith(s)))) break;
        headerRows.unshift(h);
      }
      // مسار عناوين كل عمود
      const pathOf = (c) => {
        const segs = [];
        let last = null;
        for (const h of headerRows) {
          const x = covered(h, c);
          if (x && x !== last && isTextCell(x)) segs.push(U.norm(x.v));
          last = x;
        }
        return segs;
      };
      const colMap = {}; // اسم الحقل → رقم العمود
      for (const [label, rule] of Object.entries(R.columns)) {
        const hits = [...dataCols].filter((c) => {
          const segs = pathOf(c);
          const joined = segs.join('|');
          if (rule.seg && !segs.includes(U.norm(rule.seg))) return false;
          if (rule.has && !rule.has.every((w) => joined.includes(U.norm(w)))) return false;
          if (rule.none && rule.none.some((w) => joined.includes(U.norm(w)))) return false;
          return true;
        });
        if (hits.length === 1) colMap[label] = hits[0];
        else {
          const msg = `العمود «${label}» ${hits.length ? `يطابق ${hits.length} أعمدة` : 'غير موجود في التقرير'}`;
          if (!out.errors.includes(msg)) out.errors.push(msg);
        }
      }

      // السجلات
      for (let x = blockStart; x <= blockEnd; x++) {
        if (!kinds[x].isData) continue;
        const values = {};
        for (const [label, c] of Object.entries(colMap)) {
          const v = cell(x, c);
          values[label] = v && v.v !== null && String(v.v).trim() !== '' ? (typeof v.v === 'number' ? v.v : U.latinDigits(v.v).trim()) : null;
        }
        // الاسم: نص هذا الصف + الصف النصي الذي يليه (الترجمة الإنجليزية أو اسم الصف)
        const names = kinds[x].texts.map(([, t]) => t);
        if (x + 1 <= blockEnd && !kinds[x + 1].isData) names.push(...kinds[x + 1].texts.map(([, t]) => t));
        const clean = [...new Set(names.map((t) => t.replace(/\s+/g, ' ').trim()))];
        const arabic = clean.find((t) => /[؀-ۿ]/.test(t) && !/^[A-Z]\d/.test(t));
        const display = arabic || clean.find((t) => !/^[A-Z]\d{2}/.test(t)) || clean[0] || `صف ${x + 1}`;
        if (clean.some((t) => cfg.totalRowNames.map(U.norm).includes(U.norm(t)))) { out.info.push(`تجاهلت صف المجموع ${x + 1}`); continue; }
        const nums = Object.values(values).map((v) => U.checkNumber(v)).filter((n) => n.ok).map((n) => Number(n.text));
        if (R.skipZeroRows && nums.length && nums.every((n) => n === 0) && Object.values(values).every((v) => v !== null)) continue;
        if (form.repeatKey) values[form.repeatKey] = display;
        out.records.push({ values, keyCandidates: clean, row: x + 1 });
      }
      r = blockEnd + 1;
    }
    if (!out.records.length && !out.errors.length) out.info.push('لا توجد صفوف فيها أرقام غير صفرية — لا شيء للإدخال لهذا اليوم.');
    return out;
  }

  globalThis.MOH_REPORT = { parseReport, parsePeriodDate };
})();
