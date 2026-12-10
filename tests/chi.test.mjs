// CHI verification: core logic, queue policy and backend handlers (no network, no real provider).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx-js-style');
const E = require('../js/engine.js');
const C = require('../js/chi-core.js');
const { makeStatusHandler, makeVerifyHandler } = require('../api/_lib/chi-handlers.js');
const { getProvider } = require('../api/_lib/chi-provider.js');

/** Builds a syntactically valid 10-digit ID (correct check digit) — test fixture only. */
function makeId(first, body) {
  const base = String(first) + String(body).padStart(8, '0');
  for (let d = 0; d <= 9; d++) if (C.checksumOk(base + d)) return base + d;
  throw new Error('no digit');
}

test('normalizeId: Arabic digits, spaces, numbers', () => {
  assert.equal(C.normalizeId('١٠٢٣ ٤٥٦٧٨٩'), '1023456789');
  assert.equal(C.normalizeId(2034567891), '2034567891');
  assert.equal(C.normalizeId('20-3456-7891'), '2034567891');
  assert.equal(C.normalizeId('abc'), '');
  assert.equal(C.normalizeId(null), '');
});

test('validateId: length, prefix, checksum is a warning only', () => {
  const good = makeId(1, 2345678);
  assert.deepEqual(C.validateId(good), { ok: true, kind: 'citizen', reason: null, checksum: true });
  assert.equal(C.validateId(makeId(2, 1)).kind, 'resident');
  assert.equal(C.validateId('123').reason, 'length');
  assert.equal(C.validateId('3123456789').reason, 'prefix');
  const bad = good.slice(0, 9) + ((Number(good[9]) + 1) % 10);
  const v = C.validateId(bad);
  assert.equal(v.ok, true); assert.equal(v.checksum, false);
});

test('maskId keeps only the last four digits', () => {
  assert.equal(C.maskId('1023456789'), '******6789');
  assert.equal(C.maskId('12'), '****');
});

function bookFrom(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return E.readWorkbook(XLSX, XLSX.read(buf, { type: 'buffer', cellDates: true }));
}

test('buildRoster: detects columns in any order, dedups IDs, keeps every source row', () => {
  const a = makeId(1, 111), b = makeId(2, 222), c = makeId(2, 333);
  const book = bookFrom({
    'الطوارئ': [['ملاحظات', 'رقم الهوية', 'اسم المريض'], ['', a, 'أحمد علي'], ['', b, 'John Smith'], ['', a, 'احمد علي'], ['', '12345', 'رقم ناقص'], ['', '', 'بدون رقم']],
    'Clinic': [['Patient Name', 'Iqama No'], ['Ravi Kumar', c], ['John Smith', b]],
  });
  const R = C.buildRoster(book, E);
  assert.equal(R.sheets.find((s) => s.name === 'الطوارئ').idCol, 1);
  assert.equal(R.sheets.find((s) => s.name === 'الطوارئ').nameCol, 2);
  assert.equal(R.sheets.find((s) => s.name === 'Clinic').idCol, 1);
  assert.equal(R.people.length, 3);
  assert.equal(R.counts.rows, 7);
  assert.equal(R.counts.duplicateRows, 2);
  assert.equal(R.counts.missingId, 1);
  assert.equal(R.counts.invalidId, 1);
  const pa = R.people.find((p) => p.id === a);
  assert.deepEqual(pa.names, ['أحمد علي', 'احمد علي']);
  assert.equal(pa.sources.length, 2);
  assert.equal(R.counts.nameConflicts, 1);
  // manual override wins over detection
  const R2 = C.buildRoster(book, E, { Clinic: { name: 0, id: -1 } });
  assert.equal(R2.people.length, 2);
});

test('normalizeId ignores formatting junk around a number but never accepts letters', () => {
  assert.equal(C.normalizeId("'2034567891"), '2034567891');               // literal apostrophe from an export
  assert.equal(C.normalizeId('‪2034567891‬'), '2034567891');    // invisible direction marks
  assert.equal(C.normalizeId('﻿1023456789'), '1023456789');          // BOM
  assert.equal(C.normalizeId('2,034,567,891'), '2034567891');             // thousands separators
  assert.equal(C.normalizeId('“2034567891”'), '2034567891');              // smart quotes
  assert.equal(C.normalizeId('A12345678'), '');                           // passport stays "not an ID"
});

test('buildRoster: every non-Saudi is counted — none silently dropped (matches the main analyzer)', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['MRN', 'Patient Name', 'Nationality', 'ID Number', 'Age', 'Department', 'Visit Type'],
    ['1001', 'S1', 'Saudi', makeId(1, 1), 40, 'Emergency', 'ER'],
    ['1002', 'S2', 'سعودي', makeId(1, 2), 33, 'Internal Medicine', 'OPD'],
    ['2001', 'N-IQAMA', 'Egyptian', makeId(2, 1), 29, 'Emergency', 'ER'],
    ['2002', 'N-BORDER3', 'Indian', '3123456789', 45, 'Pediatrics', 'OPD'],
    ['2003', 'N-BORDER4', 'Pakistani', '4987654321', 51, 'Emergency', 'ER'],
    ['2004', 'N-PASSPORT', 'Yemeni', 'A12345678', 22, 'Dental', 'OPD'],
    ['2005', 'N-NOID', 'Sudanese', '', 60, 'Emergency', 'ER'],
    ['2006', 'N-APOSTROPHE', 'Syrian', "'" + makeId(2, 7), 37, 'Ortho', 'OPD'],
    ['2007', 'N-GENERIC', 'غير سعودي', makeId(2, 8), 41, 'Emergency', 'ER'],
    ['2008', 'N-NUMBER', 'Filipino', Number(makeId(2, 9)), 30, 'OPD Clinic', 'OPD'],
    ['2009', 'N-SHORT', 'Bangladeshi', '212345678', 26, 'Emergency', 'ER'],
    ['2010', 'N-SPACES', 'Egyptian', makeId(2, 10).replace(/(\d{3})/g, '$1 ').trim(), 35, 'Surgery', 'OPD'],
    ['1001', 'S1', 'Saudi', '', 40, 'Pediatrics', 'OPD'], // same patient (same file no.), a later visit with no ID typed
  ]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'All Patient Visit Report');
  const book = E.readWorkbook(XLSX, XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer', cellDates: true }));
  const R = C.buildRoster(book, E);
  const mainNonSaudi = E.analyze(book).patients.length;
  assert.equal(R.counts.nonsaudi, mainNonSaudi, 'CHI page and main analyzer agree on the non-Saudi count');
  assert.equal(R.counts.nonsaudi, 10);
  assert.equal(R.counts.saudi, 2);
  assert.equal(R.people.length, 7);          // checkable: 2 Saudis + 5 iqamas (apostrophe one no longer lost)
  assert.equal(R.others.length, 5);          // border ×2, passport, empty, 9-digit — listed, not dropped
  assert.ok(R.others.every((p) => p.verifiable === false && p.nat === 'nonsaudi'));
  assert.ok(R.people.some((p) => p.names.includes('N-APOSTROPHE')));
  // the no-ID later visit of file no. 1001 joins the Saudi patient instead of becoming a separate person
  const s1 = R.people.find((p) => p.names.includes('S1'));
  assert.deepEqual(s1.mrns, ['1001']);
  assert.equal(s1.sources.length, 2);
  assert.deepEqual(s1.visit.sort(), ['طوارئ', 'عيادات']);
  assert.equal(s1.age, '40');
  const border = R.others.find((p) => p.names.includes('N-BORDER3'));
  assert.equal(border.idText, '3123456789');
  assert.deepEqual(border.visit, ['عيادات']);
  assert.equal(C.displayId(border), '3123456789');
  assert.ok(!border.id.match(/^\d{10}$/), 'a no-ID record is stored under a key that can never be sent as an ID');
});

test('buildRoster: ID and iqama in separate columns — every row gets the number it really holds', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['MRN', 'Patient Name', 'Nationality', 'National ID', 'Iqama No', 'Passport No', 'Border No', 'ID Expiry Date', 'ID Type'],
    ['1', 'SAUDI', 'Saudi', makeId(1, 1), '', '', '', new Date(2027, 0, 1), 'National ID'],
    ['2', 'IQAMA-COL', 'Egyptian', '', makeId(2, 2), 'P123456', '', new Date(2027, 0, 1), 'Iqama'],
    ['3', 'IQAMA-DOT0', 'Indian', '', makeId(2, 3) + '.0', '', '', '', 'Iqama'],
    ['4', 'BORDER', 'Pakistani', '', '', '', '3123456789', '', 'Border'],
    ['5', 'PASSPORT', 'Yemeni', '', '', 'A7654321', '', '', 'Passport'],
    ['6', 'FILLER', 'Sudanese', 'N/A', 'لا يوجد', '', '', '', ''],
  ]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Visits');
  const book = E.readWorkbook(XLSX, XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer', cellDates: true }));
  const R = C.buildRoster(book, E);
  const used = R.sheets[0].idCols.map((i) => R.sheets[0].headers[i]);
  assert.deepEqual(used, ['National ID', 'Iqama No', 'Passport No', 'Border No']); // not the expiry date, not "ID Type"
  const by = Object.fromEntries([...R.people, ...R.others].map((p) => [p.names[0], p]));
  assert.equal(by['IQAMA-COL'].verifiable, true);            // was wrongly "cannot be checked" when only one column was read
  assert.equal(C.displayId(by['IQAMA-COL']), makeId(2, 2));
  assert.equal(C.displayId(by['IQAMA-DOT0']), makeId(2, 3)); // "…​.0" from a text export is the same iqama
  assert.equal(by['IQAMA-DOT0'].verifiable, true);
  assert.equal(C.displayId(by['BORDER']), '3123456789');
  assert.equal(by['BORDER'].verifiable, false);
  assert.equal(C.displayId(by['PASSPORT']), 'A7654321');
  assert.equal(C.displayId(by['FILLER']), '');               // "N/A" / "لا يوجد" is not a number to copy
  assert.equal(R.counts.unique, 3);
  assert.equal(R.counts.invalidId, 1);                       // the border number is "not an ID/iqama", not "missing"
  assert.equal(C.normalizeId('2123456789.0'), '2123456789');
});

test('buildRoster: iqamas in a column with an unfamiliar name are found by their content; phone/policy columns are not', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['MRN', 'Patient Name', 'Nationality', 'National ID', 'Other Doc No', 'Mobile', 'Policy Number'],
    ['1', 'SAUDI-A', 'Saudi', makeId(1, 11), '', '0551234567', makeId(1, 91)],
    ['2', 'RES-A', 'Egyptian', '', makeId(2, 12), '0551234568', makeId(1, 92)],
    ['3', 'RES-B', 'Indian', '', makeId(2, 13), '0551234569', ''],
    ['4', 'BORDER-A', 'Yemeni', '', '3123456789', '', ''],
  ]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'All Patient Visit Report');
  const book = E.readWorkbook(XLSX, XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' }));
  const R = C.buildRoster(book, E);
  const sh = R.sheets[0];
  assert.deepEqual(sh.idCols.map((i) => sh.headers[i]), ['National ID', 'Other Doc No']);
  const by = Object.fromEntries([...R.people, ...R.others].map((p) => [p.names[0], p]));
  assert.equal(by['RES-A'].verifiable, true);
  assert.equal(C.displayId(by['RES-A']), makeId(2, 12));
  assert.equal(C.displayId(by['RES-B']), makeId(2, 13));
  assert.equal(C.displayId(by['BORDER-A']), '3123456789');
  assert.equal(C.displayId(by['SAUDI-A']), makeId(1, 11));   // the policy number is never taken as the ID
});

test('stats/outcome: numbers CHI cannot take are their own status and do not block completion', () => {
  const recs = [
    { id: '1', result: { outcome: 'active' } },
    { id: '2', state: 'pending' },
    { id: 'X:3123456789', idText: '3123456789', verifiable: false, state: 'pending' },
    { id: 'X:A1', idText: 'A1', verifiable: false, result: { outcome: 'not_found' } }, // entered manually
  ];
  assert.equal(C.outcomeOf(recs[2]), 'unverifiable');
  assert.equal(C.outcomeOf(recs[3]), 'not_found');
  const s = C.stats(recs);
  assert.equal(s.unverifiable, 1);
  assert.equal(s.completion, Math.round((2 / 3) * 1000) / 10); // 2 done of the 3 that can be resolved
  assert.equal(C.OUTCOMES.unverifiable, 'لا يمكن الاستعلام آلياً');
  const rows = C.exportRows([recs[2]]);
  assert.equal(rows[1][1], '3123456789'); // the real number, not the internal key
});

test('buildRoster on CSV input', () => {
  const id = makeId(1, 999);
  const wb = XLSX.read(`الاسم,رقم الإقامة\nسارة,${id}\n`, { type: 'string' });
  const R = C.buildRoster(E.readWorkbook(XLSX, wb), E);
  assert.equal(R.people.length, 1);
  assert.equal(R.people[0].name, 'سارة');
});

test('normalizeResult accepts only the backend contract, never fills fields', () => {
  const r = C.normalizeResult({ found: true, status: 'active', fields: { insurer: ' بوبا ', policyNumber: '', other: 'x' }, extra: [{ label: 'الشبكة', value: 'A' }, { label: 'x', value: '' }], source: 'gateway' });
  assert.deepEqual(r.fields, { insurer: 'بوبا' });
  assert.equal(r.extra.length, 1);
  assert.equal(r.outcome, 'active');
  assert.equal(C.normalizeResult({ found: false }).outcome, 'not_found');
  assert.equal(C.normalizeResult({ found: true, status: 'inactive' }).outcome, 'expired');
  assert.throws(() => C.normalizeResult({ insurer: 'x' }), /invalid-result/);
  assert.throws(() => C.normalizeResult(null), /invalid-result/);
});

test('stats and exportRows', () => {
  const recs = [
    { id: '1', name: 'a', result: C.normalizeResult({ found: true, status: 'active', fields: { insurer: 'X', policyNumber: 'P1', startDate: '2026-01-01', endDate: '2026-12-31', status: 'ساري' } }), checkedAt: '2026-12-09T10:00:00Z' },
    { id: '2', name: 'b', result: C.normalizeResult({ found: false }), checkedAt: '2026-12-09T10:00:00Z' },
    { id: '3', name: 'c', state: 'failed' },
    { id: '4', name: 'd', state: 'pending' },
  ];
  const s = C.stats(recs);
  assert.deepEqual([s.total, s.active, s.not_found, s.failed, s.pending, s.succeeded, s.completion], [4, 1, 1, 1, 1, 2, 50]);
  const rows = C.exportRows(recs);
  assert.equal(rows[0].length, 10);
  assert.deepEqual(rows[1], ['a', '1', 'X', 'P1', 'ساري', '2026-01-01', '2026-12-31', 'تأمين ساري', '2026-12-09T10:00:00Z', 'مجلس الضمان الصحي (ربط رسمي)']);
  assert.equal(rows[3][7], 'فشل الاستعلام');
  assert.equal(rows[4][2], '');
});

test('manualResult: builds a result from an employee lookup, cleans fields, tags source', () => {
  const r = C.manualResult({ outcome: 'active', fields: { insurer: ' بوبا ', policyNumber: 'P9', junk: 'x', endDate: '' } });
  assert.equal(r.found, true);
  assert.equal(r.outcome, 'active');
  assert.deepEqual(r.fields, { insurer: 'بوبا', policyNumber: 'P9' });
  assert.equal(r.manual, true);
  assert.equal(r.operator, undefined); // operator field removed
  assert.match(r.source, /يدوي/);
  const nf = C.manualResult({ outcome: 'not_found', fields: { insurer: 'ignored' } });
  assert.equal(nf.found, false);
  assert.deepEqual(nf.fields, {}); // nothing kept when there is no insurance
  assert.equal(C.manualResult({ outcome: 'expired' }).outcome, 'expired');
  assert.throws(() => C.manualResult({ outcome: 'active_unknown_status' }), /invalid-outcome/);
  // a manual record flows through outcome/stats/export like any other
  const rec = { id: '1', name: 'ن', result: r, checkedAt: '2026-12-09T10:00:00Z' };
  assert.equal(C.outcomeOf(rec), 'active');
  assert.equal(C.stats([rec]).succeeded, 1);
  assert.equal(C.exportRows([rec])[1].at(-1), 'إدخال يدوي من الموظف'); // last column is the data source
  assert.equal(C.exportRows([rec])[0].length, 10); // operator column removed
});

test('parseResultText: sorts a pasted official result into fields without inventing anything', () => {
  // colon-separated Arabic block (active)
  const a = C.parseResultText(`نتيجة الاستعلام\nاسم المؤمن له: محمد علي\nشركة التأمين: بوبا العربية\nرقم الوثيقة: P-12345\nحالة التأمين: ساري\nتاريخ البداية: 01/01/2026\nتاريخ الانتهاء: 31/12/2026\nالفئة: A\nالشبكة الطبية: الشبكة الذهبية`);
  assert.equal(a.outcome, 'active');
  assert.equal(a.fields.insurer, 'بوبا العربية');
  assert.equal(a.fields.policyNumber, 'P-12345');
  assert.equal(a.fields.endDate, '31/12/2026');
  assert.equal(a.fields.class, 'A');
  assert.equal(a.fields.network, 'الشبكة الذهبية'); // "الشبكة الطبية" matched, not the bare "الشبكة"
  assert.ok(a.matched.includes('insurer') && a.matched.includes('memberName'));

  // tab-separated (copied table), status expired
  const b = C.parseResultText('شركة التأمين\tالتعاونية\nحالة الوثيقة\tمنتهي\nرقم الوثيقة\tX9');
  assert.equal(b.outcome, 'expired');
  assert.equal(b.fields.insurer, 'التعاونية');
  assert.equal(b.fields.policyNumber, 'X9');

  // label line then value line
  const c = C.parseResultText('Insurance company\nAXA Cooperative\nPolicy number\nPOL-7\nStatus\nActive');
  assert.equal(c.fields.insurer, 'AXA Cooperative');
  assert.equal(c.fields.policyNumber, 'POL-7');
  assert.equal(c.outcome, 'active');

  // no insurance message → not_found, no fields invented
  const d = C.parseResultText('ليس لديك تأمين صحي او تم ادخال رقم هوية/ اقامة خاطئ');
  assert.equal(d.outcome, 'not_found');
  assert.deepEqual(d.fields, {});

  // outcome inferred from end date when status is absent
  const past = C.parseResultText('شركة التأمين: ميدغلف\nتاريخ الانتهاء: 01/01/2020');
  assert.equal(past.outcome, 'expired');
  const future = C.parseResultText('شركة التأمين: ميدغلف\nتاريخ الانتهاء: 01/01/2099');
  assert.equal(future.outcome, 'active');

  // nothing recognisable → empty, outcome null (employee fills it in)
  const e = C.parseResultText('بلا عنوان واضح\n123 456');
  assert.equal(e.outcome, null);
  assert.deepEqual(e.fields, {});

  // a parsed paste feeds manualResult unchanged
  const r = C.manualResult({ outcome: a.outcome, fields: a.fields });
  assert.equal(r.fields.insurer, 'بوبا العربية');
});

test('parseResultText: harder real-world layouts fill every clear field', () => {
  // (1) "label value" on one line, no colon, no tab (common when copying a rendered table)
  const g = C.parseResultText('شركة التأمين بوبا العربية\nرقم الوثيقة POL-55\nتاريخ بداية التأمين 01/01/2026\nتاريخ نهاية التأمين 31/12/2026\nحالة التأمين ساري\nفئة التأمين A');
  assert.equal(g.fields.insurer, 'بوبا العربية');
  assert.equal(g.fields.policyNumber, 'POL-55');
  assert.equal(g.fields.startDate, '01/01/2026');
  assert.equal(g.fields.endDate, '31/12/2026');
  assert.equal(g.fields.class, 'A');
  assert.equal(g.outcome, 'active');

  // (2) column layout: a block of labels, then a block of values (copied column-by-column)
  const h = C.parseResultText('شركة التأمين\nرقم الوثيقة\nتاريخ البداية\nتاريخ الانتهاء\nحالة التأمين\nالتعاونية\nX-9\n01/02/2026\n31/01/2027\nساري');
  assert.equal(h.fields.insurer, 'التعاونية');
  assert.equal(h.fields.policyNumber, 'X-9');
  assert.equal(h.fields.startDate, '01/02/2026');
  assert.equal(h.fields.endDate, '31/01/2027');
  assert.equal(h.outcome, 'active');

  // (3) alternate label wording for the dates (صلاحية / اشتراك variants)
  const k = C.parseResultText('تاريخ بداية الصلاحية: 2026-03-01\nتاريخ انتهاء الصلاحية: 2026-09-30\nحالة الاشتراك: منتهي');
  assert.equal(k.fields.startDate, '2026-03-01');
  assert.equal(k.fields.endDate, '2026-09-30');
  assert.equal(k.outcome, 'expired');

  // a lone generic English word must not swallow an unrelated value
  const j = C.parseResultText('to be confirmed by the clinic');
  assert.equal(j.fields.endDate, undefined);
});

test('parseResultText: PDF-reconstructed lines (label<TAB>value, word spaces lost) still sort', () => {
  // what pdfToText emits when a PDF drops the spaces between words; synthetic values only
  const r = C.parseResultText('اسمشركةالتأمين\tشركة نموذجية للتأمين\nرقمبوليصةالتأمين\t30000001\nتاريخالرفع\t2026-03-29\nتاريخانتهاء التأمين\t2027-03-28\nنسبةالتحمل\t20%\nرقمالمشترك\t002000000009001');
  assert.equal(r.fields.insurer, 'شركة نموذجية للتأمين');
  assert.equal(r.fields.policyNumber, '30000001');
  assert.equal(r.fields.startDate, '2026-03-29');
  assert.equal(r.fields.endDate, '2027-03-28');
  const ex = Object.fromEntries(r.extra.map((e) => [e.label, e.value]));
  assert.equal(ex['نسبة التحمل'], '20%');
  assert.equal(ex['رقم المشترك'], '002000000009001');
  // the space-insensitive fallback only matches whole labels: an unrelated glued label fills nothing
  const u = C.parseResultText('رقمالجوال\t0500000000');
  assert.deepEqual(u.fields, {});
  assert.equal(u.extra.length, 0);
});

test('parseResultText: a real CHI result copied whole sorts correctly', () => {
  // Exactly what the employee gets when they select-all and copy the official CHI check-insurance result
  // (label line, then value line; section headings البيانات الشخصية / بيانات التغطية are NOT fields;
  //  the insurer value spans an Arabic line then an English line; رقم المشترك must not hijack رقم بوليصة التأمين).
  // synthetic values only — the real layout/labels, but no real patient's numbers in the repo
  const r = C.parseResultText(`البيانات الشخصية
رقم بطاقة الأحوال / الإقامة
2000000009
الجنس
ذكر / Male
نوع المشترك
مشترك أساسي / Main
رقم المشترك
002000000009001
بيانات التغطية
اسم شركة التأمين
شركة ملاذ النموذجية للتأمين
Sample Cooperative Insurance Co.
الشبكة الطبية
11
رقم بوليصة التأمين
30000001
الفئة
mb4s
نسبة التحمل
20 %
حدود التغطية
300
تاريخ الرفع
2026-03-29
تاريخ انتهاء التأمين
2027-03-28`);
  assert.equal(r.outcome, 'active');
  assert.equal(r.fields.insurer, 'شركة ملاذ النموذجية للتأمين');
  assert.equal(r.fields.network, '11');
  assert.equal(r.fields.policyNumber, '30000001');       // the policy number, not رقم المشترك
  assert.equal(r.fields.class, 'mb4s');
  assert.equal(r.fields.coverage, '300');                 // حدود التغطية value, not the بيانات التغطية heading
  assert.equal(r.fields.startDate, '2026-03-29');
  assert.equal(r.fields.endDate, '2027-03-28');
  // the two section headings never leak into a field value
  for (const k of Object.keys(r.fields)) { assert.notEqual(r.fields[k], 'بيانات التغطية'); assert.notEqual(r.fields[k], 'البيانات الشخصية'); }
  // secondary fields the grid has no column for are preserved as labelled extras
  const ex = Object.fromEntries(r.extra.map((e) => [e.label, e.value]));
  assert.equal(ex['الجنس'], 'ذكر / Male');
  assert.equal(ex['نوع المشترك'], 'مشترك أساسي / Main');
  assert.equal(ex['رقم المشترك'], '002000000009001');
  assert.equal(ex['نسبة التحمل'], '20 %');
});

/* ------------------------------ queue ------------------------------ */
function fakeClock() {
  let now = 0; const timers = [];
  return {
    now: () => now,
    sleep: (ms) => new Promise((r) => timers.push({ at: now + ms, r })),
    async run() {
      for (let i = 0; i < 10000; i++) {
        await new Promise((r) => setImmediate(r));
        if (!timers.length) return;
        timers.sort((a, b) => a.at - b.at);
        const t = timers.shift(); now = Math.max(now, t.at); t.r();
      }
    },
  };
}

test('queue: order, no duplicate keys, concurrency cap, min interval', async () => {
  const clk = fakeClock();
  let running = 0, peak = 0; const starts = [], seen = [];
  const q = new C.VerifyQueue({
    concurrency: 2, minIntervalMs: 100, now: clk.now, sleep: clk.sleep, random: () => 0.5,
    worker: async (it) => { running++; peak = Math.max(peak, running); starts.push(clk.now()); seen.push(it.key); await clk.sleep(50); running--; return it.key; },
  });
  q.add([{ key: 'a' }, { key: 'b' }, { key: 'a' }, { key: 'c' }, { key: 'd' }]);
  const p = q.start(); await clk.run(); await p;
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
  assert.ok(peak <= 2);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 100);
});

test('queue: retries retryable errors with back-off, gives up after maxAttempts, permanent errors not retried', async () => {
  const clk = fakeClock();
  const tries = {}; const fails = []; const done = [];
  const q = new C.VerifyQueue({
    concurrency: 1, minIntervalMs: 0, maxAttempts: 3, baseDelayMs: 1000, now: clk.now, sleep: clk.sleep, random: () => 0.5,
    worker: async (it) => {
      tries[it.key] = (tries[it.key] || 0) + 1;
      if (it.key === 'flaky' && tries[it.key] < 2) throw C.errorFromResponse(502, {});
      if (it.key === 'down') throw C.errorFromResponse(500, {});
      if (it.key === 'bad') throw C.errorFromResponse(400, { code: 'INVALID_ID' });
      return 'ok';
    },
    hooks: { onDone: (it) => done.push(it.key), onFail: (it, e, willRetry) => fails.push([it.key, willRetry]) },
  });
  q.add([{ key: 'flaky' }, { key: 'down' }, { key: 'bad' }]);
  const p = q.start(); await clk.run(); await p;
  assert.deepEqual(done, ['flaky']);
  assert.equal(tries.down, 3);
  assert.equal(tries.bad, 1);
  assert.deepEqual(fails.filter((f) => f[0] === 'down').map((f) => f[1]), [true, true, false]);
  assert.deepEqual(fails.filter((f) => f[0] === 'bad'), [['bad', false]]);
});

test('queue: 429 honours Retry-After', async () => {
  const clk = fakeClock(); const at = [];
  let n = 0;
  const q = new C.VerifyQueue({
    concurrency: 1, minIntervalMs: 0, baseDelayMs: 10, now: clk.now, sleep: clk.sleep, random: () => 0.5,
    worker: async () => { at.push(clk.now()); if (n++ === 0) throw C.errorFromResponse(429, {}, '7'); return 1; },
  });
  q.add([{ key: 'x' }]);
  const p = q.start(); await clk.run(); await p;
  assert.equal(at[1] - at[0], 7000);
});

test('queue: not-configured is fatal, stops the run and keeps the item for resume', async () => {
  const clk = fakeClock();
  let configured = false; const done = []; let fatal = null;
  const q = new C.VerifyQueue({
    concurrency: 1, minIntervalMs: 0, now: clk.now, sleep: clk.sleep,
    worker: async (it) => { if (!configured) throw C.errorFromResponse(503, { code: 'CHI_NOT_CONFIGURED' }); return it.key; },
    hooks: { onDone: (it) => done.push(it.key), onFatal: (e) => { fatal = e; } },
  });
  q.add([{ key: '1' }, { key: '2' }]);
  let p = q.start(); await clk.run(); await p;
  assert.equal(fatal.code, 'CHI_NOT_CONFIGURED');
  assert.equal(done.length, 0);
  assert.equal(q.pending, 2);
  configured = true;
  p = q.start(); await clk.run(); await p;
  assert.deepEqual(done, ['1', '2']);
});

test('queue: pause stops new requests, start resumes', async () => {
  const clk = fakeClock(); const done = [];
  const q = new C.VerifyQueue({ concurrency: 1, minIntervalMs: 0, now: clk.now, sleep: clk.sleep, worker: async (it) => { await clk.sleep(10); return it.key; }, hooks: { onDone: (it) => { done.push(it.key); if (it.key === 'a') q.pause(); } } });
  q.add([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
  q.start(); await clk.run();
  assert.deepEqual(done, ['a']);
  const p = q.start(); await clk.run(); await p;
  assert.deepEqual(done, ['a', 'b', 'c']);
});

/* ------------------------------ backend handlers ------------------------------ */
function mockRes() {
  return { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; }, get json() { return JSON.parse(this.body); } };
}
const req = (body, headers = {}) => ({ method: 'POST', headers, body });

test('no provider configured → status says so, verify answers 503 CHI_NOT_CONFIGURED', async () => {
  assert.equal(getProvider({}), null);
  assert.equal(getProvider({ CHI_PROVIDER: 'gateway' }), null); // incomplete config is still "not configured"
  assert.equal(getProvider({ CHI_PROVIDER: 'gateway', CHI_GATEWAY_URL: 'http://plain', CHI_GATEWAY_TOKEN: 't' }), null); // https only
  const env = {};
  const res = mockRes();
  await makeStatusHandler({ getProvider, env })({ method: 'GET', headers: {} }, res);
  assert.equal(res.json.configured, false);
  assert.match(res.json.message, /غير متاح/);
  const r2 = mockRes();
  await makeVerifyHandler({ getProvider, env })(req({ idNumber: makeId(1, 5) }), r2);
  assert.equal(r2.statusCode, 503);
  assert.equal(r2.json.code, 'CHI_NOT_CONFIGURED');
});

test('verify: access key, ID validation, masked logs, upstream errors', async () => {
  const id = makeId(2, 4242);
  const calls = [];
  const provider = { name: 'test', limits: { concurrency: 1, minIntervalMs: 0 }, async verify(x) { calls.push(x); if (x === makeId(1, 429)) throw Object.assign(new Error('busy'), { httpStatus: 429, retryAfter: 3 }); return { found: true, status: 'active', fields: { insurer: 'X' }, source: 'test' }; } };
  const env = { PLATFORM_ACCESS_KEY: 'secret-key' };
  const h = makeVerifyHandler({ getProvider: () => provider, env, now: () => new Date('2026-12-09T08:00:00Z') });
  const logs = []; const orig = console.log; console.log = (s) => logs.push(s);
  try {
    let r = mockRes(); await h(req({ idNumber: id }), r);
    assert.equal(r.statusCode, 401);
    r = mockRes(); await h(req({ idNumber: id }, { 'x-platform-key': 'wrong' }), r);
    assert.equal(r.statusCode, 401);
    r = mockRes(); await h(req({ idNumber: '3000000000' }, { 'x-platform-key': 'secret-key' }), r);
    assert.equal(r.statusCode, 400);
    r = mockRes(); await h(req({ idNumber: id }, { 'x-platform-key': 'secret-key' }), r);
    assert.equal(r.statusCode, 200);
    assert.equal(r.json.found, true);
    assert.equal(r.json.checkedAt, '2026-12-09T08:00:00.000Z');
    assert.equal(r.headers['cache-control'], 'no-store');
    r = mockRes(); await h(req({ idNumber: makeId(1, 429) }, { 'x-platform-key': 'secret-key' }), r);
    assert.equal(r.statusCode, 429);
    assert.equal(r.headers['retry-after'], '3');
  } finally { console.log = orig; }
  assert.deepEqual(calls, [id, makeId(1, 429)]);
  const all = logs.join('\n');
  assert.ok(!all.includes(id), 'full ID must never appear in logs');
  assert.ok(all.includes(id.slice(-4)));
});

test('verify: missing access key on server is refused', async () => {
  const provider = { name: 't', limits: {}, verify: async () => ({ found: false }) };
  const r = mockRes();
  const orig = console.log; console.log = () => {};
  try { await makeVerifyHandler({ getProvider: () => provider, env: {} })(req({ idNumber: makeId(1, 1) }, { 'x-platform-key': '' }), r); } finally { console.log = orig; }
  assert.equal(r.statusCode, 503);
  assert.equal(r.json.code, 'ACCESS_NOT_CONFIGURED');
});

test('gateway adapter: contract check and error mapping', async () => {
  const env = { CHI_PROVIDER: 'gateway', CHI_GATEWAY_URL: 'https://gw.example.internal/verify', CHI_GATEWAY_TOKEN: 'tok' };
  const sent = [];
  const okFetch = async (url, opt) => { sent.push({ url, opt }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ found: false, source: 'gw' }) }; };
  const p = getProvider(env, okFetch);
  assert.equal(p.name, 'gateway');
  const r = await p.verify('1000000000');
  assert.equal(r.found, false);
  assert.equal(sent[0].opt.headers.Authorization, 'Bearer tok');
  const bad = getProvider(env, async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ insurer: 'x' }) }));
  await assert.rejects(bad.verify('1000000000'), /invalid-response/);
  const busy = getProvider(env, async () => ({ ok: false, status: 429, headers: { get: () => '9' }, json: async () => ({}) }));
  await assert.rejects(busy.verify('1000000000'), (e) => e.httpStatus === 429 && e.retryAfter === 9);
});
