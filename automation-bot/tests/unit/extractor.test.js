'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { extractFields, detectOutcome } = require('../../src/extract/result-extractor');
const { resolveInputValues } = require('../../src/actions/form-filler');

const site = (results) => ({ timing: { resultTimeoutMs: 1500 }, auth: {}, captcha: {}, results });

test('استخراج النتائج بثلاث طرق عرض مختلفة واكتشاف الحالة', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();

  await page.setContent(`<div id="r"><dl><dt>الحالة:</dt><dd> سارية </dd><dt>الشركة</dt><dd>شركة أ</dd><dt>تاريخ الانتهاء</dt><dd>—</dd></dl></div>`);
  let s = site({ success: 'css:#r dl', container: 'css:#r', mode: 'keyValue', fields: { queryStatus: { label: 'الحالة' }, entityName: { label: 'الشركة' }, expiryDate: { label: 'تاريخ الانتهاء', emptyValues: ['—'] } } });
  assert.deepEqual(await detectOutcome(page, s), { kind: 'success' });
  assert.deepEqual(await extractFields(page, s, { queryValue: '1' }), { queryStatus: 'سارية', entityName: 'شركة أ', expiryDate: '' });

  await page.setContent(`<table id="t"><thead><tr><th>الرقم</th><th>الجهة</th><th>الحالة</th></tr></thead><tbody>
    <tr><td>111</td><td>أ</td><td>نشط</td></tr><tr><td>222</td><td>ب</td><td>منتهي</td></tr></tbody></table>`);
  s = site({ success: 'css:#t', container: 'css:#t', mode: 'table', table: { rowMatchColumn: 'الرقم' }, fields: { entityName: { column: 'الجهة' }, queryStatus: { column: 'الحالة' } } });
  assert.deepEqual(await extractFields(page, s, { queryValue: '222' }), { entityName: 'ب', queryStatus: 'منتهي' });

  await page.setContent(`<section><span class="st">الحالة: فعّال</span><b id="co">مؤسسة ج</b></section>`);
  s = site({ success: 'css:section', mode: 'selectors', fields: { queryStatus: { locator: 'css:.st', regex: 'الحالة:\\s*(.+)' }, entityName: { locator: { by: 'id', value: 'co' } } } });
  assert.deepEqual(await extractFields(page, s, { queryValue: '' }), { queryStatus: 'فعّال', entityName: 'مؤسسة ج' });

  await page.setContent(`<p class="none">لا توجد بيانات</p>`);
  s = site({ success: 'css:#nothing', notFound: { by: 'text', value: 'لا توجد بيانات' }, errors: [{ type: 'transient', locator: 'css:.down' }] });
  assert.equal((await detectOutcome(page, s)).kind, 'not_found');
  await page.setContent(`<p class="down">الخدمة متوقفة</p>`);
  assert.deepEqual(await detectOutcome(page, s), { kind: 'error', errorType: 'transient', message: 'الخدمة متوقفة' });
  await page.setContent(`<p>صفحة فارغة</p>`);
  await assert.rejects(detectOutcome(page, s), (e) => e.type === 'timeout');
});

test('حساب قيم الحقول: query / column / static والتحقق', () => {
  const s = { inputs: [
    { key: 'id', source: 'query', validate: '^\\d{3}$', validateMessage: 'ثلاثة أرقام' },
    { key: 'dob', source: 'column', column: 'تاريخ الميلاد' },
    { key: 'type', source: 'static', value: 'coverage' },
  ] };
  assert.deepEqual(resolveInputValues(s, { queryValue: '123', row: { 'تاريخ الميلاد': '1990-01-01' } }), { id: '123', dob: '1990-01-01', type: 'coverage' });
  assert.throws(() => resolveInputValues(s, { queryValue: '12', row: { 'تاريخ الميلاد': 'x' } }), /ثلاثة أرقام/);
  assert.throws(() => resolveInputValues(s, { queryValue: '123', row: {} }), (e) => e.type === 'validation');
});
