/* قراءة ملف الإكسل محلياً (SheetJS) وتحويله إلى أيام وسجلات. لا يغيّر أي قيمة. */
(function () {
  const U = globalThis.MOH_UTIL;

  function fieldIndex(form) {
    const idx = new Map();
    for (const f of form.fields) {
      for (const name of [f.label, ...(f.aliases || [])]) idx.set(U.norm(name), f.label);
    }
    return idx;
  }

  function isEmpty(v) { return v === null || v === undefined || String(v).trim() === ''; }

  // يبحث عن صف العناوين: أول صف (ضمن أول 15) فيه ≥ 3 أسماء حقول معروفة
  function findHeaderRow(rows, idx) {
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const hits = (rows[r] || []).filter((c) => !isEmpty(c) && idx.has(U.norm(c))).length;
      if (hits >= 3) return r;
    }
    return -1;
  }

  function checkPII(cfg, texts) {
    const bad = cfg.piiHeaders.map(U.norm);
    const found = [];
    for (const t of texts) {
      const n = U.norm(t);
      if (n && bad.some((b) => n === b || n.includes(b))) found.push(String(t));
    }
    return found;
  }

  // يحوّل ورقة واحدة إلى { records, dateByRow, headers, unknownHeaders, layout }
  function parseSheet(ws, cfg, form) {
    const XLSX = globalThis.XLSX;
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const idx = fieldIndex(form);
    const dateNames = cfg.dateHeaders.map(U.norm);
    const totalNames = cfg.totalRowNames.map(U.norm);
    const out = { records: [], headers: [], unknownHeaders: [], skippedTotals: 0, pii: [], layout: '' };

    const h = findHeaderRow(rows, idx);
    if (h >= 0) {
      // جدول: صف عناوين، وكل صف بعده سجل
      out.layout = 'table';
      const header = rows[h].map((c) => (isEmpty(c) ? '' : String(c).trim()));
      out.headers = header.filter(Boolean);
      out.pii = checkPII(cfg, out.headers);
      let dateCol = header.findIndex((c) => dateNames.includes(U.norm(c)));
      let lastDate = null;
      for (let r = h + 1; r < rows.length; r++) {
        const row = rows[r] || [];
        if (row.every(isEmpty)) continue;
        const values = {};
        let date = null;
        header.forEach((name, c) => {
          if (!name) return;
          if (c === dateCol) { date = U.parseDateCell(row[c], cfg.formPage.hijriCalendar); return; }
          const canon = idx.get(U.norm(name)) || name;
          values[canon] = isEmpty(row[c]) ? null : row[c];
        });
        if (dateCol >= 0) {
          // خلية التاريخ المدموجة: تُكمل من الصف السابق
          if (!date && isEmpty(row[dateCol])) date = lastDate;
          lastDate = date;
        }
        const keyVal = form.repeatKey ? values[form.repeatKey] : null;
        if (keyVal !== null && keyVal !== undefined && totalNames.includes(U.norm(keyVal))) { out.skippedTotals++; continue; }
        out.records.push({ date, values, row: r + 1 });
      }
      out.hasDateColumn = dateCol >= 0;
      out.unknownHeaders = out.headers.filter((n) => !idx.has(U.norm(n)) && !dateNames.includes(U.norm(n)));
    } else {
      // عمودان: اسم الحقل | القيمة → سجل واحد
      out.layout = 'pairs';
      const values = {};
      for (const row of rows) {
        if (!row || isEmpty(row[0])) continue;
        const name = String(row[0]).trim();
        const canon = idx.get(U.norm(name));
        out.headers.push(name);
        if (canon) values[canon] = isEmpty(row[1]) ? null : row[1];
      }
      out.pii = checkPII(cfg, out.headers);
      out.unknownHeaders = [];
      if (Object.keys(values).length) out.records.push({ date: null, values, row: null });
      out.hasDateColumn = false;
    }
    // فحص القيم: أرقام هوية أو جوال
    for (const rec of out.records) {
      for (const [k, v] of Object.entries(rec.values)) {
        if (U.looksPersonal(v)) out.pii.push(`قيمة تشبه هوية/جوال في «${k}» (صف ${rec.row || '-'})`);
      }
    }
    return out;
  }

  /*
   * يرجع: { days: [{date|null, label, records:[{values,row}]}], sheets:[...], issues:[], pii:[], info }
   * date=null يعني: يوم واحد، التاريخ يختاره المستخدم.
   */
  function parseWorkbook(buf, cfg, form, sheetName) {
    const XLSX = globalThis.XLSX;
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const result = { days: [], sheets: wb.SheetNames.slice(), pii: [], errors: [], unknownHeaders: [], info: [], layout: '' };

    if (form.report) {
      // تقرير مطبوع من نظام المستشفى: يوم واحد لكل ملف، والتاريخ من فترة التقرير
      const rep = globalThis.MOH_REPORT.parseReport(wb, cfg, form);
      // ليس تقريراً أصلاً (لا فترة ولا عنوان نموذج): نقرأه كجدول بسيط
      if (!rep.detected && !rep.period.from && !rep.period.to) return parseWorkbook(buf, cfg, { ...form, report: null }, sheetName);
      Object.assign(result, { mode: 'report', layout: 'report', pii: rep.pii, errors: rep.errors, info: rep.info, period: rep.period });
      const date = rep.period.from && rep.period.from === rep.period.to ? rep.period.from : null;
      result.days = date ? [{ date, label: date, records: rep.records }] : [];
      return result;
    }

    const datedSheets = wb.SheetNames
      .map((n) => ({ n, date: U.parseDateText(n, cfg.formPage.hijriCalendar) }))
      .filter((s) => s.date);

    const add = (date, label, parsed) => {
      result.pii.push(...parsed.pii);
      for (const u of parsed.unknownHeaders) if (!result.unknownHeaders.includes(u)) result.unknownHeaders.push(u);
      if (parsed.skippedTotals) result.info.push(`تم تجاهل ${parsed.skippedTotals} صف مجاميع في «${label}»`);
      result.layout = parsed.layout;
      if (parsed.records.length) result.days.push({ date, label, records: parsed.records.map((r) => ({ values: r.values, row: r.row })) });
    };

    if (!sheetName && datedSheets.length >= 1 && datedSheets.length === wb.SheetNames.length) {
      // كل يوم في ورقة
      result.mode = 'sheetPerDay';
      for (const s of datedSheets) add(s.date, s.n, parseSheet(wb.Sheets[s.n], cfg, form));
    } else {
      const name = sheetName || wb.SheetNames[0];
      const parsed = parseSheet(wb.Sheets[name], cfg, form);
      if (parsed.hasDateColumn) {
        result.mode = 'dateColumn';
        const byDate = new Map();
        let undated = 0;
        for (const r of parsed.records) {
          if (!r.date) { undated++; continue; }
          if (!byDate.has(r.date)) byDate.set(r.date, []);
          byDate.get(r.date).push(r);
        }
        if (undated) result.errors.push(`يوجد ${undated} صف بدون تاريخ مفهوم — صحّح الملف`);
        parsed.records = [];
        add(null, name, parsed); // لجمع الملاحظات فقط
        result.days = [];
        for (const [date, recs] of [...byDate.entries()].sort()) {
          result.days.push({ date, label: date, records: recs.map((r) => ({ values: r.values, row: r.row })) });
        }
      } else {
        result.mode = 'singleDay';
        add(null, name, parsed);
      }
    }
    return result;
  }

  globalThis.MOH_EXCEL = { parseWorkbook, parseSheet };
})();
