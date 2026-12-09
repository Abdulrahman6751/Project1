'use strict';
/**
 * طريقة استخراج النتائج:
 *  1) detectOutcome: انتظار أول حالة تظهر بعد الإرسال (نتيجة / لا توجد بيانات / خطأ / انتهاء جلسة)
 *  2) extractFields: قراءة الحقول حسب الوضع المحدد في الإعدادات:
 *     - keyValue : جدول أو قائمة (عنوان → قيمة)، يُحدد الحقل بنص العنوان "label"
 *     - table    : جدول أعمدة، يُحدد الحقل باسم العمود "column"
 *     - selectors: لكل حقل محدد CSS/label خاص به "locator"
 */
const { Errors } = require('../engine/errors');
const { resolveLocator, isVisible, describe } = require('../engine/locators');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function detectOutcome(page, site, { timeoutMs } = {}) {
  const r = site.results;
  const deadline = Date.now() + (timeoutMs || site.timing.resultTimeoutMs || 15000);
  const expiredMarker = site.auth?.enabled && site.auth.sessionExpiredUrlContains;
  while (Date.now() < deadline) {
    if (page.isClosed()) throw Errors.transient('أُغلقت الصفحة أثناء انتظار النتيجة');
    for (const e of r.errors || []) {
      if (await isVisible(page, e.locator)) {
        const text = (await resolveLocator(page, e.locator).innerText().catch(() => '')).trim();
        return { kind: 'error', errorType: e.type || 'unexpected', message: text || describe(e.locator) };
      }
    }
    if (r.notFound && await isVisible(page, r.notFound)) {
      const text = (await resolveLocator(page, r.notFound).innerText().catch(() => '')).trim();
      return { kind: 'not_found', message: text };
    }
    if (await isVisible(page, r.success)) return { kind: 'success' };
    if (expiredMarker && page.url().includes(expiredMarker)) return { kind: 'session_expired' };
    if (site.captcha?.errorText) {
      const t = page.getByText(site.captcha.errorText).first();
      if (await t.isVisible().catch(() => false)) return { kind: 'error', errorType: 'captcha', message: site.captcha.errorText };
    }
    await sleep(120);
  }
  throw Errors.timeout(`لم تظهر النتيجة خلال المهلة (${describe(r.success)})`);
}

function cleanValue(raw, field = {}) {
  let v = raw == null ? '' : String(raw).replace(/\s+/g, ' ').trim();
  if (field.regex) {
    const m = new RegExp(field.regex).exec(v);
    v = m ? (m[1] ?? m[0]) : '';
  }
  if ((field.emptyValues || []).includes(v)) v = '';
  return v;
}

async function extractKeyValue(scope, fields) {
  const labels = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.label]));
  return scope.evaluate((root, labels) => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').replace(/[:：]\s*$/, '').trim();
    const all = [...root.querySelectorAll('th,td,dt,dd,label,span,strong,b,div,p,li')];
    const out = {};
    for (const [key, label] of Object.entries(labels)) {
      if (!label) continue;
      const want = norm(label);
      const el = all.find((e) => norm(e.textContent) === want && e.children.length <= 1);
      if (!el) { out[key] = null; continue; }
      let val = null;
      if ((el.tagName === 'TH' || el.tagName === 'TD') && el.nextElementSibling) val = el.nextElementSibling.textContent;
      else if (el.tagName === 'DT') { let n = el.nextElementSibling; while (n && n.tagName !== 'DD') n = n.nextElementSibling; val = n ? n.textContent : null; }
      else if (el.nextElementSibling) val = el.nextElementSibling.textContent;
      else if (el.parentElement) { const t = el.parentElement.textContent || ''; val = t.slice(t.indexOf(el.textContent) + el.textContent.length).replace(/^\s*[:：]/, ''); }
      out[key] = val;
    }
    return out;
  }, labels);
}

async function extractTable(scope, fields, tableCfg = {}, queryValue) {
  return scope.evaluate((root, { fields, tableCfg, queryValue }) => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const table = root.tagName === 'TABLE' ? root : root.querySelector(tableCfg.selector || 'table');
    if (!table) return { __error: 'لا يوجد جدول داخل حاوية النتائج' };
    let headerCells = [...table.querySelectorAll('thead th, thead td')];
    let bodyRows = [...table.querySelectorAll('tbody tr')];
    if (!headerCells.length) {
      const rows = [...table.querySelectorAll('tr')];
      headerCells = rows.length ? [...rows[0].children] : [];
      bodyRows = rows.slice(1);
    }
    const headers = headerCells.map((c) => norm(c.textContent));
    const rows = bodyRows.map((tr) => [...tr.children].map((c) => norm(c.textContent)));
    if (!rows.length) return { __error: 'الجدول فارغ' };
    let row = rows[0];
    if (tableCfg.rowMatchColumn && queryValue) {
      const idx = headers.indexOf(norm(tableCfg.rowMatchColumn));
      const found = idx >= 0 ? rows.find((r) => r[idx] === queryValue) : null;
      if (found) row = found;
    }
    const out = { __rowCount: rows.length };
    for (const [key, f] of Object.entries(fields)) {
      const idx = headers.indexOf(norm(f.column));
      out[key] = idx >= 0 ? row[idx] ?? null : null;
    }
    return out;
  }, { fields, tableCfg, queryValue });
}

async function extractFields(page, site, record) {
  const r = site.results;
  const container = r.container ? resolveLocator(page, r.container) : page.locator('body');
  if (!(await container.count())) throw Errors.notFoundElement(`حاوية النتائج غير موجودة (${describe(r.container)})`);
  let raw;
  if (r.mode === 'table') raw = await extractTable(container, r.fields, r.table, record.queryValue);
  else if (r.mode === 'selectors') {
    raw = {};
    for (const [key, f] of Object.entries(r.fields)) {
      const loc = resolveLocator(container, f.locator);
      raw[key] = (await loc.count()) ? await loc.innerText() : null;
    }
  } else raw = await extractKeyValue(container, r.fields);
  if (raw && raw.__error) throw Errors.notFoundElement(raw.__error);

  const data = {}; const missing = [];
  for (const [key, f] of Object.entries(r.fields)) {
    if (raw[key] == null) { if (f.required) missing.push(f.label || f.column || key); data[key] = ''; continue; }
    data[key] = cleanValue(raw[key], f);
  }
  if (missing.length) throw Errors.notFoundElement(`حقول مطلوبة غير موجودة في صفحة النتائج: ${missing.join('، ')}`);
  if (Object.values(data).every((v) => !v)) throw Errors.notFoundElement('لم يُستخرج أي حقل من صفحة النتائج — راجع أسماء الحقول في الإعدادات');
  return data;
}

module.exports = { detectOutcome, extractFields, cleanValue };
