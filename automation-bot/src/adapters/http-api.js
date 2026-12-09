'use strict';
/**
 * محوّل "http-api": تكامل رسمي مصرّح به عبر واجهة API (مفتاح/توكن).
 * هذه الطريقة الموصى بها للمواقع الخارجية: لا متصفح ولا CAPTCHA، بل اتفاقية استخدام رسمية.
 * الرابط والترويسات وجسم الطلب ومسارات الحقول في الاستجابة كلها من الإعدادات.
 */
const { Errors, classifyError } = require('../engine/errors');
const { resolveInputValues } = require('../actions/form-filler');
const { getPath } = require('../captcha/solvers');

function fill(template, values) {
  if (template == null) return template;
  if (typeof template === 'string') return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => encodeURIComponent(values[k] ?? ''));
  return JSON.parse(JSON.stringify(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => String(values[k] ?? '').replace(/"/g, '\\"')));
}

class HttpApiAdapter {
  static type = 'http-api';
  static description = 'تكامل رسمي عبر API بمفتاح أو توكن — الطريقة المعتمدة للمواقع الخارجية';

  constructor(site, { logger } = {}) { this.site = site; this.logger = logger; }
  async open() { return {}; }
  async close() {}
  async recover() {}

  async request(values) {
    const api = this.site.api;
    const url = new URL(fill(this.site.queryUrl, { ...values, query: values.__query }), this.site.baseUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.site.timing.navigationTimeoutMs || 15000);
    try {
      const body = api.body ? JSON.stringify(fill(api.body, values)) : undefined;
      const res = await fetch(url, {
        method: api.method || 'GET',
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(api.headers || {}) },
        body, signal: ctrl.signal,
      });
      let json = null;
      const text = await res.text();
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, json, text };
    } catch (e) {
      if (e.name === 'AbortError') throw Errors.timeout('انتهت مهلة طلب API');
      throw classifyError(e);
    } finally { clearTimeout(timer); }
  }

  async query(_session, record) {
    const api = this.site.api;
    const values = resolveInputValues(this.site, record);
    values.__query = record.queryValue;
    const { status, json } = await this.request(values);
    const has = (list, code) => (list || []).includes(code);
    const msg = (json && api.errorMessagePath && getPath(json, api.errorMessagePath)) || `HTTP ${status}`;
    if (has(api.authErrorStatus || [401, 403], status)) throw Errors.auth(`رفض الخادم مفتاح API (${status})`);
    if (has(api.transientStatus || [429, 500, 502, 503, 504], status)) throw Errors.transient(`خطأ مؤقت من الخادم (${status})`);
    if (has(api.notFoundStatus || [404], status)) return { outcome: 'not_found', data: {}, message: 'لا توجد بيانات' };
    if (has(api.validationStatus || [400, 422], status)) throw Errors.validation(String(msg));
    if (status >= 400) throw Errors.unexpected(`استجابة غير متوقعة (${status})`);
    if (api.foundPath && !getPath(json, api.foundPath)) return { outcome: 'not_found', data: {}, message: 'لا توجد بيانات' };
    const data = {};
    for (const [key, p] of Object.entries(api.fields || {})) {
      const v = getPath(json, p);
      data[key] = v == null ? '' : String(v);
    }
    return { outcome: 'success', data };
  }

  async testConnection({ sampleValue } = {}) {
    const checks = [];
    const step = async (name, fn) => {
      const t = Date.now();
      try { checks.push({ name, ok: true, detail: (await fn()) || '', ms: Date.now() - t }); }
      catch (e) { checks.push({ name, ok: false, detail: classifyError(e).message, ms: Date.now() - t }); }
    };
    await step('الوصول إلى خادم API', async () => {
      const res = await fetch(this.site.baseUrl, { method: 'GET' }).catch((e) => { throw classifyError(e); });
      return `HTTP ${res.status}`;
    });
    if (sampleValue) {
      await step(`طلب تجريبي (${sampleValue})`, async () => {
        const r = await this.query({}, { queryValue: sampleValue, row: {} });
        return r.outcome === 'success' ? 'نتيجة: ' + JSON.stringify(r.data) : 'لا توجد بيانات';
      });
    } else {
      checks.push({ name: 'طلب تجريبي', ok: true, detail: 'أدخل قيمة تجريبية لاختبار المفتاح ومسارات الحقول', ms: 0 });
    }
    return { ok: checks.every((c) => c.ok), checks };
  }
}

module.exports = { HttpApiAdapter };
