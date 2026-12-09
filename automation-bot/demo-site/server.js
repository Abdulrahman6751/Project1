'use strict';
/**
 * الموقع التجريبي: "بوابة الاستعلام الموحّدة" (موقع وهمي من تصميم المشروع).
 *
 * يحاكي مواقع الاستعلام الحقيقية:
 *  - تسجيل دخول باسم مستخدم وكلمة مرور + CAPTCHA
 *  - صفحة استعلام (نوع الاستعلام، رقم الهوية، CAPTCHA)
 *  - صفحة نتائج منفصلة بجدول (حقل: قيمة) أو رسالة "لا توجد بيانات"
 *  - أخطاء مؤقتة عشوائية (503) وانتهاء الجلسة، لاختبار إعادة المحاولة وإعادة الدخول
 *  - بوابة ثانية بتصميم مختلف (/alt) لإثبات أن البوت يعمل بالإعدادات لا بالبرمجة الثابتة
 *  - واجهة API رسمية (/api/v1) بمفتاح، لاختبار محوّل التكامل المصرّح به
 */
const express = require('express');
const crypto = require('node:crypto');
const { beneficiaries, commercialRecords } = require('./data');
const { randomCode, renderSvg } = require('./captcha');

const USERS = { demo: 'Demo@123', operator: 'Operator@123' };

function createDemoApp(opts = {}) {
  const cfg = {
    failureRate: Number(opts.failureRate ?? process.env.DEMO_FAILURE_RATE ?? 0.05),
    minLatency: Number(opts.minLatency ?? process.env.DEMO_MIN_LATENCY ?? 80),
    maxLatency: Number(opts.maxLatency ?? process.env.DEMO_MAX_LATENCY ?? 400),
    sessionTtlMs: Number(opts.sessionTtlMs ?? process.env.DEMO_SESSION_TTL_MS ?? 10 * 60 * 1000),
    testMode: String(opts.testMode ?? process.env.DEMO_TEST_MODE ?? '1') !== '0',
    testKey: opts.testKey ?? process.env.DEMO_TEST_KEY ?? 'local-test-key',
    apiKey: opts.apiKey ?? process.env.DEMO_API_KEY ?? 'demo-api-key-123',
  };
  const sessions = new Map();
  const stats = { inquiries: 0, transientErrors: 0, logins: 0, apiCalls: 0 };
  const lastIssued = {};

  const app = express();
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false }));

  // ---------- جلسات مبسطة بالكوكيز ----------
  app.use((req, res, next) => {
    const m = /(?:^|;\s*)DEMOSID=([a-f0-9]+)/.exec(req.headers.cookie || '');
    let sid = m && m[1];
    let s = sid && sessions.get(sid);
    if (!s) {
      sid = crypto.randomBytes(16).toString('hex');
      s = { captcha: {}, user: null, lastActive: Date.now(), results: new Map() };
      sessions.set(sid, s);
      res.setHeader('Set-Cookie', `DEMOSID=${sid}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (s.user && Date.now() - s.lastActive > cfg.sessionTtlMs) { s.user = null; s.expired = true; }
    s.lastActive = Date.now();
    req.demoSession = s;
    next();
  });

  const delay = () => new Promise((r) => setTimeout(r, cfg.minLatency + Math.random() * (cfg.maxLatency - cfg.minLatency)));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const checkCaptcha = (s, ctx, value) => {
    const expected = s.captcha[ctx];
    delete s.captcha[ctx]; // استخدام لمرة واحدة
    return !!expected && String(value || '').trim().toUpperCase() === expected;
  };

  const layout = (title, body, { user, portal = 'main' } = {}) => `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | ${portal === 'alt' ? 'منصة السجلات التجارية (تجريبية)' : 'بوابة الاستعلام الموحّدة (تجريبية)'}</title>
<link rel="stylesheet" href="/static/site.css"></head>
<body class="portal-${portal}">
<header class="topbar"><div class="wrap">
  <div class="brand"><span class="logo">${portal === 'alt' ? 'س ت' : 'ب س'}</span>
    <div><strong>${portal === 'alt' ? 'منصة التحقق من السجلات التجارية' : 'بوابة الاستعلام الموحّدة'}</strong><small>موقع تجريبي لأغراض اختبار الأتمتة — بيانات وهمية</small></div></div>
  <nav>${portal === 'alt' ? '<a href="/alt">التحقق من سجل</a><a href="/">البوابة الرئيسية</a>'
    : user ? `<a href="/inquiry">استعلام جديد</a><span class="user">مرحباً، ${esc(user)}</span><a href="/logout" id="logoutLink">تسجيل الخروج</a>` : '<a href="/login">تسجيل الدخول</a>'}</nav>
</div></header>
<main class="wrap">${body}</main>
<footer class="wrap foot">© 2026 بيئة اختبار — جميع البيانات المعروضة وهمية ولا تمثل أشخاصاً أو جهات حقيقية.</footer>
</body></html>`;

  const captchaBlock = (ctx) => `
    <div class="field captcha-field">
      <label for="captchaInput">رمز التحقق</label>
      <div class="captcha-row">
        <img id="captchaImage" class="captcha-img" src="/captcha.svg?ctx=${ctx}&t=${Date.now()}" alt="رمز التحقق" width="160" height="54">
        <a href="#" class="refresh" onclick="var i=document.getElementById('captchaImage');i.src='/captcha.svg?ctx=${ctx}&t='+Date.now();return false;">تحديث الرمز</a>
      </div>
      <input id="captchaInput" name="captcha" type="text" autocomplete="off" required placeholder="أدخل الرموز الظاهرة في الصورة">
    </div>`;

  const requireLogin = (req, res, next) => {
    if (req.demoSession.user) return next();
    res.redirect(req.demoSession.expired ? '/login?expired=1' : '/login');
  };

  app.get('/static/site.css', (req, res) => res.type('css').send(SITE_CSS));

  app.get('/captcha.svg', (req, res) => {
    const ctx = ['login', 'inquiry', 'alt'].includes(req.query.ctx) ? req.query.ctx : 'inquiry';
    const code = randomCode();
    req.demoSession.captcha[ctx] = code;
    lastIssued[ctx] = code; // للاختبارات الآلية فقط (يُقرأ من داخل العملية نفسها)
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(renderSvg(code));
  });

  // نقطة اختبار لموقعنا التجريبي فقط: تُرجع إجابة CAPTCHA الحالية للجلسة نفسها عند تقديم مفتاح الاختبار.
  // معطّلة عند DEMO_TEST_MODE=0. هذا ليس تجاوزاً لحماية موقع خارجي، بل خطّاف اختبار يملكه المشروع.
  app.get('/__test/captcha', (req, res) => {
    if (!cfg.testMode || req.get('X-Test-Key') !== cfg.testKey) return res.status(403).json({ error: 'test hook disabled or bad key' });
    const ctx = String(req.query.ctx || 'inquiry');
    const answer = req.demoSession.captcha[ctx];
    if (!answer) return res.status(404).json({ error: 'no captcha issued for this session/context' });
    res.json({ answer });
  });
  app.get('/__test/stats', (req, res) => res.json({ ...stats, sessions: sessions.size }));
  // محاكاة انتهاء جميع الجلسات (لاختبار إعادة تسجيل الدخول التلقائي)
  app.post('/__test/expire-sessions', (req, res) => {
    if (!cfg.testMode || req.get('X-Test-Key') !== cfg.testKey) return res.status(403).json({ error: 'forbidden' });
    let n = 0;
    for (const s of sessions.values()) if (s.user) { s.user = null; s.expired = true; n++; }
    res.json({ expired: n });
  });

  app.get('/', (req, res) => res.send(layout('الرئيسية', `
    <section class="hero"><h1>خدمات الاستعلام الإلكتروني</h1>
    <p>استعلم عن حالة التغطية التأمينية للمستفيدين برقم الهوية أو الإقامة.</p>
    <div class="cards">
      <a class="card" href="/inquiry"><h3>الاستعلام عن التغطية التأمينية</h3><p>يتطلب تسجيل الدخول</p></a>
      <a class="card" href="/alt"><h3>التحقق من السجل التجاري</h3><p>منصة مختلفة التصميم — بدون تسجيل دخول</p></a>
    </div></section>`, { user: req.demoSession.user })));

  // ---------- تسجيل الدخول ----------
  app.get('/login', (req, res) => {
    const msg = req.query.expired ? '<div class="alert alert-warning" role="alert">انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.</div>' : '';
    res.send(layout('تسجيل الدخول', loginForm(msg)));
  });
  const loginForm = (msg, username = '') => `
    <section class="panel narrow"><h1>تسجيل الدخول</h1>${msg}
    <form method="post" action="/login" id="loginForm" class="form">
      <div class="field"><label for="username">اسم المستخدم</label><input id="username" name="username" value="${esc(username)}" required autocomplete="username"></div>
      <div class="field"><label for="password">كلمة المرور</label><input id="password" name="password" type="password" required autocomplete="current-password"></div>
      ${captchaBlock('login')}
      <button type="submit" id="loginBtn" class="btn">دخول</button>
      <p class="hint">حسابات تجريبية: demo / Demo@123 — operator / Operator@123</p>
    </form></section>`;

  app.post('/login', async (req, res) => {
    await delay();
    const { username = '', password = '', captcha = '' } = req.body;
    const s = req.demoSession;
    if (!checkCaptcha(s, 'login', captcha)) return res.status(400).send(layout('تسجيل الدخول', loginForm('<div class="alert alert-danger" role="alert">رمز التحقق غير صحيح.</div>', username)));
    if (USERS[username] !== password) return res.status(401).send(layout('تسجيل الدخول', loginForm('<div class="alert alert-danger" role="alert">اسم المستخدم أو كلمة المرور غير صحيحة.</div>', username)));
    s.user = username; s.expired = false; stats.logins++;
    res.redirect('/inquiry');
  });
  app.get('/logout', (req, res) => { req.demoSession.user = null; res.redirect('/login'); });

  // ---------- الاستعلام ----------
  const inquiryForm = (msg = '', values = {}) => `
    <section class="panel"><h1>الاستعلام عن التغطية التأمينية</h1>
    <p class="muted">أدخل بيانات المستفيد ثم اضغط «استعلام».</p>${msg}
    <form method="post" action="/inquiry" id="inquiryForm" class="form grid">
      <div class="field"><label for="inquiryType">نوع الاستعلام</label>
        <select id="inquiryType" name="inquiryType">
          <option value="coverage" ${values.inquiryType !== 'policy' ? 'selected' : ''}>حالة التغطية التأمينية</option>
          <option value="policy" ${values.inquiryType === 'policy' ? 'selected' : ''}>تفاصيل الوثيقة</option>
        </select></div>
      <div class="field"><label for="beneficiaryId">رقم الهوية / الإقامة</label>
        <input id="beneficiaryId" name="beneficiaryId" inputmode="numeric" maxlength="10" placeholder="مثال: 1012345678" value="${esc(values.beneficiaryId)}" required></div>
      ${captchaBlock('inquiry')}
      <div class="actions"><button type="submit" id="searchBtn" class="btn">استعلام</button><button type="reset" class="btn btn-ghost">مسح</button></div>
    </form></section>`;

  app.get('/inquiry', requireLogin, (req, res) => res.send(layout('استعلام', inquiryForm(), { user: req.demoSession.user })));

  app.post('/inquiry', requireLogin, async (req, res) => {
    await delay();
    const s = req.demoSession;
    const { beneficiaryId = '', captcha = '', inquiryType = 'coverage' } = req.body;
    const values = { beneficiaryId, inquiryType };
    if (Math.random() < cfg.failureRate) {
      stats.transientErrors++;
      return res.status(503).send(layout('الخدمة غير متاحة', '<section class="panel"><div class="alert alert-danger service-error" role="alert">الخدمة غير متاحة مؤقتاً، يرجى المحاولة لاحقاً.</div></section>', { user: s.user }));
    }
    if (!checkCaptcha(s, 'inquiry', captcha)) return res.status(400).send(layout('استعلام', inquiryForm('<div class="alert alert-danger" role="alert">رمز التحقق غير صحيح.</div>', values), { user: s.user }));
    const id = String(beneficiaryId).trim();
    if (!/^[12]\d{9}$/.test(id)) return res.status(400).send(layout('استعلام', inquiryForm('<div class="alert alert-danger validation-error" role="alert">رقم الهوية غير صحيح، يجب أن يتكون من 10 أرقام ويبدأ بـ 1 أو 2.</div>', values), { user: s.user }));
    stats.inquiries++;
    const ref = crypto.randomBytes(6).toString('hex');
    s.results.set(ref, { id, inquiryType, record: beneficiaries.get(id) || null, at: new Date() });
    res.redirect(`/inquiry/result?ref=${ref}`);
  });

  app.get('/inquiry/result', requireLogin, (req, res) => {
    const s = req.demoSession;
    const r = s.results.get(String(req.query.ref));
    if (!r) return res.redirect('/inquiry');
    const rec = r.record;
    const body = rec ? `
      <div class="result-meta">رقم الطلب: <b>${esc(req.query.ref)}</b> — وقت الاستعلام: ${r.at.toLocaleString('ar-SA-u-nu-latn')}</div>
      <div class="status-banner status-${rec.status === 'ساري' ? 'ok' : 'bad'}">حالة التأمين: <span id="statusBadge">${esc(rec.status)}</span></div>
      <table class="result-table" id="resultTable">
        <tbody>
          <tr><th>اسم المستفيد</th><td>${esc(rec.name)}</td></tr>
          <tr><th>رقم الهوية</th><td>${esc(rec.idNumber)}</td></tr>
          <tr><th>الجنسية</th><td>${esc(rec.nationality)}</td></tr>
          <tr><th>حالة التأمين</th><td>${esc(rec.status)}</td></tr>
          <tr><th>شركة التأمين</th><td>${esc(rec.company)}</td></tr>
          <tr><th>رقم الوثيقة</th><td>${esc(rec.policyNumber)}</td></tr>
          <tr><th>فئة التغطية</th><td>${esc(rec.coverageClass)}</td></tr>
          <tr><th>تاريخ انتهاء الوثيقة</th><td>${rec.expiryDate ? esc(rec.expiryDate) : '—'}</td></tr>
        </tbody>
      </table>`
      : `<div class="alert alert-warning no-data" role="alert">لا توجد بيانات تأمين مسجلة لرقم الهوية المدخل (${esc(r.id)}).</div>`;
    res.send(layout('نتيجة الاستعلام', `<section class="panel" id="resultsSection"><h1>نتيجة الاستعلام</h1>${body}
      <div class="actions"><a class="btn" href="/inquiry" id="newInquiry">استعلام جديد</a></div></section>`, { user: s.user }));
  });

  // ---------- البوابة الثانية (تصميم مختلف، النتائج في نفس الصفحة بجدول أعمدة) ----------
  const altPage = (inner = '', value = '') => layout('التحقق من سجل تجاري', `
    <section class="panel"><h1>التحقق من صلاحية سجل تجاري</h1>
    <form method="post" action="/alt/verify" class="form grid" id="verifyForm">
      <div class="field"><label for="cr">رقم السجل التجاري</label><input id="cr" name="crNumber" placeholder="10 أرقام تبدأ بـ 7" value="${esc(value)}"></div>
      ${captchaBlock('alt')}
      <div class="actions"><button class="btn" type="submit" data-action="verify">تحقق</button></div>
    </form>
    <div id="resultsGrid">${inner}</div></section>`, { portal: 'alt' });

  app.get('/alt', (req, res) => res.send(altPage()));
  app.post('/alt/verify', async (req, res) => {
    await delay();
    const s = req.demoSession;
    const value = String(req.body.crNumber || '').trim();
    if (Math.random() < cfg.failureRate) { stats.transientErrors++; return res.status(503).send(altPage('<p class="error-box">تعذر الاتصال بالخادم، حاول لاحقاً.</p>', value)); }
    if (!checkCaptcha(s, 'alt', req.body.captcha)) return res.status(400).send(altPage('<p class="error-box">رمز التحقق خاطئ</p>', value));
    if (!/^7\d{9}$/.test(value)) return res.status(400).send(altPage('<p class="error-box invalid">صيغة رقم السجل غير صحيحة</p>', value));
    stats.inquiries++;
    const rec = commercialRecords.get(value);
    if (!rec) return res.send(altPage('<p class="empty-box">لم يتم العثور على سجل بهذا الرقم</p>', value));
    res.send(altPage(`<table class="grid-table"><thead><tr><th>رقم السجل</th><th>اسم المنشأة</th><th>المدينة</th><th>الحالة</th><th>تاريخ الانتهاء</th></tr></thead>
      <tbody><tr><td>${esc(rec.crNumber)}</td><td>${esc(rec.companyName)}</td><td>${esc(rec.city)}</td><td>${esc(rec.status)}</td><td>${esc(rec.expiryDate)}</td></tr></tbody></table>`, value));
  });

  // ---------- واجهة API رسمية (تكامل مصرّح به بمفتاح) ----------
  app.get('/api/v1/coverage/:id', async (req, res) => {
    await delay();
    if (req.get('X-API-Key') !== cfg.apiKey) return res.status(401).json({ error: 'invalid_api_key' });
    stats.apiCalls++;
    if (Math.random() < cfg.failureRate) { stats.transientErrors++; return res.status(503).json({ error: 'service_unavailable' }); }
    const id = String(req.params.id);
    if (!/^[12]\d{9}$/.test(id)) return res.status(422).json({ error: 'invalid_id', message: 'رقم الهوية غير صحيح' });
    const rec = beneficiaries.get(id);
    if (!rec) return res.status(404).json({ found: false });
    res.json({ found: true, data: { beneficiary: { id: rec.idNumber, name: rec.name }, coverage: { status: rec.status, insurer: rec.company, policyNumber: rec.policyNumber, expiresOn: rec.expiryDate || null } } });
  });

  app.locals.stats = stats;
  app.locals.lastIssued = lastIssued;
  app.locals.cfg = cfg;
  return app;
}

const SITE_CSS = `
*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",Tahoma,Arial,sans-serif;background:#f3f6fb;color:#1c2a3f}
.wrap{max-width:980px;margin:0 auto;padding:0 18px}
.topbar{background:#0f3b6e;color:#fff}.portal-alt .topbar{background:#21563f}
.topbar .wrap{display:flex;justify-content:space-between;align-items:center;min-height:64px;gap:12px;flex-wrap:wrap}
.brand{display:flex;gap:10px;align-items:center}.brand small{display:block;opacity:.75;font-size:12px}
.logo{width:40px;height:40px;border-radius:10px;background:#fff;color:#0f3b6e;display:grid;place-items:center;font-weight:800}
nav{display:flex;gap:14px;align-items:center}nav a{color:#fff;text-decoration:none}nav .user{opacity:.8}
.panel{background:#fff;border:1px solid #dde5f0;border-radius:12px;padding:24px;margin:24px 0;box-shadow:0 2px 6px rgba(15,59,110,.05)}
.panel.narrow{max-width:440px;margin:40px auto}h1{font-size:22px;margin-top:0}
.form .field{margin-bottom:14px;display:flex;flex-direction:column;gap:6px}.form.grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px}
.form.grid .captcha-field,.form.grid .actions{grid-column:1/-1}
label{font-weight:600;font-size:14px}input,select{padding:10px 12px;border:1px solid #c4d0e0;border-radius:8px;font-size:15px}
.captcha-row{display:flex;align-items:center;gap:12px}.captcha-img{border:1px solid #c4d0e0;border-radius:6px}.refresh{font-size:13px}
.btn{background:#0f3b6e;color:#fff;border:0;border-radius:8px;padding:10px 22px;font-size:15px;cursor:pointer;text-decoration:none;display:inline-block}
.portal-alt .btn{background:#21563f}.btn-ghost{background:#e7edf5;color:#0f3b6e}.actions{display:flex;gap:10px;margin-top:8px}
.alert{padding:12px 14px;border-radius:8px;margin:12px 0}.alert-danger{background:#fdecec;color:#9b1c1c;border:1px solid #f5c2c2}
.alert-warning{background:#fff7e6;color:#8a5a00;border:1px solid #f3d9a4}
.result-table{width:100%;border-collapse:collapse;margin:12px 0}.result-table th,.result-table td{border:1px solid #dde5f0;padding:10px 12px;text-align:right}
.result-table th{background:#f0f4fa;width:34%}.status-banner{padding:10px 14px;border-radius:8px;font-weight:700}
.status-ok{background:#e7f6ec;color:#1d6b3a}.status-bad{background:#fdecec;color:#9b1c1c}.result-meta{color:#5a6b85;font-size:13px;margin-bottom:8px}
.grid-table{width:100%;border-collapse:collapse;margin-top:16px}.grid-table th{background:#21563f;color:#fff}.grid-table th,.grid-table td{padding:9px;border:1px solid #cfe0d6}
.error-box{color:#9b1c1c;background:#fdecec;padding:10px;border-radius:8px}.empty-box{background:#f4f4f4;padding:10px;border-radius:8px}
.hero{padding:30px 0}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}
.card{background:#fff;border:1px solid #dde5f0;border-radius:12px;padding:18px;color:inherit;text-decoration:none}.card:hover{border-color:#0f3b6e}
.muted,.hint{color:#5a6b85;font-size:13px}.foot{color:#7a889c;font-size:12px;padding:20px 18px}
@media(max-width:640px){.form.grid{grid-template-columns:1fr}}`;

function startDemoSite(opts = {}) {
  const port = Number(opts.port ?? process.env.DEMO_PORT ?? 4000);
  const app = createDemoApp(opts);
  return new Promise((resolve) => {
    const server = app.listen(port, '127.0.0.1', () => resolve({ app, server, port: server.address().port }));
  });
}

if (require.main === module) {
  startDemoSite().then(({ port }) => console.log(`[demo-site] الموقع التجريبي يعمل على http://localhost:${port}`));
}

module.exports = { createDemoApp, startDemoSite };
