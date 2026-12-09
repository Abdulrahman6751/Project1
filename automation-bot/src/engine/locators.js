'use strict';
/**
 * تحويل وصف العنصر في ملف الإعدادات إلى Locator في Playwright.
 * الأشكال المدعومة:
 *   { "by": "label", "value": "رقم الهوية" }        ← بالنص الظاهر للحقل (الأسهل للمستخدم)
 *   { "by": "placeholder", "value": "..." }
 *   { "by": "name", "value": "beneficiaryId" }       ← سمة name
 *   { "by": "id", "value": "beneficiaryId" }
 *   { "by": "css", "value": "#form input.id" }
 *   { "by": "text", "value": "لا توجد بيانات" }
 *   { "by": "role", "role": "button", "value": "استعلام" }
 *   { "by": "xpath", "value": "//input[@name='x']" }
 *   { "by": "testid", "value": "search" }
 * أو بصيغة نصية مختصرة: "label:رقم الهوية" ، "css:#btn"
 */
const { Errors } = require('./errors');

function normalize(spec) {
  if (typeof spec === 'string') {
    const m = /^([a-z]+):(.*)$/s.exec(spec);
    if (m) return { by: m[1], value: m[2] };
    return { by: 'css', value: spec };
  }
  return spec;
}

function cssEscapeAttr(v) { return String(v).replace(/["\\]/g, '\\$&'); }

function resolveLocator(scope, rawSpec) {
  const spec = normalize(rawSpec);
  if (!spec || !spec.value) throw Errors.config('محدد عنصر فارغ في الإعدادات');
  const exact = spec.exact ?? false;
  let loc;
  switch (spec.by) {
    case 'css': loc = scope.locator(spec.value); break;
    case 'xpath': loc = scope.locator(`xpath=${spec.value}`); break;
    case 'label': loc = scope.getByLabel(spec.value, { exact }); break;
    case 'placeholder': loc = scope.getByPlaceholder(spec.value, { exact }); break;
    case 'text': loc = scope.getByText(spec.value, { exact }); break;
    case 'name': loc = scope.locator(`[name="${cssEscapeAttr(spec.value)}"]`); break;
    case 'id': loc = scope.locator(`[id="${cssEscapeAttr(spec.value)}"]`); break;
    case 'testid': loc = scope.getByTestId(spec.value); break;
    case 'role': loc = scope.getByRole(spec.role || 'button', spec.value ? { name: spec.value, exact } : {}); break;
    default: throw Errors.config(`نوع محدد غير معروف: ${spec.by}`);
  }
  return spec.nth != null ? loc.nth(spec.nth) : loc.first();
}

function describe(rawSpec) {
  const s = normalize(rawSpec);
  if (!s) return '(فارغ)';
  return s.by === 'role' ? `role=${s.role}[${s.value}]` : `${s.by}="${s.value}"`;
}

/** هل العنصر موجود ومرئي الآن؟ (بدون انتظار) */
async function isVisible(scope, spec) {
  try { return await resolveLocator(scope, spec).isVisible(); } catch { return false; }
}

module.exports = { resolveLocator, describe, isVisible, normalize };
