/* CHI Insurance Verification — core logic (browser + Node).
   Pure functions and the request queue; no network or storage here.
   Insurance data only ever comes from the official source through the backend (/api/chi/*);
   this module never creates, guesses or fills in insurance values. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChiCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------ ID numbers ------------------------------ */
  const DIGIT_MAP = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

  /** Cell value → digits only (Arabic/Persian digits converted, spaces/dashes removed). '' when nothing usable. */
  function normalizeId(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? String(Math.round(v)) : '';
    // Strip formatting that exports and copy-paste leave around a number: spaces/NBSP, dashes, dots, commas,
    // a literal leading apostrophe or quotes, and invisible direction/zero-width/BOM marks. Letters stay, so a
    // passport number (A1234567) is still not taken for an ID.
    const s = String(v).replace(/[٠-٩۰-۹]/g, (c) => DIGIT_MAP[c]).replace(/^(\s*\d+)[.,]0+\s*$/, '$1') // "2123456789.0" from a text export
      .replace(/[\s\u00a0\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff'"`\u2018\u2019\u201c\u201d\-\u2013\u2014_.,\u060c]/g, '');
    return /^\d+$/.test(s) ? s : '';
  }

  /** Saudi national ID / iqama check-digit (Luhn variant used for 10-digit Saudi IDs). */
  function checksumOk(id) {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const d = id.charCodeAt(i) - 48;
      if (i % 2 === 0) { const x = d * 2; sum += Math.floor(x / 10) + (x % 10); } else sum += d;
    }
    return sum % 10 === 0;
  }

  /**
   * Format check only — it does not say whether the person exists or is insured.
   * kind: 'citizen' (starts with 1) | 'resident' (starts with 2) | null.
   * ok=false means the number cannot be a Saudi ID/iqama and is not sent for verification.
   */
  function validateId(id) {
    if (!id) return { ok: false, kind: null, reason: 'missing', checksum: false };
    if (id.length !== 10) return { ok: false, kind: null, reason: 'length', checksum: false };
    const kind = id[0] === '1' ? 'citizen' : id[0] === '2' ? 'resident' : null;
    if (!kind) return { ok: false, kind: null, reason: 'prefix', checksum: false };
    return { ok: true, kind, reason: null, checksum: checksumOk(id) };
  }

  /** For logs and audit trails: never the full number. */
  function maskId(id) {
    const s = String(id || '');
    return s.length <= 4 ? '****' : '*'.repeat(s.length - 4) + s.slice(-4);
  }

  /* ------------------------------ roster from a workbook ------------------------------ */
  const cleanName = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

  /** Where a visit came from, in the only terms the desk needs: طوارئ / عيادات (and تنويم, which is neither). */
  function visitClass(E, texts) {
    if (!E || !E.deptCategoryOf) return '';
    const cats = texts.filter(Boolean).map((t) => E.deptCategoryOf(t));
    if (!cats.length) return '';
    if (cats.includes('الطوارئ')) return 'طوارئ';
    if (cats.includes('التنويم') || cats.includes('العناية المركزة')) return 'تنويم';
    if (cats.some((c) => c !== 'أقسام أخرى')) return 'عيادات';
    return ''; // department text not recognised — say nothing rather than guess
  }

  /** Nationality from the ID itself, used only when the file's nationality column says nothing. */
  function natFromId(id) {
    if (!/^\d{10}$/.test(id || '')) return 'unknown';
    if (id[0] === '1') return 'saudi';
    if (id[0] === '2') return 'nonsaudi'; // iqama
    if (id[0] === '3' || id[0] === '4') return 'nonsaudi'; // border number — issued to non-Saudis only
    return 'unknown';
  }

  /** Does a header name an ID-type column (national ID, iqama, passport, border/document number)? */
  const _ID_HEAD = /(هويه|هوية|اقامه|إقامة|اقامة|جواز|حدود|السجل المدني|national id|iqama|passport|border|civil id|document n|id no|id number|^id$)/i;
  function isIdHeader(E, h) {
    const t = String(h || '').trim();
    if (!t || /(نوع|type)/i.test(t)) return false; // "ID Type" / "نوع الهوية" holds a label, not a number
    if (/(تاريخ|date|expir|انتهاء|issue|اصدار|إصدار|مكان|place)/i.test(t)) return false; // ID expiry/issue date or place
    const sc = E.scoreHeader ? E.scoreHeader(t) : [];
    return (sc[0] && sc[0].key === 'idNumber') || _ID_HEAD.test(t);
  }

  /** Columns whose header is not an ID name but whose values are mostly IDs/iqamas/border numbers
      (e.g. "Other ID", "Resident No", "Document"). Phone, policy, file and visit numbers are never taken. */
  const _NOT_ID_HEAD = /(جوال|هاتف|تلفون|phone|mobile|tel|وثيق|policy|ملف|mrn|medical record|visit|زيار|encounter|invoice|فاتور|claim|مطالب|تاريخ|date|عمر|age|نوع|type)/i;
  function idLikeColumns(s, skip) {
    const out = [];
    s.headers.forEach((h, i) => {
      if (skip.has(i) || _NOT_ID_HEAD.test(String(h || ''))) return;
      let filled = 0, idish = 0, valid = 0;
      for (const g of s.rows) {
        const v = g.vals[i] ?? g.texts[i];
        if (v === '' || v === null || v === undefined || v instanceof Date) continue;
        filled++;
        const id = normalizeId(v);
        if (/^[1-4]\d{9}$/.test(id)) { idish++; if (validateId(id).checksum) valid++; }
      }
      if (valid >= 1 && idish >= Math.max(1, filled * 0.6)) out.push(i);
    });
    return out;
  }

  /** Best number among a row's ID-type cells: a valid ID/iqama (check digit OK first), else any readable number
      (border number, passport…) kept as text so it can still be shown and copied. */
  function bestIdOf(cells) {
    let firstText = null, validAny = null;
    for (const c of cells) {
      if (c.val instanceof Date) continue;
      const id = normalizeId(c.val);
      const v = validateId(id);
      if (v.ok && v.checksum) return { id, raw: c.raw, text: id };
      if (v.ok && !validAny) validAny = { id, raw: c.raw, text: id };
      const t = rawIdText(c.val);
      // a usable number has digits (border number, passport A1234567); "N/A" / "لا يوجد" is not a number
      if (t && /\d{5,}/.test(t) && !firstText) firstText = { id, raw: c.raw, text: t };
    }
    return validAny || firstText || { id: '', raw: cells.length ? cells[0].raw : '', text: '' };
  }

  /** A raw ID cell as text (digits/letters only), kept for people whose number cannot be checked at CHI. */
  const rawIdText = (v) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'number' ? (Number.isFinite(v) ? String(Math.round(v)) : '') : String(v);
    try { s = s.normalize('NFKC'); } catch (e) { /* older engines */ }
    return s.replace(/[٠-٩۰-۹]/g, (c) => DIGIT_MAP[c]).replace(/^(\s*\d+)[.,]0+\s*$/, '$1').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  };

  /**
   * Build the list of people from a workbook already read by PatientEngine.readWorkbook.
   * E = PatientEngine (header detection, nationality and department classifiers).
   * overrides: {[sheetName]: {name: colIndex|-1, id: colIndex|-1}}.
   * Returns { people, others, rows, sheets, counts }.
   * people: one entry per distinct valid ID/iqama (checkable at CHI), with every file row that carried it.
   * others: patients whose number cannot be checked at CHI (border number, passport, empty, malformed) —
   *         kept so nobody silently disappears from the list; they are never sent for verification.
   * Each person carries nat ('saudi'|'nonsaudi'|'unknown': the file's nationality column first, else the ID),
   * mrns (file numbers), age and visit (['طوارئ','عيادات','تنويم']) when the file has those columns.
   */
  function buildRoster(book, E, overrides = {}) {
    const sheets = [], rows = [];
    for (const s of book.sheets) {
      const auto = s.headers.length ? E.detectMapping(s.headers) : {};
      const ov = overrides[s.name] || {};
      const col = (k) => (auto[k] ?? -1);
      const nameCol = ov.name !== undefined ? ov.name : col('name');
      const idCol = ov.id !== undefined ? ov.id : col('idNumber');
      const mrnCol = col('mrn'), ageCol = col('age'), natCol = col('nationality');
      const deptCol = col('department'), clinicCol = col('clinic'), vtCol = col('visitType');
      // Files often split the number over several columns (National ID / Iqama No / Passport No / Border No).
      // Read every ID-type column — the chosen one first — and take the best number the row actually holds.
      const idCols = idCol < 0 ? [] : [idCol, ...s.headers.map((h, i) => i).filter((i) => i !== idCol && i !== col('mrn') && isIdHeader(E, s.headers[i]))];
      if (idCol >= 0) {
        const skip = new Set([...idCols, mrnCol, nameCol, ageCol, natCol, deptCol, clinicCol, vtCol].filter((i) => i >= 0));
        idCols.push(...idLikeColumns(s, skip));
      }
      const rep = { name: s.name, hidden: s.hidden, headerRow: s.headerRow, headers: s.headers, nameCol, idCol, idCols, rows: 0, note: s.note || '' };
      if (idCol < 0) { rep.note = rep.note || 'no-id-column'; sheets.push(rep); continue; }
      for (const g of s.rows) {
        if (!g.texts.some((t) => t !== '')) continue;
        const cell = (c) => (c >= 0 ? cleanName(g.texts[c]) : '');
        const name = cell(nameCol);
        const pick = bestIdOf(idCols.map((c) => ({ raw: g.texts[c] ?? '', val: g.vals[c] ?? g.texts[c] ?? '' })));
        const raw = pick.raw, id = pick.id, v = validateId(id);
        const natRaw = cell(natCol);
        const natCls = natRaw && E.classifyNationality ? E.classifyNationality(natRaw).cls : 'unknown';
        rows.push({
          sheet: s.name, row: g.r, name, idRaw: raw, id, valid: v.ok, kind: v.kind, reason: v.reason, checksum: v.checksum,
          idText: id || pick.text, mrn: cell(mrnCol), age: cell(ageCol), natRaw, natCls,
          visit: visitClass(E, [cell(vtCol), cell(deptCol), cell(clinicCol)]),
        });
        rep.rows++;
      }
      sheets.push(rep);
    }
    // group rows into people; the same patient keeps every row (visit) that carried them.
    const group = (map, key, r, base) => {
      let p = map.get(key);
      if (!p) { p = { ...base, name: r.name, names: [], sources: [], mrns: [], age: '', visit: [], _nat: new Set() }; map.set(key, p); }
      if (r.name && !p.names.includes(r.name)) p.names.push(r.name);
      if (!p.name && r.name) p.name = r.name;
      if (r.mrn && !p.mrns.includes(r.mrn)) p.mrns.push(r.mrn);
      if (!p.age && r.age) p.age = r.age;
      if (r.visit && !p.visit.includes(r.visit)) p.visit.push(r.visit);
      if (r.natCls !== 'unknown') p._nat.add(r.natCls);
      p.sources.push({ sheet: r.sheet, row: r.row });
      return p;
    };
    const finish = (p) => {
      // the file's nationality column wins; any non-Saudi row marks the patient non-Saudi (the platform's purpose
      // is to find them); only when the column is empty/unclear do we fall back to the ID number itself.
      p.nat = p._nat.has('nonsaudi') ? 'nonsaudi' : p._nat.has('saudi') ? 'saudi' : natFromId(p.idText);
      delete p._nat;
      return p;
    };
    const byId = new Map();
    for (const r of rows) if (r.valid) group(byId, r.id, r, { id: r.id, idText: r.id, verifiable: true, kind: r.kind, checksum: r.checksum });
    const people = [...byId.values()].map(finish);
    // rows whose number cannot be checked: grouped by the number they do carry, else by file number, else by row
    const knownMrn = new Set(people.flatMap((p) => p.mrns));
    const byOther = new Map();
    for (const r of rows) {
      if (r.valid) continue;
      if (r.mrn && knownMrn.has(r.mrn)) { // same patient (same file number) already listed with a valid ID on another visit
        const p = people.find((x) => x.mrns.includes(r.mrn)); p.sources.push({ sheet: r.sheet, row: r.row });
        if (r.visit && !p.visit.includes(r.visit)) p.visit.push(r.visit);
        continue;
      }
      const key = r.idText ? 'X:' + r.idText : r.mrn ? 'MRN:' + r.mrn : 'ROW:' + r.sheet + ':' + r.row;
      group(byOther, key, r, { id: key, idText: r.idText, verifiable: false, kind: null, checksum: false, reason: r.reason });
    }
    const others = [...byOther.values()].map(finish);
    const invalid = rows.filter((r) => !r.valid);
    const all = [...people, ...others];
    return {
      people, others, rows, sheets,
      counts: {
        rows: rows.length, unique: people.length,
        duplicateRows: rows.filter((r) => r.valid).length - people.length,
        missingId: invalid.filter((r) => r.reason === 'missing').length,
        invalidId: invalid.filter((r) => r.reason !== 'missing').length,
        nameConflicts: people.filter((p) => p.names.length > 1).length,
        checksumWarnings: people.filter((p) => !p.checksum).length,
        unverifiable: others.length,
        saudi: all.filter((p) => p.nat === 'saudi').length,
        nonsaudi: all.filter((p) => p.nat === 'nonsaudi').length,
        natUnknown: all.filter((p) => p.nat === 'unknown').length,
        nonsaudiUnverifiable: others.filter((p) => p.nat === 'nonsaudi').length,
      },
    };
  }

  /* ------------------------------ results ------------------------------ */
  /** Canonical result fields (labels shown in the UI and the export). Values come only from the official response. */
  const RESULT_FIELDS = [
    { key: 'memberName', label: 'اسم المؤمن له' },
    { key: 'idNumber', label: 'رقم الهوية / الإقامة' },
    { key: 'insurer', label: 'شركة التأمين' },
    { key: 'policyNumber', label: 'رقم الوثيقة' },
    { key: 'status', label: 'حالة التأمين' },
    { key: 'startDate', label: 'تاريخ بداية التأمين' },
    { key: 'endDate', label: 'تاريخ انتهاء التأمين' },
    { key: 'class', label: 'فئة التأمين' },
    { key: 'coverage', label: 'بيانات التغطية' },
    { key: 'network', label: 'الشبكة الطبية' },
  ];
  const OUTCOMES = {
    active: 'تأمين ساري',
    expired: 'تأمين منتهي',
    not_found: 'لا يوجد تأمين',
    failed: 'فشل الاستعلام',
    pending: 'لم يُستعلم بعد',
    unverifiable: 'لا يمكن الاستعلام آلياً',
  };

  /**
   * Validate and normalise the backend's answer for one ID. The backend contract is:
   *   { found: boolean, status?: 'active'|'expired'|'inactive'|'unknown', fields?: {canonical keys}, extra?: [{label, value}], source, checkedAt }
   * Anything else is rejected rather than interpreted.
   */
  function normalizeResult(res) {
    if (!res || typeof res !== 'object' || typeof res.found !== 'boolean') throw new Error('invalid-result');
    const fields = {};
    for (const f of RESULT_FIELDS) {
      const v = res.fields && res.fields[f.key];
      if (v !== undefined && v !== null && String(v).trim() !== '') fields[f.key] = String(v).trim();
    }
    const extra = Array.isArray(res.extra) ? res.extra.filter((x) => x && x.label && x.value !== undefined && x.value !== null && String(x.value).trim() !== '').map((x) => ({ label: String(x.label), value: String(x.value) })) : [];
    let outcome;
    if (!res.found) outcome = 'not_found';
    else if (res.status === 'active') outcome = 'active';
    else if (res.status === 'expired' || res.status === 'inactive') outcome = 'expired';
    else outcome = 'active_unknown_status';
    return { found: res.found, status: res.status || null, fields, extra, source: String(res.source || ''), checkedAt: res.checkedAt || null, outcome };
  }

  /**
   * Build a result from an employee's manual lookup on the official CHI page (human-in-the-loop:
   * the employee solves the CAPTCHA, consents and reads the result themselves, then records it here).
   * Values still come from the official page — this only stores what the employee read, with their name.
   */
  function manualResult({ outcome, fields = {}, extra = [] }) {
    if (!['active', 'expired', 'not_found'].includes(outcome)) throw new Error('invalid-outcome');
    const found = outcome !== 'not_found';
    const clean = {};
    if (found) for (const f of RESULT_FIELDS) { const v = fields[f.key]; if (v !== undefined && v !== null && String(v).trim() !== '') clean[f.key] = String(v).trim(); }
    const ex = Array.isArray(extra) ? extra.filter((x) => x && x.label && String(x.value || '').trim() !== '').map((x) => ({ label: String(x.label), value: String(x.value).trim() })) : [];
    return { found, status: found ? outcome : null, fields: clean, extra: ex, source: 'إدخال يدوي من الموظف (صفحة المجلس الرسمية)', manual: true, outcome };
  }

  /* ------------------------------ parse a pasted official result ------------------------------ */
  const _norm = (s) => String(s || '').toLowerCase()
    .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[*:：%]/g, '').replace(/\s+/g, ' ').trim();
  // label → canonical field, longest synonyms first so "الشبكة الطبية" wins over "الشبكة".
  const _LABELS = [
    ['memberName', ['اسم المؤمن له', 'اسم المؤمن', 'اسم المريض', 'اسم المستفيد', 'اسم المشترك', 'اسم العميل', 'الاسم', 'insured name', 'member name', 'beneficiary name', 'patient name', 'name']],
    ['insurer', ['اسم شركة التأمين', 'شركة التأمين الصحي', 'شركة التأمين', 'اسم الشركة', 'جهة التأمين', 'الناقل الصحي', 'الناقل', 'المؤمن', 'الشركة', 'insurance company', 'insurer', 'payer', 'company', 'tpa']],
    ['policyNumber', ['رقم بوليصة التأمين', 'رقم الوثيقة', 'رقم وثيقة التأمين', 'رقم البوليصة', 'رقم العقد', 'رقم بطاقة التأمين', 'رقم التأمين', 'policy number', 'policy no', 'contract number', 'policy']],
    ['startDate', ['تاريخ بداية التأمين', 'تاريخ بدء التأمين', 'تاريخ بداية الوثيقة', 'تاريخ بداية الصلاحية', 'تاريخ بدء الصلاحية', 'تاريخ بداية الاشتراك', 'تاريخ بداية التغطية', 'تاريخ الرفع', 'تاريخ البداية', 'بداية التغطية', 'بداية الصلاحية', 'تاريخ السريان', 'ساري من', 'صالحة من', 'صالح من', 'من تاريخ', 'start date', 'effective date', 'coverage start', 'valid from', 'from', 'start']],
    ['endDate', ['تاريخ نهاية التأمين', 'تاريخ انتهاء التأمين', 'تاريخ نهاية الوثيقة', 'تاريخ انتهاء الوثيقة', 'تاريخ انتهاء الصلاحية', 'تاريخ نهاية الصلاحية', 'تاريخ نهاية الاشتراك', 'تاريخ نهاية التغطية', 'تاريخ الانتهاء', 'تاريخ النهاية', 'نهاية التغطية', 'نهاية الصلاحية', 'صالحة إلى', 'صالح إلى', 'إلى تاريخ', 'ينتهي في', 'end date', 'expiry date', 'expiration date', 'expiration', 'coverage end', 'valid to', 'valid until', 'to', 'end']],
    ['class', ['فئة التأمين', 'الفئة التأمينية', 'فئة الوثيقة', 'درجة التأمين', 'درجة الاشتراك', 'الفئة', 'الدرجة', 'المستوى', 'class', 'category', 'plan', 'tier']],
    ['network', ['الشبكة الطبية', 'شبكة مقدمي الخدمة', 'شبكة التأمين', 'الشبكة', 'network', 'provider network']],
    // the real CHI coverage value is "حدود التغطية" (a number); "بيانات التغطية" is the section HEADING, not a field.
    ['coverage', ['حدود التغطية', 'حد التغطية', 'نوع التغطية', 'coverage limit', 'coverage type', 'benefits']],
    ['status', ['حالة التأمين', 'حالة الوثيقة', 'حالة الاشتراك', 'صلاحية التأمين', 'سريان التأمين', 'الحالة', 'insurance status', 'policy status', 'eligibility', 'status']],
    // secondary fields seen on the CHI result — captured as labelled "extra" so nothing clear is lost.
    ['x_deductible', ['نسبة التحمل', 'نسبة تحمل المريض', 'deductible', 'co-insurance', 'copay']],
    ['x_subscriberType', ['نوع المشترك', 'subscriber type', 'member type']],
    ['x_gender', ['الجنس', 'gender', 'sex']],
    ['x_subscriberNo', ['رقم المشترك', 'subscriber number', 'subscriber no']],
  ];
  // section headings / page noise that must never be treated as a field or a value.
  const _IGNORE = new Set(['البيانات الشخصية', 'بيانات التغطية', 'بيانات التأمين', 'معلومات التأمين', 'personal data', 'personal information', 'coverage data', 'insurance information', 'insurance details'].map(_norm));
  const _EXTRA_LABEL = { x_deductible: 'نسبة التحمل', x_subscriberType: 'نوع المشترك', x_gender: 'الجنس', x_subscriberNo: 'رقم المشترك' };
  const _SYNS = _LABELS.flatMap(([k, syns]) => syns.map((s) => [k, _norm(s)])).sort((a, b) => b[1].length - a[1].length);
  const _nospace = (s) => String(s || '').replace(/\s+/g, '');
  // synonyms with every space removed, for matching PDF-reconstructed labels whose inter-word spaces were lost
  // (e.g. "رقمبوليصةالتأمين"); kept separate so inline copy-paste matching (_splitLabel) still uses word tokens.
  const _SYNS_NS = _SYNS.filter(([, syn]) => _nospace(syn).length >= 4).map(([k, syn]) => [k, _nospace(syn)]);
  const _labelKey = (s) => {
    const n = _norm(s); for (const [k, syn] of _SYNS) if (n === syn || n.startsWith(syn + ' ')) return k;
    const ns = _nospace(n); for (const [k, syn] of _SYNS_NS) if (ns === syn) return k; // spaces-lost fallback
    return null;
  };
  // Split "label value" written on one line without a colon (e.g. "شركة التأمين بوبا العربية") by matching
  // the label as a leading run of tokens; returns [key, value] (value '' = a bare label line), or [null, ''].
  const _splitLabel = (line) => {
    const toks = String(line).split(/\s+/).filter(Boolean);
    const ntoks = toks.map(_norm);
    for (const [k, syn] of _SYNS) {
      const sy = syn.split(' ');
      if (sy.length > toks.length) continue;
      let ok = true;
      for (let i = 0; i < sy.length; i++) if (ntoks[i] !== sy[i]) { ok = false; break; }
      if (ok) {
        const rest = toks.slice(sy.length).join(' ').replace(/^[\s:：\-–—|]+/, '').trim();
        if (sy.length === 1 && rest) continue; // a lone generic word (e.g. "to", "name") must not swallow an inline value
        return [k, rest];
      }
    }
    return [null, ''];
  };
  function _parseDate(s) {
    const m = String(s).match(/(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{1,4})/);
    if (!m) return null;
    let [, a, b, c] = m.map(Number); let y, mo, d;
    if (a > 31) { y = a; mo = b; d = c; } else { d = a; mo = b; y = c; }
    if (y < 100) y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const dt = new Date(y, mo - 1, d); return isNaN(dt) ? null : dt;
  }

  /**
   * Turn the text an employee copied from the official CHI result page into the canonical fields.
   * This never contacts CHI — it only sorts text the person already obtained and pasted. It fills only
   * what it recognises (nothing is invented) and returns the fields for the employee to review.
   */
  function parseResultText(text) {
    const fields = {}, matched = [], extra = [];
    const lines = String(text || '').replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean);
    // put a value under a canonical field, or under the labelled "extra" list for secondary (x_*) fields.
    const put = (k, v) => {
      v = String(v || '').replace(/^[\s:：\-–—|]+/, '').trim();
      if (!v) return false;
      if (_EXTRA_LABEL[k]) { if (!extra.some((e) => e.label === _EXTRA_LABEL[k])) { extra.push({ label: _EXTRA_LABEL[k], value: v }); return true; } return false; }
      if (!fields[k]) { fields[k] = v; matched.push(k); return true; }
      return false;
    };
    // 1) split each line into label/value where possible; headings are dropped; the rest keeps order.
    const items = []; // ordered: { label } for a bare label line, { value } for a value-only line
    for (const line of lines) {
      if (_IGNORE.has(_norm(line))) continue; // section heading, e.g. "بيانات التغطية"
      const tab = line.split('\t');
      if (tab.length >= 2 && tab[0].trim()) { const k = _labelKey(tab[0]); if (k) { put(k, tab.slice(1).join(' ')); continue; } }
      const ci = (() => { const a = line.indexOf(':'), b = line.indexOf('：'); return a >= 0 ? a : b; })();
      if (ci > 0) { const k = _labelKey(line.slice(0, ci)); if (k) { const v = line.slice(ci + 1).trim(); if (v) put(k, v); else items.push({ label: k }); continue; } }
      const [k, rest] = _splitLabel(line);         // "label value" with no colon, or a bare label
      if (k) { if (rest) put(k, rest); else items.push({ label: k }); }
      else items.push({ value: line });
    }
    // 2) pair bare labels with the value line(s) that FOLLOW — handles "label\nvalue" and the columnar
    //    "label\nlabel\n…\nvalue\nvalue\n…" layout. Track which items were consumed.
    const used = new Array(items.length).fill(false);
    let i = 0;
    while (i < items.length) {
      if (!items[i].label) { i++; continue; }
      const labs = []; let j = i; while (j < items.length && items[j].label) labs.push({ k: items[j].label, idx: j++ });
      const vals = []; let m = j; while (m < items.length && items[m].value !== undefined) vals.push({ v: items[m].value, idx: m++ });
      if (!vals.length) { i = j; continue; }
      const n = Math.min(labs.length, vals.length);
      for (let x = 0; x < n; x++) { if (put(labs[x].k, vals[x].v)) { used[labs[x].idx] = true; used[vals[x].idx] = true; } }
      i = (labs.length === 1) ? j + 1 : m;
    }
    // 3) fallback: a still-unfilled bare label whose value sits on the PRECEDING line (value-then-label layouts).
    for (let x = 0; x < items.length; x++) {
      if (items[x].label && !used[x] && x > 0 && items[x - 1].value !== undefined && !used[x - 1]) {
        if (put(items[x].label, items[x - 1].value)) { used[x] = true; used[x - 1] = true; }
      }
    }
    const all = _norm(lines.join(' '));
    let outcome = null;
    if (/ليس لديك تامين|لا يوجد تامين|غير مؤمن|غير مامن|no insurance|not insured|not covered|no active/.test(all)) outcome = 'not_found';
    else {
      const stat = _norm(fields.status || '');
      if (/ساري|نشط|فعال|مغطى|active|valid|covered|eligible/.test(stat)) outcome = 'active';
      else if (/منتهي|غير ساري|متوقف|ملغي|expired|inactive|terminated|cancel/.test(stat)) outcome = 'expired';
      else if (fields.endDate) { const d = _parseDate(fields.endDate); if (d) outcome = d.getTime() >= Date.now() - 864e5 ? 'active' : 'expired'; }
      else if (fields.insurer || fields.policyNumber) outcome = 'active';
    }
    return { outcome, fields, matched: [...new Set(matched)], extra };
  }

  /** Outcome of a stored record, for filters, KPIs and export. */
  /** The number to show for a record (people without a checkable ID are stored under a synthetic key). */
  function displayId(r) { return r ? (r.idText !== undefined ? r.idText : r.id) || '' : ''; }

  function outcomeOf(rec) {
    if (!rec) return 'pending';
    if (rec.result) return rec.result.outcome === 'active_unknown_status' ? 'active' : rec.result.outcome;
    if (rec.verifiable === false) return 'unverifiable'; // border number / passport / no number: never sent to CHI
    if (rec.state === 'failed') return 'failed';
    return 'pending';
  }

  function stats(records) {
    const s = { total: records.length, active: 0, expired: 0, not_found: 0, failed: 0, pending: 0, unverifiable: 0, succeeded: 0 };
    for (const r of records) {
      const o = outcomeOf(r);
      s[o] = (s[o] || 0) + 1;
      if (r.result) s.succeeded++;
    }
    s.done = s.succeeded + s.failed;
    // completion counts only what can be checked: numbers CHI cannot take do not hold the progress below 100%
    const checkable = s.total - s.unverifiable;
    s.completion = checkable ? Math.round((Math.min(s.succeeded, checkable) / checkable) * 1000) / 10 : 0;
    return s;
  }

  /** Rows for the Excel export (header row first). */
  function exportRows(records) {
    const head = ['اسم المراجع', 'رقم الهوية / الإقامة', 'شركة التأمين', 'رقم الوثيقة', 'حالة التأمين', 'تاريخ البداية', 'تاريخ الانتهاء', 'نتيجة الاستعلام', 'تاريخ التحقق', 'مصدر البيانات'];
    const body = records.map((r) => {
      const f = (r.result && r.result.fields) || {};
      const src = r.result ? (r.result.manual ? 'إدخال يدوي من الموظف' : 'مجلس الضمان الصحي (ربط رسمي)') : '';
      return [r.name || '', displayId(r), f.insurer || '', f.policyNumber || '', f.status || '', f.startDate || '', f.endDate || '', OUTCOMES[outcomeOf(r)], r.checkedAt || '', src];
    });
    return [head, ...body];
  }

  /* ------------------------------ request queue ------------------------------ */
  /** Error carrying how the queue should react. */
  class VerifyError extends Error {
    constructor(message, { code = 'error', retryable = false, fatal = false, retryAfterMs = 0, status = 0 } = {}) {
      super(message); this.code = code; this.retryable = retryable; this.fatal = fatal; this.retryAfterMs = retryAfterMs; this.status = status;
    }
  }

  /**
   * Ordered processing with a concurrency cap, a minimum gap between request starts, retries with
   * exponential back-off (honouring Retry-After), pause/resume, and a fatal stop (e.g. not configured / unauthorised).
   * worker(item, {attempt}) → Promise<result>. Items are {key, ...}; a key is processed once per queue.
   * Hooks: onStart(item, attempt), onDone(item, result), onFail(item, err, willRetry), onIdle(summary), onFatal(err).
   */
  class VerifyQueue {
    constructor(opts) {
      this.worker = opts.worker;
      this.concurrency = Math.max(1, opts.concurrency || 2);
      this.minIntervalMs = Math.max(0, opts.minIntervalMs ?? 500);
      this.maxAttempts = Math.max(1, opts.maxAttempts || 3);
      this.baseDelayMs = opts.baseDelayMs ?? 2000;
      this.maxDelayMs = opts.maxDelayMs ?? 30000;
      this.hooks = opts.hooks || {};
      this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
      this.now = opts.now || (() => Date.now());
      this.random = opts.random || Math.random;
      this.waiting = []; this.seen = new Set(); this.running = 0; this.lastStart = -Infinity;
      this.paused = true; this.stopped = false; this.fatalError = null; this._idle = null;
    }
    add(items) {
      for (const it of items) { if (this.seen.has(it.key)) continue; this.seen.add(it.key); this.waiting.push({ item: it, attempt: 0, notBefore: 0 }); }
      this._pump();
    }
    start() { this.paused = false; this.stopped = false; this.fatalError = null; this._pump(); return this.whenIdle(); }
    pause() { this.paused = true; }
    stop() { this.stopped = true; this.paused = true; this.waiting = []; }
    get pending() { return this.waiting.length + this.running; }
    whenIdle() {
      if (!this.pending) return Promise.resolve();
      if (!this._idle) { let res; const p = new Promise((r) => { res = r; }); this._idle = { p, res }; }
      return this._idle.p;
    }
    _settleIdle() { if (!this.pending && this._idle) { const r = this._idle.res; this._idle = null; if (this.hooks.onIdle) this.hooks.onIdle(); r(); } }
    _pump() {
      if (this.paused || this.stopped) return;
      while (this.running < this.concurrency && this.waiting.length) {
        const now = this.now();
        const idx = this.waiting.findIndex((w) => w.notBefore <= now);
        if (idx < 0) { const next = Math.min(...this.waiting.map((w) => w.notBefore)); this._wake(next - now); return; }
        const gap = this.lastStart + this.minIntervalMs - now;
        if (gap > 0) { this._wake(gap); return; }
        const job = this.waiting.splice(idx, 1)[0];
        this.lastStart = now;
        this._run(job);
      }
      this._settleIdle();
    }
    _wake(ms) {
      if (this._timer) return;
      this._timer = true;
      this.sleep(Math.max(0, ms)).then(() => { this._timer = false; this._pump(); });
    }
    async _run(job) {
      this.running++;
      job.attempt++;
      if (this.hooks.onStart) this.hooks.onStart(job.item, job.attempt);
      try {
        const res = await this.worker(job.item, { attempt: job.attempt });
        if (this.hooks.onDone) await this.hooks.onDone(job.item, res);
      } catch (err) {
        const e = err instanceof VerifyError ? err : new VerifyError(err && err.message ? err.message : String(err), { code: 'network', retryable: true });
        if (e.fatal) {
          this.fatalError = e; this.paused = true;
          this.waiting.unshift({ item: job.item, attempt: job.attempt - 1, notBefore: 0 }); // not consumed: resumable later
          if (this.hooks.onFatal) this.hooks.onFatal(e);
        } else {
          const willRetry = e.retryable && job.attempt < this.maxAttempts && !this.stopped;
          if (willRetry) {
            const backoff = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (job.attempt - 1));
            const delay = Math.max(e.retryAfterMs || 0, backoff * (0.8 + this.random() * 0.4));
            this.waiting.push({ item: job.item, attempt: job.attempt, notBefore: this.now() + delay });
          }
          if (this.hooks.onFail) await this.hooks.onFail(job.item, e, willRetry);
        }
      } finally {
        this.running--;
        if (this.fatalError && !this.running && this._idle) { const r = this._idle.res; this._idle = null; r(); }
        this._pump();
      }
    }
  }

  /** HTTP response of the backend → VerifyError policy (used by the browser worker). */
  function errorFromResponse(status, body, retryAfterHeader) {
    const code = (body && body.code) || 'http_' + status;
    const msg = (body && body.message) || 'HTTP ' + status;
    if (status === 503 && code === 'CHI_NOT_CONFIGURED') return new VerifyError(msg, { code, fatal: true, status });
    if (status === 401 || status === 403) return new VerifyError(msg, { code: code || 'unauthorized', fatal: true, status });
    if (status === 429) return new VerifyError(msg, { code: 'rate_limited', retryable: true, status, retryAfterMs: (Number(retryAfterHeader) || 5) * 1000 });
    if (status >= 500 || status === 408) return new VerifyError(msg, { code, retryable: true, status });
    return new VerifyError(msg, { code, retryable: false, status });
  }

  return { normalizeId, validateId, checksumOk, maskId, buildRoster, RESULT_FIELDS, OUTCOMES, normalizeResult, manualResult, parseResultText, outcomeOf, displayId, stats, exportRows, VerifyQueue, VerifyError, errorFromResponse };
});
