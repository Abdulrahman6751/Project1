'use strict';
/**
 * إعدادات المواقع (Site Configuration): قراءة/حفظ/التحقق من config/sites.json
 * وتطبيق القيم الافتراضية واستبدال المتغيرات السرية ${env:NAME|default}.
 * المحرك لا يعرف شيئاً عن أي موقع بعينه؛ كل ما يخص الموقع موجود هنا.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_SITES_FILE = process.env.SITES_FILE || path.join(ROOT, 'config', 'sites.json');

const DEFAULT_TIMING = {
  navigationTimeoutMs: 20000,
  actionTimeoutMs: 8000,
  resultTimeoutMs: 15000,
  delayBetweenMs: 0,
  maxRetries: 3,
  retryBackoffMs: 700,
  backoffMultiplier: 2,
};

const LOCATOR_KINDS = ['css', 'label', 'placeholder', 'name', 'id', 'text', 'role', 'xpath', 'testid'];

/** استبدال ${env:NAME|default} بقيمة متغير البيئة (لإبقاء كلمات المرور والمفاتيح خارج الملف) */
function resolveEnv(value) {
  if (typeof value === 'string') {
    return value.replace(/\$\{env:([A-Za-z0-9_]+)(?:\|([^}]*))?\}/g, (_, name, def) => process.env[name] ?? def ?? '');
  }
  if (Array.isArray(value)) return value.map(resolveEnv);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveEnv(v);
    return out;
  }
  return value;
}

function validateLocator(loc, where, errors) {
  if (loc == null) return;
  if (typeof loc === 'string') return; // صيغة مختصرة "css:#id" أو "label:..."
  if (typeof loc !== 'object' || !LOCATOR_KINDS.includes(loc.by) || !loc.value) {
    errors.push(`${where}: محدد العنصر يجب أن يحتوي by (${LOCATOR_KINDS.join('/')}) و value`);
  }
}

/** التحقق من صحة إعدادات موقع؛ يرجع قائمة أخطاء (فارغة = صالح) */
function validateSite(site, adapterNames = ['browser-form', 'http-api']) {
  const errors = [];
  if (!site || typeof site !== 'object') return ['الإعدادات يجب أن تكون كائناً'];
  if (!site.id || !/^[a-z0-9][a-z0-9_-]{1,60}$/i.test(site.id)) errors.push('id: مطلوب (حروف إنجليزية وأرقام و - و _)');
  if (!site.name) errors.push('name: اسم الموقع مطلوب');
  if (!adapterNames.includes(site.adapter)) errors.push(`adapter: يجب أن يكون أحد: ${adapterNames.join('، ')}`);
  try { new URL(site.baseUrl); } catch { errors.push('baseUrl: رابط الموقع غير صالح (مثال: https://example.com)'); }
  if (!site.queryUrl) errors.push('queryUrl: رابط صفحة الاستعلام مطلوب');
  const c = Number(site.concurrency ?? 1);
  if (!Number.isInteger(c) || c < 1 || c > 50) errors.push('concurrency: عدد العمليات المتزامنة بين 1 و 50');
  if (!Array.isArray(site.inputs) || !site.inputs.length) errors.push('inputs: يجب تعريف حقل إدخال واحد على الأقل');
  else {
    if (!site.inputs.some((i) => i.source === 'query')) errors.push('inputs: يجب أن يكون أحد الحقول source = "query" (القيمة القادمة من ملف Excel)');
    site.inputs.forEach((inp, i) => {
      if (!inp.key) errors.push(`inputs[${i}].key مطلوب`);
      if (!['query', 'static', 'column'].includes(inp.source)) errors.push(`inputs[${i}].source يجب أن يكون query أو static أو column`);
      if (site.adapter === 'browser-form') validateLocator(inp.locator, `inputs[${i}].locator`, errors);
      if (site.adapter === 'browser-form' && !inp.locator) errors.push(`inputs[${i}].locator مطلوب`);
      if (inp.validate) { try { new RegExp(inp.validate); } catch { errors.push(`inputs[${i}].validate تعبير نمطي غير صالح`); } }
    });
  }
  if (site.adapter === 'browser-form') {
    if (!site.submit) errors.push('submit: زر الإرسال مطلوب');
    validateLocator(site.submit, 'submit', errors);
    const r = site.results || {};
    if (!r.success) errors.push('results.success: محدد ظهور النتيجة مطلوب');
    validateLocator(r.success, 'results.success', errors);
    validateLocator(r.notFound, 'results.notFound', errors);
    validateLocator(r.container, 'results.container', errors);
    if (!['keyValue', 'table', 'selectors'].includes(r.mode)) errors.push('results.mode: keyValue أو table أو selectors');
    if (!r.fields || !Object.keys(r.fields).length) errors.push('results.fields: حدد الحقول المطلوب استخراجها');
    if (site.auth?.enabled) {
      for (const k of ['loginUrl', 'usernameField', 'passwordField', 'submit']) if (!site.auth[k]) errors.push(`auth.${k} مطلوب عند تفعيل تسجيل الدخول`);
    }
    const strat = site.captcha?.strategy || 'none';
    if (!['none', 'test-hook', 'manual'].includes(strat)) errors.push('captcha.strategy: none أو test-hook أو manual');
    if (strat !== 'none' && !site.captcha.input) errors.push('captcha.input مطلوب');
    if (strat === 'test-hook' && !site.captcha.testHook?.url) errors.push('captcha.testHook.url مطلوب لاستراتيجية test-hook (لمواقع المشروع التجريبية فقط)');
  }
  if (site.adapter === 'http-api') {
    if (!site.api || !site.api.fields) errors.push('api.fields: حدد مسارات الحقول في استجابة JSON');
  }
  return errors;
}

/** دمج القيم الافتراضية */
function withDefaults(site) {
  return {
    concurrency: 1,
    description: '',
    ...site,
    timing: { ...DEFAULT_TIMING, ...(site.timing || {}) },
    auth: { enabled: false, ...(site.auth || {}) },
    captcha: { strategy: 'none', ...(site.captcha || {}) },
  };
}

class SiteStore {
  constructor(file = DEFAULT_SITES_FILE, { adapterNames } = {}) {
    this.file = file;
    this.adapterNames = adapterNames;
  }
  _read() {
    if (!fs.existsSync(this.file)) return { sites: [] };
    const json = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    return { sites: Array.isArray(json.sites) ? json.sites : [] };
  }
  _write(data) {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.file); // كتابة ذرّية
  }
  list() { return this._read().sites; }
  /** الإعدادات كما هي في الملف (للتحرير في اللوحة) */
  getRaw(id) { return this.list().find((s) => s.id === id) || null; }
  /** الإعدادات جاهزة للتشغيل: افتراضيات + متغيرات البيئة */
  getResolved(id) {
    const raw = this.getRaw(id);
    return raw ? resolveEnv(withDefaults(raw)) : null;
  }
  save(site, { originalId, create = false } = {}) {
    const errors = validateSite(site, this.adapterNames);
    if (errors.length) { const e = new Error('إعدادات غير صالحة'); e.validation = errors; throw e; }
    const data = this._read();
    const key = originalId || site.id;
    const idx = data.sites.findIndex((s) => s.id === key);
    if (create && idx >= 0) { const e = new Error(`يوجد موقع بالمعرّف «${site.id}» — غيّر المعرّف`); e.validation = ['id مكرر']; throw e; }
    if (site.id !== key && data.sites.some((s) => s.id === site.id)) {
      const e = new Error('يوجد موقع آخر بنفس المعرّف'); e.validation = ['id مكرر']; throw e;
    }
    if (idx >= 0) data.sites[idx] = site; else data.sites.push(site);
    this._write(data);
    return site;
  }
  remove(id) {
    const data = this._read();
    const before = data.sites.length;
    data.sites = data.sites.filter((s) => s.id !== id);
    this._write(data);
    return data.sites.length < before;
  }
}

module.exports = { SiteStore, validateSite, resolveEnv, withDefaults, DEFAULT_TIMING, LOCATOR_KINDS };
