'use strict';
/**
 * إنشاء ملفات Excel تجريبية في samples/:
 *  - sample-ids.xlsx       : سجلات هوية (افتراضياً 1000) تتضمن: موجودة، غير موجودة، مكررة، غير صالحة، فارغة، بأرقام عربية
 *  - sample-commercial.xlsx: أرقام سجلات تجارية لبوابة التصميم المختلف
 * الاستخدام: node scripts/make-sample-excel.js [عدد الصفوف]
 */
const path = require('node:path');
const ExcelJS = require('exceljs');
const { beneficiaries, commercialRecords, mulberry32 } = require('../demo-site/data');

const toArabicDigits = (s) => s.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);

async function makeIds(count, file) {
  const rnd = mulberry32(42);
  // ترتيب عشوائي ثابت للهويات المعروفة، تُستخدم دون تكرار ثم تُكمل بأرقام غير مسجلة
  const known = [...beneficiaries.keys()].sort(() => rnd() - 0.5);
  let k = 0;
  const nextKnown = () => (k < known.length ? known[k++] : '2' + String(Math.floor(rnd() * 1e9)).padStart(9, '0'));
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('المستفيدون');
  ws.views = [{ rightToLeft: true }];
  ws.addRow(['كشف المستفيدين المطلوب الاستعلام عنهم (بيانات تجريبية)']);
  ws.mergeCells('A1:E1');
  ws.addRow(['م', 'اسم المستفيد', 'رقم الهوية', 'رقم الجوال', 'ملاحظات']);
  const used = [];
  for (let i = 1; i <= count; i++) {
    let id; let note = '';
    const r = rnd();
    if (r < 0.8) id = nextKnown();
    else if (r < 0.9) { id = '1' + String(Math.floor(rnd() * 1e9)).padStart(9, '0'); note = 'قد لا يكون مسجلاً'; }
    else if (r < 0.95 && used.length) { id = used[Math.floor(rnd() * used.length)]; note = 'مكرر'; }
    else if (r < 0.97) { id = '12345'; note = 'رقم ناقص'; }
    else if (r < 0.98) { id = ''; note = 'بدون رقم'; }
    else { id = toArabicDigits(nextKnown()); note = 'أرقام عربية'; }
    if (id && !note) used.push(id);
    ws.addRow([i, `مستفيد ${i}`, id, '05' + String(Math.floor(rnd() * 1e8)).padStart(8, '0'), note]);
  }
  ws.getColumn(3).numFmt = '@';
  ws.columns.forEach((c) => { c.width = 20; });
  await wb.xlsx.writeFile(file);
}

async function makeCommercial(count, file) {
  const rnd = mulberry32(7);
  const known = [...commercialRecords.keys()];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['CR Number', 'Company (internal)', 'Branch']);
  for (let i = 1; i <= count; i++) {
    const id = rnd() < 0.85 ? known[Math.floor(rnd() * known.length)] : '7' + String(Math.floor(rnd() * 1e9)).padStart(9, '0');
    ws.addRow([Number(id), `Client ${i}`, ['Sakaka', 'Riyadh', 'Jeddah'][i % 3]]);
  }
  await wb.xlsx.writeFile(file);
}

if (require.main === module) {
  const n = Number(process.argv[2] || 1000);
  const dir = path.join(__dirname, '..', 'samples');
  Promise.all([
    makeIds(n, path.join(dir, 'sample-ids.xlsx')),
    makeCommercial(60, path.join(dir, 'sample-commercial.xlsx')),
  ]).then(() => console.log(`تم إنشاء samples/sample-ids.xlsx (${n} صف) و samples/sample-commercial.xlsx`));
}

module.exports = { makeIds, makeCommercial };
