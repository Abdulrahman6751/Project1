// Builds a single self-contained HTML file (works offline, double-click to open): dist/non-saudi-patients-analyzer.html
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let html = readFileSync(join(root, 'index.html'), 'utf8');
// CSS: inline the stylesheet, and its url(../assets/…) images as data URIs so the single file needs nothing else
const inlineUrls = (css, cssPath) => css.replace(/url\("?(\.\.\/assets\/[^")]+)"?\)/g, (_, rel) => {
  const file = join(root, dirname(cssPath), rel);
  const mime = rel.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
  return `url("data:${mime};base64,${readFileSync(file).toString('base64')}")`;
});
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, p) => `<style>\n${inlineUrls(readFileSync(join(root, p), 'utf8'), p)}\n</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, p) => `<script>\n${readFileSync(join(root, p), 'utf8').replace(/<\/script/gi, '<\\/script')}\n</script>`);
mkdirSync(join(root, 'dist'), { recursive: true });
const out = join(root, 'dist', 'non-saudi-patients-analyzer.html');
writeFileSync(out, html);
// index.html for static hosting (Vercel serves dist/ — see vercel.json)
writeFileSync(join(root, 'dist', 'index.html'), html);
// pdf.js is loaded on demand (only when the employee drops a result PDF), so it is copied, not inlined
mkdirSync(join(root, 'dist', 'vendor'), { recursive: true });
for (const f of ['pdf.min.js', 'pdf.worker.min.js']) copyFileSync(join(root, 'vendor', f), join(root, 'dist', 'vendor', f));
console.log('built', out, (html.length / 1024).toFixed(0) + ' KB');
