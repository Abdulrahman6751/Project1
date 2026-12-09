// Browser test of the AI assistant with a MOCKED Groq API (no network, no real key).
// node tests/ai.check.mjs <html> <xlsx> <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [html, xlsx, outDir] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1300, height: 1000 } });
const errors = []; const sent = [];
page.on('pageerror', (e) => errors.push(String(e)));
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };
await page.route('https://api.groq.com/**', async (route) => {
  const req = route.request();
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (req.url().endsWith('/models')) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'openai/gpt-oss-120b' }, { id: 'whisper-large-v3' }] }) });
  sent.push(req.postData());
  const reply = { answer: 'إليك المرضى المصريين لدى بوبا العربية — النتيجة المحسوبة تظهر أدناه.', query: { nationality: 'مصر', insurer: 'بوبا العربية' } };
  return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }) });
});
await page.goto('file://' + html);
await page.setInputFiles('#file', xlsx);
await page.waitForSelector('#results:not([hidden])');
await page.click('#nav [data-view=ai]');
await page.click('#aiSettings summary');
await page.fill('#aiKey', 'gsk_TEST_NOT_REAL');
await page.click('#aiModels');
await page.waitForSelector('.msg.bot:has-text("نموذجاً")');
console.log('models:', await page.$$eval('#aiModel option', (o) => o.map((x) => x.value)));
await page.fill('#aiInput', 'كم مريض مصري لدى بوبا؟');
await page.click('#aiSend');
await page.waitForSelector('.msg .local');
console.log('local result:', (await page.textContent('.msg .local')).slice(0, 160));
await page.click('.msg .local button');
await page.waitForSelector('.msg .local table.dt');
await page.locator('#ai').screenshot({ path: outDir + '/ai.png' });
// privacy check on the actual request body
const body = sent.join('\n');
const leaked = await page.evaluate((b) => {
  const r = window.__res || null; return null;
}, body);
const xs = await page.$$eval('.msg .local table.dt tbody tr td:nth-child(2)', (t) => t.map((x) => x.textContent));
const nameLeak = xs.filter((n) => n && n !== '—' && body.includes(n));
console.log('names shown locally:', xs.length, '| names found in request to Groq:', nameLeak.length);
console.log('request has key in body:', body.includes('gsk_TEST'), '| errors:', errors.length ? errors : 'none');
// error path: 401
await page.unroute('https://api.groq.com/**');
await page.route('https://api.groq.com/**', (route) => route.fulfill({ status: 401, headers: cors, body: '{"error":{"message":"Invalid API Key"}}' }));
await page.click('.ai-chips button >> nth=0');
await page.waitForSelector('.msg.err');
console.log('401 message:', await page.textContent('.msg.err'));
await browser.close();
