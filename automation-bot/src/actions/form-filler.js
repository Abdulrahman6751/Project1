'use strict';
/**
 * طريقة إدخال البيانات: تحديد قيمة كل حقل من إعدادات الموقع ثم كتابتها في الصفحة.
 *  source = "query"  → القيمة الأساسية القادمة من عمود الهوية/الاستعلام في Excel
 *  source = "column" → من عمود آخر في نفس الصف (مثال: تاريخ الميلاد) — "column": "اسم العمود"
 *  source = "static" → قيمة ثابتة (مثال: نوع الاستعلام)
 */
const { Errors } = require('../engine/errors');
const { resolveLocator, describe } = require('../engine/locators');

/** حساب قيم الحقول والتحقق منها قبل فتح المتصفح (يُستخدم أيضاً في محوّل API) */
function resolveInputValues(site, record) {
  const values = {};
  for (const inp of site.inputs || []) {
    let v;
    if (inp.source === 'query') v = record.queryValue;
    else if (inp.source === 'column') v = record.row ? record.row[inp.column] : undefined;
    else v = inp.value;
    v = v == null ? '' : String(v).trim();
    if (inp.transform === 'digits') v = v.replace(/\D/g, '');
    if (inp.transform === 'upper') v = v.toUpperCase();
    if (!v && inp.required !== false && inp.source !== 'static') {
      throw Errors.validation(`الحقل «${inp.label || inp.key}» فارغ`);
    }
    if (inp.validate && v && !new RegExp(inp.validate).test(v)) {
      throw Errors.validation(inp.validateMessage || `قيمة الحقل «${inp.label || inp.key}» غير صالحة: ${v}`);
    }
    values[inp.key] = v;
  }
  return values;
}

async function fillField(page, inp, value) {
  const loc = resolveLocator(page, inp.locator);
  try {
    await loc.waitFor({ state: 'visible' });
  } catch {
    throw Errors.notFoundElement(`لم يُعثر على الحقل «${inp.label || inp.key}» (${describe(inp.locator)})`);
  }
  switch (inp.type || 'text') {
    case 'select':
      try { await loc.selectOption(value); } catch { await loc.selectOption({ label: value }); }
      break;
    case 'checkbox':
      if (['1', 'true', 'نعم', 'yes'].includes(String(value).toLowerCase())) await loc.check(); else await loc.uncheck();
      break;
    case 'radio':
      await loc.check();
      break;
    case 'type': // كتابة حرفاً حرفاً للحقول التي تعتمد على أحداث لوحة المفاتيح
      await loc.fill('');
      await loc.pressSequentially(value, { delay: 30 });
      break;
    default:
      await loc.fill(value);
  }
}

async function fillForm(page, site, values) {
  for (const inp of site.inputs || []) {
    if (!inp.locator) continue;
    await fillField(page, inp, values[inp.key] ?? '');
  }
}

async function clickSubmit(page, spec, label = 'زر الإرسال') {
  const btn = resolveLocator(page, spec);
  try { await btn.waitFor({ state: 'visible' }); } catch { throw Errors.notFoundElement(`لم يُعثر على ${label} (${describe(spec)})`); }
  await btn.click();
}

module.exports = { resolveInputValues, fillForm, fillField, clickSubmit };
