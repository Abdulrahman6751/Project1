'use strict';
/** تشغيل الموقع التجريبي ولوحة التحكم معاً: npm start */
const { startDemoSite } = require('../demo-site/server');
const { startDashboard } = require('../src/server');
const { startLightSite } = require('../light-site/server');

(async () => {
  const demo = await startDemoSite();
  console.log(`[demo-site] الموقع التجريبي:  http://localhost:${demo.port}`);
  const light = await startLightSite();
  console.log(`[light-site] الموقع الخفيف:    http://localhost:${light.port}`);
  const dash = await startDashboard();
  console.log(`[dashboard] لوحة التحكم:      http://localhost:${dash.port}`);
  let closingAt = 0;
  const stop = async () => {
    // إشارة ثانية بعد 3 ثوانٍ = إغلاق فوري (npm قد يكرر الإشارة نفسها فوراً فنتجاهلها)
    if (closingAt) { if (Date.now() - closingAt > 3000) process.exit(1); return; }
    closingAt = Date.now();
    console.log('\nجارٍ الإيقاف الآمن (حفظ حالة المهام)…');
    await dash.shutdown();
    demo.server.close();
    light.server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((e) => { console.error(e); process.exit(1); });
