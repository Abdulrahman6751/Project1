'use strict';
/**
 * آلية التعامل مع الأخطاء: أنواع أخطاء موحّدة + تصنيف أي خطأ خام + سياسة إعادة المحاولة.
 * المحوّلات (Adapters) ترمي هذه الأنواع، ومحرك المهام يقرر بناءً عليها:
 * إعادة المحاولة؟ إعادة تسجيل الدخول؟ فشل نهائي للسجل؟ أم إيقاف المهمة كلها؟
 */

class BotError extends Error {
  constructor(message, { type = 'unknown', retryable = false, fatal = false, relogin = false, cause, details } = {}) {
    super(message);
    this.name = 'BotError';
    this.type = type;           // نوع مختصر يُحفظ في قاعدة البيانات
    this.retryable = retryable; // هل تفيد إعادة المحاولة؟
    this.fatal = fatal;         // خطأ يخص الإعدادات/الحساب: يوقف المهمة بعد تكراره
    this.relogin = relogin;     // يحتاج إعادة تسجيل دخول قبل المحاولة التالية
    if (cause) this.cause = cause;
    if (details) this.details = details;
  }
}

const make = (type, defaults) => (message, extra = {}) => new BotError(message, { type, ...defaults, ...extra });

const Errors = {
  transient: make('transient', { retryable: true }),          // 5xx، انقطاع، الخدمة غير متاحة
  timeout: make('timeout', { retryable: true }),              // انتهاء مهلة انتظار
  captcha: make('captcha', { retryable: true }),              // رمز تحقق خاطئ/منتهي
  sessionExpired: make('session_expired', { retryable: true, relogin: true }),
  validation: make('validation'),                             // قيمة مدخلة مرفوضة: لا فائدة من الإعادة
  notFoundElement: make('selector_not_found', { fatal: true }), // عنصر غير موجود: غالباً إعدادات خاطئة
  auth: make('auth_failed', { fatal: true }),                 // بيانات الدخول خاطئة
  config: make('config', { fatal: true }),
  captchaUnavailable: make('captcha_unavailable', { fatal: true }), // لا توجد طريقة مصرّح بها لحل التحقق
  unexpected: make('unexpected', { retryable: true }),
};

/** تحويل أي خطأ (من Playwright أو الشبكة أو غيره) إلى BotError */
function classifyError(err) {
  if (err instanceof BotError) return err;
  const msg = String(err && err.message || err);
  if (err && err.name === 'TimeoutError' || /Timeout \d+ms exceeded|timed out/i.test(msg)) {
    return Errors.timeout('انتهت مهلة الانتظار: ' + firstLine(msg), { cause: err });
  }
  if (/net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|Target page, context or browser has been closed/i.test(msg)) {
    return Errors.transient('خطأ في الاتصال: ' + firstLine(msg), { cause: err });
  }
  return Errors.unexpected('خطأ غير متوقع: ' + firstLine(msg), { cause: err });
}

function firstLine(s) { return String(s).split('\n')[0].slice(0, 300); }

/** سياسة إعادة المحاولة مع تأخير متصاعد */
class RetryPolicy {
  constructor({ maxRetries = 3, retryBackoffMs = 500, backoffMultiplier = 2, maxBackoffMs = 30000 } = {}) {
    Object.assign(this, { maxRetries, retryBackoffMs, backoffMultiplier, maxBackoffMs });
  }
  shouldRetry(error, attempt) { return error.retryable && attempt <= this.maxRetries; }
  delayFor(attempt) {
    const base = this.retryBackoffMs * Math.pow(this.backoffMultiplier, Math.max(0, attempt - 1));
    return Math.min(this.maxBackoffMs, Math.round(base * (0.85 + Math.random() * 0.3)));
  }
}

const ERROR_LABELS_AR = {
  transient: 'خطأ مؤقت في الموقع/الشبكة',
  timeout: 'انتهاء مهلة الانتظار',
  captcha: 'فشل التحقق (CAPTCHA)',
  session_expired: 'انتهاء الجلسة',
  validation: 'قيمة غير صالحة',
  selector_not_found: 'عنصر غير موجود في الصفحة (راجع الإعدادات)',
  auth_failed: 'فشل تسجيل الدخول',
  config: 'خطأ في الإعدادات',
  captcha_unavailable: 'التحقق يتطلب تدخلاً بشرياً',
  unexpected: 'خطأ غير متوقع',
  invalid_input: 'قيمة مدخلة غير صالحة',
  cancelled: 'أُلغيت',
};

module.exports = { BotError, Errors, classifyError, RetryPolicy, ERROR_LABELS_AR };
