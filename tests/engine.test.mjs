// Run with: npm test   (uses the synthetic sample and its ground truth)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx-js-style');
const E = require('../js/engine.js');

const buf = readFileSync(new URL('../samples/sample_hospital_visits.xlsx', import.meta.url));
const expected = JSON.parse(readFileSync(new URL('../samples/sample_expected.json', import.meta.url), 'utf8'));
const book = E.readWorkbook(XLSX, XLSX.read(buf, { type: 'buffer', cellDates: true }));
const res = E.analyze(book);

test('every record is accounted for (reconciliation)', () => {
  const s = res.stats;
  assert.equal(s.totalRows, expected.total_rows);
  assert.equal(s.saudiRows, expected.saudi_rows);
  assert.equal(s.nonSaudiRows, expected.non_saudi_rows);
  assert.equal(s.unknownNatRows, expected.unknown_rows);
  assert.ok(s.reconciled);
  assert.equal(s.repeatedHeaderRows, 1);
});

test('extracts exactly the non-Saudi patients, keyed by MRN with leading zeros kept', () => {
  const mrns = res.patients.map((p) => p.mrn).sort();
  assert.deepEqual(mrns, expected.non_saudi_mrns);
  assert.equal(res.stats.patients, expected.non_saudi_patients);
  assert.ok(mrns.every((m) => m.startsWith('0')));
});

test('no Saudi row leaks into the results', () => {
  for (const v of res.visits) assert.notEqual(E.classifyNationality(v.natRaw).cls, 'saudi');
});

test('no visit is lost when a patient has several visits', () => {
  const sum = res.patients.reduce((a, p) => a + p.visitCount, 0);
  assert.equal(sum, res.visits.length);
  assert.equal(res.visits.length, expected.non_saudi_rows);
});

test('patients with the same name but different MRN are NOT merged', () => {
  const [a, b] = expected.same_name_mrns;
  const pa = res.patients.find((p) => p.mrn === a);
  const pb = res.patients.find((p) => p.mrn === b);
  assert.ok(pa && pb && pa !== pb);
  assert.equal(pa.name, pb.name);
});

test('nationality spelling variants are unified', () => {
  const got = Object.fromEntries(res.nationalities.map((n) => [n.name, n.patients]));
  assert.deepEqual(got, expected.by_nat_patients);
});

test('insurer spelling variants are unified', () => {
  const got = Object.fromEntries(res.insurance.filter((e) => e.kind === 'insured').map((e) => [e.name, e.patientCount]));
  assert.deepEqual(got, expected.by_ins_patients);
  const noIns = res.patients.filter((p) => !p.hasInsurance).map((p) => p.mrn).sort();
  assert.deepEqual(noIns, expected.cash_or_missing_mrns);
});

test('all original columns are kept', () => {
  // recognised fields are unified across sheets (Arabic + English headers -> one column); everything else kept as-is
  for (const h of ['اسم المريض', 'رقم الملف الطبي (MRN)', 'رقم بوليصة التأمين', 'Room', 'ملاحظات', 'م', 'Ward']) assert.ok(res.columns.includes(h), h);
  assert.ok(!res.columns.includes('Patient Name') && !res.columns.includes('MRN'));
  // every patient has a name, also those only seen on the English-header sheet
  assert.ok(res.patients.every((p) => p.merged['اسم المريض']));
});

test('nationality classifier edge cases', () => {
  const c = (x) => E.classifyNationality(x).cls;
  assert.equal(c('غير سعودي'), 'nonsaudi');
  assert.equal(c('Non-Saudi'), 'nonsaudi');
  assert.equal(c('السعودية'), 'saudi');
  assert.equal(c('KSA'), 'saudi');
  assert.equal(c(''), 'unknown');
  assert.equal(c('مواطن'), 'unknown');
  assert.equal(E.classifyNationality('Egyptian / مصري').canon, 'مصر');
});

test('manual nationality override is honoured', () => {
  const r2 = E.analyze(book, { natOverrides: { [E.normText('مواطن')]: 'saudi' } });
  assert.ok(r2.stats.unknownNatRows < res.stats.unknownNatRows);
  assert.equal(r2.stats.saudiRows + r2.stats.nonSaudiRows + r2.stats.unknownNatRows, r2.stats.totalRows);
});

test('Excel report builds with all required sheets and round-trips', () => {
  const wb = E.buildReport(XLSX, res, { fileName: 'sample.xlsx' });
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const back = XLSX.read(out, { type: 'buffer' });
  for (const n of ['1-المرضى غير السعوديين', '2-حسب شركة التأمين', '3-حسب القسم', '4-تفاصيل الزيارات', '5-بدون تأمين', '6-بيانات ناقصة', '7-الإحصائيات']) assert.ok(back.SheetNames.includes(n), n);
  const rows = XLSX.utils.sheet_to_json(back.Sheets['1-المرضى غير السعوديين']);
  assert.equal(rows.length, expected.non_saudi_patients);
  const visits = XLSX.utils.sheet_to_json(back.Sheets['4-تفاصيل الزيارات']);
  assert.equal(visits.length, expected.non_saudi_rows);
  // MRN stays text with its leading zero
  assert.ok(String(rows[0]['رقم الملف الطبي (MRN)']).startsWith('0'));
  // numbers on the statistics sheet must stay numbers (not dates)
  const statsRows = XLSX.utils.sheet_to_json(back.Sheets['7-الإحصائيات'], { header: 1 });
  const total = statsRows.find((r) => r[0] === 'إجمالي السجلات التي تمت مراجعتها');
  assert.equal(total[1], expected.total_rows);
});

test('AI context never contains patient identifiers', () => {
  const ctx = JSON.stringify(E.aiContext(res)) + E.aiSystemPrompt(res);
  for (const p of res.patients) {
    assert.ok(!ctx.includes(p.mrn), 'MRN leaked: ' + p.mrn);
    if (p.idNumber) assert.ok(!ctx.includes(p.idNumber), 'ID leaked');
    if (p.name) assert.ok(!ctx.includes(p.name), 'name leaked: ' + p.name);
  }
  for (const v of res.visits) if (v.f.mobile) assert.ok(!ctx.includes(v.f.mobile), 'mobile leaked');
});

test('AI queries are validated and computed locally', () => {
  const egypt = res.nationalities.find((n) => n.name === 'مصر');
  const q = E.runAiQuery(res, { nationality: 'مصر' });
  assert.equal(q.patients.length, egypt.patients);
  assert.equal(q.visits.length, egypt.visits);
  const q2 = E.runAiQuery(res, { nationality: 'مصر', insurer: 'بوبا العربية', insuranceState: 'مؤمَّن' });
  const manual = res.patients.filter((p) => p.visits.some((v) => v.nat.canon === 'مصر' && v.insName === 'بوبا العربية'));
  assert.equal(q2.patients.length, manual.length);
  const bad = E.runAiQuery(res, { nationality: 'المريخ', foo: 1 });
  assert.equal(bad.errors.length, 2);
});

test('AI reply parser tolerates fences and plain text', () => {
  assert.deepEqual(E.parseAiReply('```json\n{"answer":"x","query":{"nationality":"مصر"}}\n```'), { answer: 'x', query: { nationality: 'مصر' } });
  assert.deepEqual(E.parseAiReply('مرحبا'), { answer: 'مرحبا', query: null });
  assert.equal(E.parseAiReply('{"answer":"y","query":{}}').query, null);
});
