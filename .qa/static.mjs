// Static checks: run before every push. No network needed.
// Fails on: broken inline scripts, invalid or duplicate-key JSON-LD, new HTML tag mismatches,
// missing internal links/assets, sitemap URLs without a page.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, '.qa/baseline.json'), 'utf8'));
const errors = [];
const err = (file, msg) => errors.push(`${file}: ${msg}`);
const warnings = [];
const warn = (file, msg) => warnings.push(`${file}: ${msg}`);

function htmlFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

// JSON parser that rejects duplicate keys (JSON.parse silently keeps the last one).
function parseStrict(text) {
  let i = 0;
  const ws = () => { while (/\s/.test(text[i])) i++; };
  const fail = (m) => { throw new Error(`${m} at char ${i}`); };
  function val() {
    ws();
    const c = text[i];
    if (c === '{') {
      i++; const keys = new Set(); ws();
      if (text[i] === '}') { i++; return; }
      for (;;) {
        ws(); const k = str(); if (keys.has(k)) fail(`duplicate key "${k}"`); keys.add(k);
        ws(); if (text[i++] !== ':') fail('expected :'); val(); ws();
        if (text[i] === ',') { i++; continue; } if (text[i] === '}') { i++; return; } fail('expected , or }');
      }
    }
    if (c === '[') {
      i++; ws(); if (text[i] === ']') { i++; return; }
      for (;;) { val(); ws(); if (text[i] === ',') { i++; continue; } if (text[i] === ']') { i++; return; } fail('expected , or ]'); }
    }
    if (c === '"') return str();
    const m = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i));
    if (!m) fail('unexpected token'); i += m[0].length;
  }
  function str() {
    if (text[i] !== '"') fail('expected string');
    const start = i; i++;
    while (text[i] !== '"') { if (text[i] === '\\') i++; i++; if (i > text.length) fail('unterminated string'); }
    i++; return JSON.parse(text.slice(start, i));
  }
  val(); ws(); if (i < text.length) fail('trailing content');
  JSON.parse(text);
}

// Count tag mismatches for structural tags (div, a, section, ...).
const TRACK = new Set(['div', 'a', 'section', 'button', 'figure', 'main', 'header', 'footer', 'nav', 'article', 'ul', 'ol']);
function tagMismatches(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  const stack = []; let bad = 0;
  for (const m of clean.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g)) {
    const [, close, tagRaw] = m; const tag = tagRaw.toLowerCase();
    if (!TRACK.has(tag)) continue;
    if (!close) stack.push(tag);
    else if (stack.length && stack[stack.length - 1] === tag) stack.pop();
    else bad++;
  }
  return bad + stack.length;
}

function resolveLocal(fromFile, ref) {
  let u = ref.split('#')[0].split('?')[0];
  if (!u) return null;
  try { u = decodeURI(u); } catch {}
  const p = u.startsWith('/') ? path.join(ROOT, u) : path.join(path.dirname(fromFile), u);
  if (fs.existsSync(p) && fs.statSync(p).isFile()) return true;
  if (fs.existsSync(path.join(p, 'index.html'))) return true;
  return false;
}

const files = htmlFiles(ROOT);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-qa-'));

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const html = fs.readFileSync(file, 'utf8');

  // 1. Inline scripts must compile.
  let k = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const [, attrs, code] = m;
    if (/\bsrc=/.test(attrs) || !code.trim()) continue;
    if (/application\/ld\+json/.test(attrs)) {
      try { parseStrict(code.trim()); } catch (e) { err(rel, `JSON-LD #${k}: ${e.message}`); }
      k++; continue;
    }
    if (/type=["'](?!text\/javascript|module)/.test(attrs)) continue;
    const f = path.join(tmp, `s${Math.random().toString(36).slice(2)}.${/module/.test(attrs) ? 'mjs' : 'js'}`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) err(rel, `script syntax error: ${(r.stderr.split('\n').find((l) => /Error/.test(l)) || r.stderr).trim()}`);
  }

  // 2. Tag structure must not get worse than the recorded baseline.
  const bad = tagMismatches(html);
  const allowed = baseline.tagMismatches[rel] ?? 0;
  if (bad > allowed) err(rel, `HTML tag mismatches: ${bad} (allowed ${allowed}). A tag was probably broken by an edit.`);

  // 3. Internal links and assets must exist (template expressions are skipped).
  const noScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  for (const m of noScripts.matchAll(/\s(?:href|src|poster|data-src)=["']([^"']+)["']/g)) {
    const ref = m[1];
    if (/^(https?:|mailto:|tel:|data:|javascript:|#|\/\/)/.test(ref) || ref.includes('${')) continue;
    if (resolveLocal(file, ref) === false) err(rel, `missing internal file: ${ref}`);
  }
  for (const m of noScripts.matchAll(/url\((?:&quot;|["'])?(\.{0,2}\/[^)"'&]+)/g)) {
    if (resolveLocal(file, m[1]) === false) err(rel, `missing background image: ${m[1]}`);
  }

  // 5. SEO / AEO / GEO basics for every indexable page.
  const noindex = /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html);
  if (!noindex && !/^404\.html$/.test(rel)) {
    const has = (re) => re.test(html);
    if (!has(/<html[^>]+lang=/i)) err(rel, 'missing <html lang>');
    const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1];
    if (!title) err(rel, 'missing <title>'); else if (title.length > 70) warn(rel, `title ${title.length} chars (Google shows ~60)`);
    const desc = (html.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)/i) || [])[1];
    if (!desc) err(rel, 'missing meta description'); else if (desc.length > 165) warn(rel, `description ${desc.length} chars`);
    if (!has(/<link[^>]+rel=["']canonical["']/i)) err(rel, 'missing canonical');
    if (!has(/property=["']og:title["']/i) || !has(/property=["']og:image["']/i)) err(rel, 'missing og:title/og:image');
    if (!has(/application\/ld\+json/)) err(rel, 'missing JSON-LD structured data');
    const h1 = (noScripts.match(/<h1\b/gi) || []).length;
    if (h1 !== 1) err(rel, `${h1} <h1> tags (want exactly 1)`);
    for (const m of noScripts.matchAll(/<img\b(?![^>]*\balt=)[^>]*>/gi)) err(rel, `image without alt: ${m[0].slice(0, 80)}`);
  }
}

// 4. Every sitemap URL must have a page.
const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
for (const m of sitemap.matchAll(/<loc>https:\/\/kumargautam\.com(\/[^<]*)<\/loc>/g)) {
  if (!resolveLocal(path.join(ROOT, 'index.html'), m[1])) { err('sitemap.xml', `URL has no page: ${m[1]}`); continue; }
  const f = path.join(ROOT, m[1], m[1].endsWith('/') ? 'index.html' : '');
  if (fs.existsSync(f) && fs.statSync(f).isFile() && /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(fs.readFileSync(f, 'utf8'))) err('sitemap.xml', `noindex page listed in sitemap: ${m[1]}`);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (warnings.length) console.log(`! ${warnings.length} SEO warnings (not blocking):\n  ` + warnings.join('\n  '));
if (errors.length) {
  console.error(`\n✗ Static QA failed (${errors.length}):\n  ` + errors.join('\n  ') + '\n');
  process.exit(1);
}
console.log(`✓ Static QA passed: ${files.length} HTML files, scripts, JSON-LD, tags, links, sitemap.`);
