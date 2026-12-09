'use strict';
/**
 * استراتيجيات التعامل مع CAPTCHA:
 *  - none      : الموقع لا يستخدم تحققاً.
 *  - test-hook : لمواقع المشروع التجريبية فقط. الموقع التجريبي يوفّر نقطة اختبار محمية بمفتاح
 *                تعيد إجابة الرمز للجلسة نفسها. هذا ليس كسراً لـ CAPTCHA، بل خطّاف اختبار يملكه المشروع.
 *  - manual    : تدخل بشري. يلتقط البوت صورة الرمز ويعرضها في لوحة التحكم وينتظر المستخدم ليكتبه.
 *                هذه هي الطريقة المعتمدة لأي موقع خارجي يظهر فيه تحقق.
 *
 * لا يوجد (ولن يُضاف) أي حلّال آلي لـ CAPTCHA مواقع خارجية. للمواقع الخارجية: API رسمي (محوّل http-api)
 * أو التحقق اليدوي.
 */
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const { Errors } = require('../engine/errors');
const { resolveLocator } = require('../engine/locators');

/** وسيط طلبات التحقق اليدوي بين البوت ولوحة التحكم */
class CaptchaBroker extends EventEmitter {
  constructor() { super(); this.pending = new Map(); }
  request({ siteId, jobId, worker, context, image, timeoutMs = 300000 }) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.emit('resolved', { id, timeout: true });
        reject(Errors.captchaUnavailable('انتهت مهلة انتظار إدخال رمز التحقق يدوياً'));
      }, timeoutMs);
      this.pending.set(id, { id, siteId, jobId, worker, context, image, createdAt: new Date().toISOString(), resolve, reject, timer });
      this.emit('request', this.publicView(id));
    });
  }
  publicView(id) {
    const p = this.pending.get(id);
    if (!p) return null;
    const { resolve, reject, timer, ...rest } = p;
    return rest;
  }
  list() { return [...this.pending.keys()].map((id) => this.publicView(id)); }
  answer(id, answer) {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    p.resolve(String(answer || '').trim());
    this.emit('resolved', { id });
    return true;
  }
  cancel(id, reason = 'أُلغي طلب التحقق') {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    p.reject(Errors.captchaUnavailable(reason));
    this.emit('resolved', { id, cancelled: true });
    return true;
  }
  cancelForJob(jobId) { for (const p of [...this.pending.values()]) if (p.jobId === jobId) this.cancel(p.id, 'أُوقفت المهمة'); }
}

function getPath(obj, p) { return String(p || '').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj); }

async function waitImageLoaded(locator) {
  await locator.waitFor({ state: 'visible' });
  await locator.evaluate((img) => (img.tagName !== 'IMG' || (img.complete && img.naturalWidth > 0)) ? true
    : new Promise((r) => { img.addEventListener('load', () => r(true), { once: true }); img.addEventListener('error', () => r(false), { once: true }); }));
}

const solvers = {
  none: { async solve() { return null; } },

  'test-hook': {
    async solve({ page, site, context }) {
      const c = site.captcha;
      if (c.image) await waitImageLoaded(resolveLocator(page, c.image));
      const ctxName = (c.contexts && c.contexts[context]) || context;
      const url = new URL(c.testHook.url.replace('{context}', encodeURIComponent(ctxName)), site.baseUrl).toString();
      // نفس كوكيز جلسة المتصفح، فيُعاد رمز هذه الجلسة تحديداً
      const res = await page.context().request.get(url, { headers: { [c.testHook.header || 'X-Test-Key']: c.testHook.key || '' } });
      if (!res.ok()) throw Errors.captchaUnavailable(`خطّاف الاختبار رفض الطلب (HTTP ${res.status()}) — تأكد أن الموقع تجريبي وأن المفتاح صحيح`);
      const answer = getPath(await res.json(), c.testHook.answerPath || 'answer');
      if (!answer) throw Errors.captcha('لم يُرجع خطّاف الاختبار رمزاً');
      return String(answer);
    },
  },

  manual: {
    async solve({ page, site, context, broker, jobId, worker, logger }) {
      if (!broker) throw Errors.captchaUnavailable('التحقق اليدوي غير متاح في هذا الوضع');
      const c = site.captcha;
      let image = null;
      if (c.image) {
        const img = resolveLocator(page, c.image);
        await waitImageLoaded(img);
        image = 'data:image/png;base64,' + (await img.screenshot()).toString('base64');
      }
      logger?.warn('ظهر رمز تحقق — بانتظار إدخاله يدوياً من لوحة التحكم', { meta: { context } });
      return broker.request({ siteId: site.id, jobId, worker, context, image, timeoutMs: c.manualTimeoutMs || 300000 });
    },
  },
};

function getSolver(strategy) {
  const s = solvers[strategy || 'none'];
  if (!s) throw Errors.config(`استراتيجية CAPTCHA غير معروفة: ${strategy}`);
  return s;
}

module.exports = { CaptchaBroker, getSolver, solvers, getPath };
