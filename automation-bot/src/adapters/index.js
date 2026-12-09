'use strict';
/**
 * سجل المحوّلات (Adapters Registry).
 * لإضافة نوع تكامل جديد: أنشئ صنفاً يطبّق الواجهة التالية ثم سجّله هنا (أو عبر registerAdapter):
 *   constructor(site, { engine, broker, logger })
 *   open(workerCtx)            → جلسة خاصة بالعامل
 *   query(session, record)     → { outcome: 'success'|'not_found', data, message }  أو يرمي BotError
 *   recover(session, error)    → إصلاح الجلسة (مثلاً إعادة الدخول)
 *   close(session)
 *   testConnection({ sampleValue }) → { ok, checks: [...] }
 * أما إضافة "موقع" جديد يعمل بنموذج ويب أو API فلا تحتاج أي كود: فقط إعدادات في config/sites.json.
 */
const { BrowserFormAdapter } = require('./browser-form');
const { HttpApiAdapter } = require('./http-api');

const registry = new Map([
  [BrowserFormAdapter.type, BrowserFormAdapter],
  [HttpApiAdapter.type, HttpApiAdapter],
]);

function registerAdapter(Cls) { registry.set(Cls.type, Cls); }
function createAdapter(site, deps) {
  const Cls = registry.get(site.adapter);
  if (!Cls) throw new Error(`نوع المحوّل غير معروف: ${site.adapter}`);
  return new Cls(site, deps);
}
function listAdapters() { return [...registry.values()].map((c) => ({ type: c.type, description: c.description })); }
function adapterNames() { return [...registry.keys()]; }

module.exports = { registerAdapter, createAdapter, listAdapters, adapterNames };
