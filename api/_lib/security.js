'use strict';
/* Server-side helpers for the CHI verification endpoints: access check, masking, safe logging. */
const crypto = require('node:crypto');

const maskId = (id) => { const s = String(id || ''); return s.length <= 4 ? '****' : '*'.repeat(s.length - 4) + s.slice(-4); };

/** Constant-time comparison of the platform access key (header x-platform-key) with PLATFORM_ACCESS_KEY. */
function checkAccess(req, env) {
  const expected = env.PLATFORM_ACCESS_KEY || '';
  if (!expected) return { ok: false, status: 503, code: 'ACCESS_NOT_CONFIGURED', message: 'لم يُضبط مفتاح الوصول للمنصة (PLATFORM_ACCESS_KEY) على الخادم.' };
  const got = String((req.headers && (req.headers['x-platform-key'] || req.headers['X-Platform-Key'])) || '');
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!got || !crypto.timingSafeEqual(a, b)) return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'مفتاح الوصول غير صحيح.' };
  return { ok: true };
}

/** Operational log line: never the full ID, never response fields. */
function logEvent(event, data) {
  const safe = { ...data };
  if (safe.id) { safe.id = maskId(safe.id); }
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...safe }));
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 4096) throw new Error('too-large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

module.exports = { maskId, checkAccess, logEvent, send, readJson };
