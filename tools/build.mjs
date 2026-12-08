// Builds a single self-contained HTML file (works offline, double-click to open): dist/non-saudi-patients-analyzer.html
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let html = readFileSync(join(root, 'index.html'), 'utf8');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, p) => `<style>\n${readFileSync(join(root, p), 'utf8')}\n</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, p) => `<script>\n${readFileSync(join(root, p), 'utf8').replace(/<\/script/gi, '<\\/script')}\n</script>`);
mkdirSync(join(root, 'dist'), { recursive: true });
const out = join(root, 'dist', 'non-saudi-patients-analyzer.html');
writeFileSync(out, html);
// index.html for static hosting (Vercel serves dist/ — see vercel.json)
writeFileSync(join(root, 'dist', 'index.html'), html);
console.log('built', out, (html.length / 1024).toFixed(0) + ' KB');
