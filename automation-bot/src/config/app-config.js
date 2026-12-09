'use strict';
/** إعدادات التطبيق العامة (config/app.json) مع إمكانية التجاوز بمتغيرات البيئة */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

function loadAppConfig(file = process.env.APP_CONFIG || path.join(ROOT, 'config', 'app.json')) {
  const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const out = {
    dashboard: { port: 3000, host: '127.0.0.1', ...(cfg.dashboard || {}) },
    browser: { headless: true, slowMoMs: 0, locale: 'ar-SA', screenshotOnError: true, ...(cfg.browser || {}) },
    storage: { dataDir: './data', ...(cfg.storage || {}) },
    safety: { maxConcurrency: 10, autoPauseAfterConsecutiveFatal: 5, ...(cfg.safety || {}) },
  };
  if (process.env.PORT) out.dashboard.port = Number(process.env.PORT);
  if (process.env.HOST) out.dashboard.host = process.env.HOST;
  if (process.env.HEADLESS) out.browser.headless = process.env.HEADLESS !== '0' && process.env.HEADLESS !== 'false';
  if (process.env.DATA_DIR) out.storage.dataDir = process.env.DATA_DIR;
  out.storage.dataDir = path.resolve(ROOT, out.storage.dataDir);
  return out;
}

module.exports = { loadAppConfig, ROOT };
