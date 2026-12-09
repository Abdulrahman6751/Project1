'use strict';
/**
 * محوّل "browser-form": محوّل عام لأي موقع استعلام يعمل بنموذج ويب.
 * كل تفاصيل الموقع (الروابط، الحقول، الأزرار، مكان النتائج، تسجيل الدخول، التحقق) تأتي من الإعدادات.
 * يجمع وحدات المحرك المنفصلة: BrowserEngine + form-filler + captcha + result-extractor + errors.
 */
const { Errors, classifyError } = require('../engine/errors');
const { resolveLocator, describe, isVisible } = require('../engine/locators');
const { resolveInputValues, fillForm, fillField, clickSubmit } = require('../actions/form-filler');
const { detectOutcome, extractFields } = require('../extract/result-extractor');
const { getSolver } = require('../captcha/solvers');

class BrowserFormAdapter {
  static type = 'browser-form';
  static description = 'أتمتة نموذج ويب عبر المتصفح (Playwright) — للمواقع المصرّح لك بأتمتتها';

  constructor(site, { engine, broker, logger }) {
    this.site = site;
    this.engine = engine;
    this.broker = broker;
    this.logger = logger;
  }

  url(p) { return new URL(p, this.site.baseUrl).toString(); }

  async open(workerCtx = {}) {
    const session = await this.engine.newSession(this.site.timing);
    session.loggedIn = false;
    session.workerCtx = workerCtx;
    if (this.site.auth.enabled) await this.login(session);
    return session;
  }

  async close(session) { await this.engine.closeSession(session); }

  /** حل/إدخال رمز التحقق إن وُجد في الصفحة الحالية */
  async handleCaptcha(session, context) {
    const c = this.site.captcha;
    if (!c || c.strategy === 'none' || !c.input) return false;
    const { page } = session;
    if (!(await resolveLocator(page, c.input).count())) return false; // الصفحة لا تطلب تحققاً هذه المرة
    const answer = await getSolver(c.strategy).solve({
      page, site: this.site, context, broker: this.broker,
      jobId: session.workerCtx.jobId, worker: session.workerCtx.worker, logger: session.workerCtx.logger,
    });
    if (answer == null) return false;
    await fillField(page, { key: 'captcha', label: 'رمز التحقق', locator: c.input }, answer);
    return true;
  }

  async login(session, { attempts = 3 } = {}) {
    const a = this.site.auth;
    const { page } = session;
    for (let i = 1; i <= attempts; i++) {
      await page.goto(this.url(a.loginUrl), { waitUntil: 'domcontentloaded' });
      await fillField(page, { key: 'username', label: 'اسم المستخدم', locator: a.usernameField }, a.username || '');
      await fillField(page, { key: 'password', label: 'كلمة المرور', locator: a.passwordField }, a.password || '');
      if (a.useCaptcha !== false) await this.handleCaptcha(session, 'login');
      await clickSubmit(page, a.submit, 'زر تسجيل الدخول');
      const ok = await this._waitLoginResult(page);
      if (ok === true) { session.loggedIn = true; return; }
      if (ok === 'captcha') { session.workerCtx.logger?.warn(`رمز تحقق خاطئ أثناء الدخول (محاولة ${i})`); continue; }
      throw Errors.auth(`فشل تسجيل الدخول: ${ok}`);
    }
    throw Errors.captcha('تعذّر اجتياز التحقق أثناء تسجيل الدخول');
  }

  async _waitLoginResult(page) {
    const a = this.site.auth;
    const deadline = Date.now() + (this.site.timing.resultTimeoutMs || 15000);
    while (Date.now() < deadline) {
      if (a.successUrlContains && page.url().includes(a.successUrlContains)) return true;
      if (a.successIndicator && await isVisible(page, a.successIndicator)) return true;
      if (this.site.captcha?.errorText && await page.getByText(this.site.captcha.errorText).first().isVisible().catch(() => false)) return 'captcha';
      if (a.failureIndicator && await isVisible(page, a.failureIndicator)) {
        return (await resolveLocator(page, a.failureIndicator).innerText().catch(() => 'بيانات الدخول مرفوضة')).trim();
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    throw Errors.timeout('لم تظهر نتيجة تسجيل الدخول خلال المهلة');
  }

  /** إصلاح الجلسة بعد خطأ (إعادة دخول أو صفحة جديدة) */
  async recover(session, error) {
    if (session.page.isClosed()) session.page = await session.context.newPage();
    if (this.site.auth.enabled && (error?.relogin || !session.loggedIn)) {
      session.loggedIn = false;
      await this.login(session);
    }
  }

  /** تنفيذ استعلام واحد. يرجع {outcome: 'success'|'not_found', data, message} أو يرمي BotError */
  async query(session, record) {
    const values = resolveInputValues(this.site, record); // تحقق قبل فتح الصفحة
    const { page } = session;
    let res;
    try {
      res = await page.goto(this.url(this.site.queryUrl), { waitUntil: 'domcontentloaded' });
    } catch (e) { throw classifyError(e); }
    if (res && res.status() >= 500) throw Errors.transient(`صفحة الاستعلام أعادت HTTP ${res.status()}`);
    if (this.site.auth.enabled && this.site.auth.sessionExpiredUrlContains && page.url().includes(this.site.auth.sessionExpiredUrlContains)) {
      throw Errors.sessionExpired('انتهت الجلسة — تمت إعادة التوجيه لصفحة الدخول');
    }
    await fillForm(page, this.site, values);
    await this.handleCaptcha(session, 'query');
    await clickSubmit(page, this.site.submit);
    const outcome = await detectOutcome(page, this.site);
    switch (outcome.kind) {
      case 'success': return { outcome: 'success', data: await extractFields(page, this.site, record) };
      case 'not_found': return { outcome: 'not_found', data: {}, message: outcome.message };
      case 'session_expired': throw Errors.sessionExpired('انتهت الجلسة أثناء الاستعلام');
      default: {
        const factory = Errors[{ captcha: 'captcha', validation: 'validation', transient: 'transient' }[outcome.errorType]] || Errors.unexpected;
        throw factory(outcome.message);
      }
    }
  }

  /** اختبار الاتصال وصحة الإعدادات خطوة بخطوة */
  async testConnection({ sampleValue } = {}) {
    const checks = [];
    const step = async (name, fn) => {
      const t = Date.now();
      try { const detail = await fn(); checks.push({ name, ok: true, detail: detail || '', ms: Date.now() - t }); return true; }
      catch (e) { const be = classifyError(e); checks.push({ name, ok: false, detail: be.message, ms: Date.now() - t }); return false; }
    };
    let session;
    try {
      const okBrowser = await step('تشغيل المتصفح', async () => { session = await this.engine.newSession(this.site.timing); session.workerCtx = {}; return 'Chromium جاهز'; });
      if (!okBrowser) return { ok: false, checks };
      const { page } = session;
      const reach = await step('الوصول إلى رابط الموقع', async () => {
        const r = await page.goto(this.site.baseUrl, { waitUntil: 'domcontentloaded' });
        if (!r) return 'تم';
        if (r.status() >= 400) throw Errors.transient(`HTTP ${r.status()}`);
        return `HTTP ${r.status()} — ${await page.title()}`;
      });
      if (!reach) return { ok: false, checks };
      if (this.site.auth.enabled) {
        const a = this.site.auth;
        await step('عناصر صفحة الدخول', async () => {
          await page.goto(this.url(a.loginUrl), { waitUntil: 'domcontentloaded' });
          const missing = [];
          for (const [n, s] of [['اسم المستخدم', a.usernameField], ['كلمة المرور', a.passwordField], ['زر الدخول', a.submit]]) if (!(await resolveLocator(page, s).count())) missing.push(`${n} (${describe(s)})`);
          if (missing.length) throw Errors.notFoundElement('غير موجود: ' + missing.join('، '));
          return 'جميع الحقول موجودة';
        });
        const loggedIn = await step('تسجيل الدخول', async () => { await this.login(session); return 'تم تسجيل الدخول بنجاح'; });
        if (!loggedIn) return { ok: false, checks };
      }
      const queryPage = await step('صفحة الاستعلام وحقولها', async () => {
        const r = await page.goto(this.url(this.site.queryUrl), { waitUntil: 'domcontentloaded' });
        if (r && r.status() >= 400) throw Errors.transient(`HTTP ${r.status()}`);
        const missing = [];
        for (const inp of this.site.inputs) if (inp.locator && !(await resolveLocator(page, inp.locator).count())) missing.push(`${inp.label || inp.key} (${describe(inp.locator)})`);
        if (!(await resolveLocator(page, this.site.submit).count())) missing.push(`زر الإرسال (${describe(this.site.submit)})`);
        if (missing.length) throw Errors.notFoundElement('غير موجود: ' + missing.join('، '));
        return `${this.site.inputs.length} حقل + زر الإرسال`;
      });
      if (this.site.captcha.strategy !== 'none') {
        await step('رمز التحقق (CAPTCHA)', async () => {
          const present = await resolveLocator(page, this.site.captcha.input).count();
          if (!present) return 'لا يظهر تحقق في صفحة الاستعلام';
          return `موجود — الاستراتيجية: ${this.site.captcha.strategy === 'manual' ? 'إدخال يدوي' : 'خطّاف اختبار (موقع تجريبي)'}`;
        });
      }
      if (queryPage && sampleValue) {
        await step(`استعلام تجريبي (${sampleValue})`, async () => {
          const r = await this.query(session, { queryValue: sampleValue, row: {} });
          return r.outcome === 'success' ? 'نتيجة: ' + JSON.stringify(r.data) : 'لا توجد بيانات: ' + (r.message || '');
        });
      }
    } finally {
      if (session) await this.engine.closeSession(session);
    }
    return { ok: checks.every((c) => c.ok), checks };
  }
}

module.exports = { BrowserFormAdapter };
