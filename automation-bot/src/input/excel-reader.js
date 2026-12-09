'use strict';
/**
 * طريقة قراءة البيانات: قراءة ملف Excel/CSV بالكامل، اكتشاف صف العناوين،
 * اقتراح عمود رقم الهوية/الاستعلام، توحيد القيم، وإزالة التكرار.
 */
const ExcelJS = require('exceljs');
const { Readable } = require('node:stream');

function cellToString(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return cellToString(v.result);
    if (v.text != null) return String(v.text);
    if (v.error) return '';
  }
  return String(v);
}

const ARABIC_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

/** توحيد قيمة الاستعلام: أرقام عربية→لاتينية، إزالة المسافات والشرطات، ومعالجة "1012345678.0" */
function normalizeQueryValue(raw) {
  let s = String(raw ?? '').replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGITS[d]).replace(/[‎‏‪-‮]/g, '').trim();
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  if (/^\d(\.\d+)?e\+\d+$/i.test(s)) s = BigInt(Math.round(Number(s))).toString();
  if (/^[\d\s-]+$/.test(s)) s = s.replace(/[\s-]/g, '');
  return s;
}

async function loadWorkbook(buffer, fileName = '') {
  const wb = new ExcelJS.Workbook();
  if (/\.csv$/i.test(fileName)) {
    const text = buffer.toString('utf8').replace(/^﻿/, '');
    await wb.csv.read(Readable.from([text]), { parserOptions: { delimiter: text.split('\n')[0].includes(';') && !text.split('\n')[0].includes(',') ? ';' : ',' } });
  } else {
    await wb.xlsx.load(buffer);
  }
  return wb;
}

/** قراءة كل الصفوف من ورقة: يرجع العناوين وصفوفاً كـ {rowNumber, values{عنوان: قيمة}} */
function readSheet(ws) {
  const raw = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const vals = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      // الخلايا المدمجة: القيمة في الخلية الأولى فقط (لا نكررها في بقية الخلايا)
      const slave = cell.isMerged && cell.master && cell.master.address !== cell.address;
      vals[col - 1] = slave ? '' : cellToString(cell.value).trim();
    });
    if (vals.some((v) => v)) raw.push({ rowNumber, vals });
  });
  if (!raw.length) return { headers: [], rows: [], headerRow: null };
  // صف العناوين: من أول 10 صفوف، الصف الذي يحتوي أكبر عدد من النصوص غير الرقمية (يتجاوز عنوان التقرير إن وُجد)
  const textCount = (r) => new Set(r.vals.filter((v) => v && !/^[\d\s.,/-]+$/.test(v))).size;
  let hIdx = 0;
  raw.slice(0, 10).forEach((r, i) => { if (textCount(r) > textCount(raw[hIdx])) hIdx = i; });
  const headerVals = raw[hIdx].vals;
  const width = Math.max(...raw.map((r) => r.vals.length));
  const headers = [];
  const seen = new Map();
  for (let i = 0; i < width; i++) {
    let h = (headerVals[i] || '').trim() || `عمود ${i + 1}`;
    if (seen.has(h)) { seen.set(h, seen.get(h) + 1); h = `${h} (${seen.get(h)})`; } else seen.set(h, 1);
    headers.push(h);
  }
  const rows = raw.slice(hIdx + 1).map((r) => {
    const values = {};
    headers.forEach((h, i) => { values[h] = r.vals[i] ?? ''; });
    return { rowNumber: r.rowNumber, values };
  });
  return { headers, rows, headerRow: raw[hIdx].rowNumber };
}

const ID_HEADER = /(هوي|إقام|اقام|سجل|استعلام|رقم\s*الطلب|national|iqama|\bid\b|id\s*(no|number)|identity|query|reference|ref\b|cr\b)/i;

/** اقتراح عمود الهوية/الاستعلام: تطابق اسم العمود + نسبة القيم الرقمية الطويلة */
function suggestIdColumn(headers, rows) {
  const sample = rows.slice(0, 300);
  let best = null;
  for (const h of headers) {
    const vals = sample.map((r) => normalizeQueryValue(r.values[h])).filter(Boolean);
    const numericRatio = vals.length ? vals.filter((v) => /^\d{7,15}$/.test(v)).length / vals.length : 0;
    const uniqueRatio = vals.length ? new Set(vals).size / vals.length : 0;
    const score = (ID_HEADER.test(h) ? 2 : 0) + numericRatio * 2 + uniqueRatio * 0.5;
    if (!best || score > best.score) best = { column: h, score, numericRatio };
  }
  return best ? best.column : null;
}

async function parseUpload(buffer, fileName) {
  const wb = await loadWorkbook(buffer, fileName);
  const sheets = [];
  wb.eachSheet((ws) => {
    const { headers, rows, headerRow } = readSheet(ws);
    sheets.push({ name: ws.name, headers, rows, headerRow, rowCount: rows.length, suggestedColumn: suggestIdColumn(headers, rows) });
  });
  if (!sheets.some((s) => s.rowCount)) throw new Error('الملف لا يحتوي على بيانات');
  return sheets;
}

/**
 * تحويل صفوف الورقة إلى سجلات طابور: توحيد القيم وإزالة التكرار وتمييز الفارغ/غير الصالح.
 * validate: تعبير نمطي اختياري من إعدادات الموقع
 */
function buildQueue(rows, idColumn, { validate, validateMessage } = {}) {
  const re = validate ? new RegExp(validate) : null;
  const firstSeen = new Map();
  const items = []; const duplicates = []; let invalid = 0;
  for (const r of rows) {
    const value = normalizeQueryValue(r.values[idColumn]);
    if (!value) {
      items.push({ rowNumber: r.rowNumber, queryValue: '', row: r.values, status: 'failed', errorType: 'invalid_input', errorMessage: 'خلية رقم الهوية/الاستعلام فارغة' });
      invalid++; continue;
    }
    if (firstSeen.has(value)) { duplicates.push({ rowNumber: r.rowNumber, queryValue: value, firstRowNumber: firstSeen.get(value) }); continue; }
    firstSeen.set(value, r.rowNumber);
    if (re && !re.test(value)) {
      items.push({ rowNumber: r.rowNumber, queryValue: value, row: r.values, status: 'failed', errorType: 'invalid_input', errorMessage: validateMessage || `قيمة غير صالحة: ${value}` });
      invalid++; continue;
    }
    items.push({ rowNumber: r.rowNumber, queryValue: value, row: r.values, status: 'pending' });
  }
  return { items, duplicates, invalid };
}

module.exports = { parseUpload, buildQueue, suggestIdColumn, normalizeQueryValue, cellToString, readSheet, loadWorkbook };
