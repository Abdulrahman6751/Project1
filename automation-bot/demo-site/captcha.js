'use strict';
/**
 * CAPTCHA تجريبية خاصة بالمشروع: صورة SVG برموز مشوّهة وخطوط تشويش.
 * الغرض منها اختبار آلية تعامل البوت مع خطوات التحقق في موقعنا التجريبي فقط.
 */
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // بدون الأحرف المتشابهة (0/O، 1/I/L)

function randomCode(len = 5) {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}

function renderSvg(code) {
  const w = 160, h = 54;
  const r = (a, b) => a + Math.random() * (b - a);
  let lines = '';
  for (let i = 0; i < 7; i++) {
    lines += `<line x1="${r(0, w)}" y1="${r(0, h)}" x2="${r(0, w)}" y2="${r(0, h)}" stroke="hsl(${r(190, 240)},40%,${r(45, 70)}%)" stroke-width="${r(1, 2.2)}"/>`;
  }
  let dots = '';
  for (let i = 0; i < 40; i++) dots += `<circle cx="${r(0, w)}" cy="${r(0, h)}" r="${r(0.5, 1.6)}" fill="#7a8aa5" opacity="0.6"/>`;
  let chars = '';
  [...code].forEach((ch, i) => {
    const x = 18 + i * 27 + r(-3, 3), y = 36 + r(-5, 5), rot = r(-25, 25);
    chars += `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" font-family="monospace" font-size="${r(26, 31)}" font-weight="700" fill="hsl(${r(200, 230)},55%,${r(20, 35)}%)">${ch}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#eef3fa"/>${dots}${lines}${chars}</svg>`;
}

module.exports = { randomCode, renderSvg };
