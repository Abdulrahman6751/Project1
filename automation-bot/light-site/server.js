'use strict';
/**
 * موقع خفيف جداً: صفحة واحدة فيها رقم استعلام + CAPTCHA + النتيجة في نفس الصفحة.
 * بدون Express وبدون تسجيل دخول — مكتبة http المدمجة في Node فقط.
 *
 * الـ CAPTCHA حقيقية (صورة SVG مشوّهة، تتغير مع كل تحميل، تُستخدم مرة واحدة).
 * البوت يجتازها بطريقتين فقط، وكلتاهما بإذن صاحب الموقع:
 *   1) خطّاف اختبار: GET /__test/captcha مع الترويسة X-Test-Key (مفتاح يملكه صاحب الموقع)
 *   2) تدخل بشري: تظهر الصورة في لوحة التحكم ويكتبها المستخدم
 * التشغيل: node light-site/server.js  (المنفذ 5000، أو LIGHT_PORT)
 */
const http = require('node:http');
const crypto = require('node:crypto');
const { randomCode, renderSvg } = require('../demo-site/captcha');

// بيانات وهمية: 40 رقم استعلام (8 أرقام تبدأ بـ 5)
const RECORDS = new Map();
for (let i = 0; i < 40; i++) {
  const id = String(50000000 + i * 1237);
  RECORDS.set(id, {
    owner: ['مؤسسة النور', 'شركة الريان', 'مكتب الأمل', 'مصنع الشمال'][i % 4] + ' ' + (i + 1),
    status: ['صالح', 'منتهي', 'صالح', 'معلّق'][i % 4],
    expiry: `202${6 + (i % 3)}-${String((i % 12) + 1).padStart(2, '0')}-15`,
  });
}

function createLightServer({ testKey = process.env.LIGHT_TEST_KEY || 'light-test-key', testMode = process.env.LIGHT_TEST_MODE !== '0' } = {}) {
  const sessions = new Map(); // sid → رمز CAPTCHA الحالي
  const stats = { solvedOk: 0, solvedWrong: 0 };
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const page = (result = '', value = '') => `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>استعلام سريع</title>
<style>body{font-family:Tahoma,Arial;background:#f5f5f5;margin:0}main{max-width:460px;margin:50px auto;background:#fff;padding:24px;border-radius:10px;box-shadow:0 1px 4px #0002}
label{display:block;margin:12px 0 4px;font-weight:bold}input{width:100%;padding:9px;box-sizing:border-box;border:1px solid #bbb;border-radius:6px}
button{margin-top:14px;padding:10px 20px;background:#333;color:#fff;border:0;border-radius:6px;cursor:pointer}img{margin-top:6px;border:1px solid #ccc;border-radius:4px}
.ok{background:#eef8ee;padding:12px;border-radius:6px;margin-top:16px}.err{background:#fdeeee;color:#a00;padding:10px;border-radius:6px;margin-top:16px}dt{font-weight:bold}dd{margin:0 0 8px}</style></head>
<body><main><h2>استعلام سريع</h2>
<form method="post" action="/">
<label for="q">رقم الاستعلام</label><input id="q" name="q" value="${esc(value)}" placeholder="8 أرقام">
<label for="cap">رمز التحقق</label><img id="capImg" src="/captcha.svg?t=${Date.now()}" width="160" height="54" alt="captcha">
<input id="cap" name="cap" autocomplete="off">
<button type="submit">تحقق</button></form>${result}</main></body></html>`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let sid = (/(?:^|;\s*)LSID=([a-f0-9]+)/.exec(req.headers.cookie || '') || [])[1];
    if (!sid || !sessions.has(sid)) { sid = crypto.randomBytes(12).toString('hex'); sessions.set(sid, null); res.setHeader('Set-Cookie', `LSID=${sid}; Path=/; HttpOnly`); }
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };

    if (req.method === 'GET' && url.pathname === '/captcha.svg') {
      const code = randomCode();
      sessions.set(sid, code);
      return send(200, 'image/svg+xml', renderSvg(code));
    }
    if (req.method === 'GET' && url.pathname === '/__test/captcha') {
      if (!testMode || req.headers['x-test-key'] !== testKey) return send(403, 'application/json', '{"error":"forbidden"}');
      const answer = sessions.get(sid);
      return answer ? send(200, 'application/json', JSON.stringify({ answer })) : send(404, 'application/json', '{"error":"no captcha"}');
    }
    if (req.method === 'GET' && url.pathname === '/__test/stats') return send(200, 'application/json', JSON.stringify(stats));
    if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html', page());
    if (req.method === 'POST' && url.pathname === '/') {
      let body = ''; for await (const c of req) body += c;
      const f = new URLSearchParams(body);
      const q = (f.get('q') || '').trim();
      const expected = sessions.get(sid); sessions.set(sid, null); // لمرة واحدة
      if (!expected || (f.get('cap') || '').trim().toUpperCase() !== expected) {
        stats.solvedWrong++;
        return send(400, 'text/html', page('<div class="err" id="err">رمز التحقق خطأ</div>', q));
      }
      stats.solvedOk++;
      if (!/^5\d{7}$/.test(q)) return send(400, 'text/html', page('<div class="err" id="invalid">رقم الاستعلام غير صحيح</div>', q));
      const r = RECORDS.get(q);
      return send(200, 'text/html', page(r
        ? `<div class="ok" id="result"><dl><dt>المالك</dt><dd>${esc(r.owner)}</dd><dt>الحالة</dt><dd>${esc(r.status)}</dd><dt>تاريخ الانتهاء</dt><dd>${esc(r.expiry)}</dd></dl></div>`
        : '<div class="err" id="none">لا توجد نتيجة</div>', q));
    }
    send(404, 'text/plain', 'Not found');
  });
  server.stats = stats;
  return server;
}

function startLightSite(port = Number(process.env.LIGHT_PORT || 5000)) {
  const server = createLightServer();
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, port: server.address().port })));
}

if (require.main === module) startLightSite().then(({ port }) => console.log(`[light-site] الموقع الخفيف: http://localhost:${port}`));

module.exports = { createLightServer, startLightSite, RECORDS };
