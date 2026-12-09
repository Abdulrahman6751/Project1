'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SiteStore, validateSite, resolveEnv } = require('../../src/config/site-store');
const { classifyError, RetryPolicy, Errors, BotError } = require('../../src/engine/errors');

const sitesFile = path.join(__dirname, '..', '..', 'config', 'sites.json');

test('ملف الإعدادات المرفق صالح بالكامل', () => {
  for (const s of JSON.parse(fs.readFileSync(sitesFile, 'utf8')).sites) assert.deepEqual(validateSite(s), [], s.id);
});

test('التحقق يرفض الإعدادات الناقصة', () => {
  const errs = validateSite({ id: 'x', name: 'n', adapter: 'browser-form', baseUrl: 'not a url', queryUrl: '/', inputs: [] });
  assert.ok(errs.some((e) => e.startsWith('baseUrl')));
  assert.ok(errs.some((e) => e.startsWith('inputs')));
});

test('استبدال متغيرات البيئة السرية', () => {
  process.env.T_SECRET = 's3cret';
  assert.deepEqual(resolveEnv({ a: '${env:T_SECRET}', b: ['${env:NOPE_X|def}'], c: 5 }), { a: 's3cret', b: ['def'], c: 5 });
});

test('SiteStore: حفظ وتعديل المعرّف وحذف ومنع التكرار', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), 'sites.json');
  fs.copyFileSync(sitesFile, tmp);
  const st = new SiteStore(tmp);
  const s = { ...st.getRaw('demo-insurance-api'), id: 'copy-1', name: 'نسخة' };
  st.save(s, { create: true });
  assert.throws(() => st.save(s, { create: true }), /يوجد موقع/);
  st.save({ ...s, id: 'copy-2' }, { originalId: 'copy-1' });
  assert.equal(st.getRaw('copy-1'), null);
  assert.equal(st.getResolved('copy-2').api.headers['X-API-Key'], 'demo-api-key-123');
  assert.equal(st.getResolved('copy-2').timing.actionTimeoutMs, 8000); // قيمة افتراضية
  assert.ok(st.remove('copy-2'));
});

test('تصنيف الأخطاء', () => {
  const t = new Error('Timeout 8000ms exceeded.'); t.name = 'TimeoutError';
  assert.equal(classifyError(t).type, 'timeout');
  assert.equal(classifyError(new Error('net::ERR_CONNECTION_REFUSED at http://x')).type, 'transient');
  assert.equal(classifyError(new Error('boom')).type, 'unexpected');
  const v = Errors.validation('x');
  assert.ok(v instanceof BotError && !v.retryable);
  assert.ok(Errors.sessionExpired('x').relogin);
  assert.ok(Errors.auth('x').fatal);
});

test('سياسة إعادة المحاولة والتأخير المتصاعد', () => {
  const p = new RetryPolicy({ maxRetries: 2, retryBackoffMs: 100, backoffMultiplier: 2 });
  assert.ok(p.shouldRetry(Errors.transient('x'), 1));
  assert.ok(p.shouldRetry(Errors.transient('x'), 2));
  assert.ok(!p.shouldRetry(Errors.transient('x'), 3));
  assert.ok(!p.shouldRetry(Errors.validation('x'), 1));
  const d = p.delayFor(3); assert.ok(d >= 340 && d <= 460, String(d));
});
