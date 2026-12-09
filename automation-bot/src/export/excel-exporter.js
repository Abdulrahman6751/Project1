'use strict';
/** تصدير نتائج مهمة إلى ملف Excel منسّق (من اليمين لليسار) */
const ExcelJS = require('exceljs');
const { ERROR_LABELS_AR } = require('../engine/errors');

const STATUS_AR = { success: 'تم بنجاح', not_found: 'لا توجد بيانات', failed: 'فشل', pending: 'بالانتظار', processing: 'قيد المعالجة' };
const CORE_KEYS = new Set(['queryStatus', 'entityName', 'expiryDate']);

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { hour12: false }).replace(',', '') : '');

function styleHeader(ws, color = 'FF0F3B6E') {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
  row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  row.height = 24;
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
}

async function exportJob(store, jobId, { includeOriginal = true } = {}) {
  const job = store.getJob(jobId);
  if (!job) throw new Error('المهمة غير موجودة');
  const items = store.allItems(jobId);
  const extraKeys = [...new Set(items.flatMap((i) => Object.keys(i.data || {})).filter((k) => !CORE_KEYS.has(k)))];
  const originalCols = includeOriginal ? (job.columns || []).filter((c) => c !== job.id_column) : [];

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Automation Bot';
  wb.created = new Date();

  const ws = wb.addWorksheet('النتائج');
  ws.columns = [
    { header: 'رقم السجل', key: 'row', width: 11 },
    { header: 'رقم الهوية / الاستعلام', key: 'value', width: 20 },
    { header: 'حالة الاستعلام', key: 'queryStatus', width: 16 },
    { header: 'اسم الجهة / الشركة', key: 'entityName', width: 34 },
    { header: 'تاريخ انتهاء الصلاحية', key: 'expiryDate', width: 18 },
    { header: 'وقت الاستعلام', key: 'queriedAt', width: 20 },
    { header: 'حالة العملية', key: 'status', width: 15 },
    { header: 'سبب الخطأ', key: 'error', width: 44 },
    { header: 'عدد المحاولات', key: 'attempts', width: 12 },
    ...extraKeys.map((k) => ({ header: k, key: 'x_' + k, width: 20 })),
    ...originalCols.map((c, i) => ({ header: `(أصلي) ${c}`, key: 'o_' + i, width: 18 })),
  ];
  for (const it of items) {
    const row = {
      row: it.row_number,
      value: it.query_value,
      queryStatus: it.query_status || '',
      entityName: it.entity_name || '',
      expiryDate: it.expiry_date || '',
      queriedAt: fmtTime(it.queried_at),
      status: STATUS_AR[it.status] || it.status,
      error: it.status === 'failed' ? `${ERROR_LABELS_AR[it.error_type] || it.error_type || ''}: ${it.error_message || ''}` : '',
      attempts: it.attempts,
    };
    extraKeys.forEach((k) => { row['x_' + k] = it.data?.[k] ?? ''; });
    originalCols.forEach((c, i) => { row['o_' + i] = it.row?.[c] ?? ''; });
    const r = ws.addRow(row);
    r.getCell('value').numFmt = '@';
    const color = { success: 'FFE7F6EC', not_found: 'FFFFF7E6', failed: 'FFFDECEC' }[it.status];
    if (color) r.getCell('status').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
  }
  styleHeader(ws);

  // ملخص
  const s = wb.addWorksheet('الملخص');
  s.columns = [{ header: 'البند', key: 'k', width: 34 }, { header: 'القيمة', key: 'v', width: 40 }];
  [
    ['اسم المهمة', job.name], ['الموقع', job.site_id], ['الملف', job.file_name || ''], ['عمود الاستعلام', job.id_column || ''],
    ['إجمالي السجلات الفريدة', job.total], ['تم بنجاح', job.counts.success], ['لا توجد بيانات', job.counts.not_found],
    ['فشل', job.counts.failed], ['متبقٍ', job.counts.pending + job.counts.processing], ['مكرر (تم تجاهله)', job.duplicates],
    ['نتائج أُعيد استخدامها من مهام سابقة', job.reused], ['حالة المهمة', job.status],
    ['تاريخ الإنشاء', fmtTime(job.created_at)], ['تاريخ البدء', fmtTime(job.started_at)], ['تاريخ الانتهاء', fmtTime(job.finished_at)],
    ['تاريخ التصدير', fmtTime(new Date().toISOString())],
  ].forEach(([k, v]) => s.addRow({ k, v }));
  styleHeader(s);

  const failed = items.filter((i) => i.status === 'failed');
  const f = wb.addWorksheet('السجلات الفاشلة');
  f.columns = [{ header: 'رقم السجل', key: 'r', width: 11 }, { header: 'رقم الهوية', key: 'v', width: 20 }, { header: 'نوع الخطأ', key: 't', width: 30 }, { header: 'سبب الفشل', key: 'm', width: 60 }, { header: 'المحاولات', key: 'a', width: 10 }];
  failed.forEach((i) => f.addRow({ r: i.row_number, v: i.query_value, t: ERROR_LABELS_AR[i.error_type] || i.error_type, m: i.error_message, a: i.attempts }));
  styleHeader(f, 'FF9B1C1C');

  const dups = store.duplicatesOf(jobId);
  const d = wb.addWorksheet('المكررات');
  d.columns = [{ header: 'رقم السجل المكرر', key: 'r', width: 16 }, { header: 'رقم الهوية', key: 'v', width: 20 }, { header: 'أول ظهور في السجل رقم', key: 'f', width: 22 }];
  dups.forEach((x) => d.addRow({ r: x.row_number, v: x.query_value, f: x.first_row_number }));
  styleHeader(d, 'FF8A5A00');

  return wb.xlsx.writeBuffer();
}

module.exports = { exportJob, STATUS_AR };
