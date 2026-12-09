'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { normalizeQueryValue, parseUpload, buildQueue, suggestIdColumn } = require('../../src/input/excel-reader');

test('توحيد قيمة الاستعلام', () => {
  assert.equal(normalizeQueryValue('١٠١٢٣٤٥٦٧٨'), '1012345678');
  assert.equal(normalizeQueryValue(' 1012-345 678 '), '1012345678');
  assert.equal(normalizeQueryValue('1012345678.0'), '1012345678');
  assert.equal(normalizeQueryValue(1012345678), '1012345678');
  assert.equal(normalizeQueryValue(null), '');
});

test('قراءة xlsx: عنوان مدمج، عناوين مكررة، أرقام كقيم رقمية', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  ws.addRow(['تقرير']); ws.mergeCells('A1:D1');
  ws.addRow(['الاسم', 'رقم الهوية', 'الجوال', 'الاسم']);
  ws.addRow(['أ', 1012345678, '0500000000', 'x']);
  ws.addRow(['ب', '2012345678', '0500000001', 'y']);
  const sheets = await parseUpload(Buffer.from(await wb.xlsx.writeBuffer()), 'a.xlsx');
  assert.deepEqual(sheets[0].headers, ['الاسم', 'رقم الهوية', 'الجوال', 'الاسم (2)']);
  assert.equal(sheets[0].rowCount, 2);
  assert.equal(sheets[0].rows[0].values['رقم الهوية'], '1012345678');
  assert.equal(sheets[0].suggestedColumn, 'رقم الهوية');
});

test('قراءة CSV', async () => {
  const sheets = await parseUpload(Buffer.from('﻿id,name\n1012345678,a\n2012345678,b\n'), 'x.csv');
  assert.equal(sheets[0].rowCount, 2);
  assert.equal(sheets[0].suggestedColumn, 'id');
});

test('بناء الطابور: إزالة التكرار وتمييز الفارغ وغير الصالح', () => {
  const rows = [
    { rowNumber: 2, values: { id: '1012345678' } },
    { rowNumber: 3, values: { id: '١٠١٢٣٤٥٦٧٨' } }, // نفس الرقم بأرقام عربية = مكرر
    { rowNumber: 4, values: { id: '' } },
    { rowNumber: 5, values: { id: '123' } },
    { rowNumber: 6, values: { id: '2012345678' } },
  ];
  const q = buildQueue(rows, 'id', { validate: '^[12]\\d{9}$' });
  assert.equal(q.items.length, 4);
  assert.deepEqual(q.duplicates, [{ rowNumber: 3, queryValue: '1012345678', firstRowNumber: 2 }]);
  assert.equal(q.invalid, 2);
  assert.deepEqual(q.items.filter((i) => i.status === 'pending').map((i) => i.queryValue), ['1012345678', '2012345678']);
});

test('اقتراح العمود يفضّل اسم عمود الهوية على الجوال', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ values: { 'رقم الجوال': '05' + String(10000000 + i), 'رقم الهوية': String(1000000000 + i) } }));
  assert.equal(suggestIdColumn(['رقم الجوال', 'رقم الهوية'], rows), 'رقم الهوية');
});
