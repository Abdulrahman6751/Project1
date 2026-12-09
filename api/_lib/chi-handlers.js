'use strict';
/* Request handlers, built with injectable dependencies so they can be tested without a real provider. */
const { checkAccess, logEvent, send, readJson, maskId } = require('./security.js');

const NOT_CONFIGURED = 'الاستعلام من مجلس الضمان الصحي غير متاح حالياً: لم تُفعَّل بيانات الربط الرسمية على الخادم بعد.';

function makeStatusHandler({ getProvider, env }) {
  return async function status(req, res) {
    const p = getProvider(env);
    send(res, 200, p
      ? { configured: true, provider: p.name, limits: p.limits, accessKeyRequired: true, accessConfigured: !!env.PLATFORM_ACCESS_KEY }
      : { configured: false, message: NOT_CONFIGURED, accessConfigured: !!env.PLATFORM_ACCESS_KEY });
  };
}

function makeVerifyHandler({ getProvider, env, now = () => new Date() }) {
  return async function verify(req, res) {
    if (req.method !== 'POST') return send(res, 405, { code: 'METHOD', message: 'POST only' }, { Allow: 'POST' });
    const p = getProvider(env);
    if (!p) return send(res, 503, { code: 'CHI_NOT_CONFIGURED', message: NOT_CONFIGURED });
    const acc = checkAccess(req, env);
    if (!acc.ok) { logEvent('chi.denied', { code: acc.code }); return send(res, acc.status, { code: acc.code, message: acc.message }); }
    let body;
    try { body = await readJson(req); } catch { return send(res, 400, { code: 'BAD_JSON', message: 'invalid body' }); }
    const id = String((body && body.idNumber) || '');
    if (!/^[12]\d{9}$/.test(id)) return send(res, 400, { code: 'INVALID_ID', message: 'رقم الهوية/الإقامة غير صالح' });
    const started = Date.now();
    try {
      const r = await p.verify(id);
      if (!r || typeof r.found !== 'boolean') throw Object.assign(new Error('invalid-provider-result'), { httpStatus: 502 });
      logEvent('chi.verify', { id, ok: true, found: r.found, ms: Date.now() - started, provider: p.name });
      return send(res, 200, { ...r, checkedAt: now().toISOString() });
    } catch (e) {
      const st = e.httpStatus || 502;
      const rejected = st >= 400 && st < 500 && st !== 429; // source refused this request: permanent
      const status = st === 429 ? 429 : rejected ? 422 : 502;
      logEvent('chi.verify', { id, ok: false, upstream: st, err: String(e.message || e).slice(0, 80), ms: Date.now() - started });
      const headers = st === 429 && e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
      return send(res, status, { code: st === 429 ? 'RATE_LIMITED' : rejected ? 'UPSTREAM_REJECTED' : 'UPSTREAM_ERROR', message: 'تعذّر الحصول على رد من مصدر المجلس (' + maskId(id) + ')' }, headers);
    }
  };
}

module.exports = { makeStatusHandler, makeVerifyHandler, NOT_CONFIGURED };
