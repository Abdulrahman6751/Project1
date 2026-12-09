'use strict';
/**
 * محرك المتصفح: مسؤول فقط عن تشغيل Chromium عبر Playwright وإنشاء سياقات معزولة
 * (كل عامل Worker له جلسة/كوكيز خاصة به). لا يعرف أي شيء عن المواقع أو البيانات.
 */
const fs = require('node:fs');
const path = require('node:path');

class BrowserEngine {
  constructor({ headless = true, slowMoMs = 0, locale = 'ar-SA', screenshotDir, executablePath } = {}) {
    this.options = { headless, slowMoMs, locale, executablePath };
    this.screenshotDir = screenshotDir;
    this.browser = null;
    this._launching = null;
  }

  async getBrowser() {
    if (this.browser && this.browser.isConnected()) return this.browser;
    if (!this._launching) {
      const { chromium } = require('playwright');
      this._launching = chromium.launch({
        headless: this.options.headless,
        slowMo: this.options.slowMoMs || 0,
        // الإغلاق الآمن يتم من خلالنا (حفظ حالة المهام أولاً) وليس بإغلاق Playwright الفوري
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        ...(this.options.executablePath ? { executablePath: this.options.executablePath } : {}),
      }).then((b) => { this.browser = b; this._launching = null; b.on('disconnected', () => { this.browser = null; }); return b; })
        .catch((e) => { this._launching = null; throw e; });
    }
    return this._launching;
  }

  /** سياق جديد معزول (جلسة مستقلة) مع مهلات افتراضية من إعدادات الموقع */
  async newSession({ navigationTimeoutMs = 20000, actionTimeoutMs = 8000, userAgent } = {}) {
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      locale: this.options.locale,
      viewport: { width: 1280, height: 860 },
      ignoreHTTPSErrors: false,
      ...(userAgent ? { userAgent } : {}),
    });
    context.setDefaultNavigationTimeout(navigationTimeoutMs);
    context.setDefaultTimeout(actionTimeoutMs);
    const page = await context.newPage();
    return { context, page };
  }

  async closeSession(session) {
    if (session?.context) await session.context.close().catch(() => {});
  }

  async screenshot(page, name) {
    if (!this.screenshotDir || !page || page.isClosed()) return null;
    try {
      fs.mkdirSync(this.screenshotDir, { recursive: true });
      const file = path.join(this.screenshotDir, `${name.replace(/[^a-z0-9_-]/gi, '_')}.png`);
      await page.screenshot({ path: file, fullPage: true, timeout: 5000 });
      return file;
    } catch { return null; }
  }

  async shutdown() {
    if (this.browser) await this.browser.close().catch(() => {});
    this.browser = null;
  }
}

module.exports = { BrowserEngine };
