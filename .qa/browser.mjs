// Browser smoke test: serves the site locally and opens every page in a real browser
// at phone and desktop width, scrolls to the bottom and fails on anything a visitor would see break.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4173;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(ROOT, p);
  if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end(fs.readFileSync(path.join(ROOT, '404.html'))); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT);

const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
const pages = [...sitemap.matchAll(/<loc>https:\/\/kumargautam\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]).concat(['/biodata/', '/404.html'])
  .filter((u) => !process.env.QA_ONLY || process.env.QA_ONLY.split(',').includes(u));
const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }];
// Third-party analytics are blocked so results don't depend on them.
const BLOCK = /(gc\.zgo\.at|goatcounter|clarity\.ms|googletagmanager|google-analytics)/;

const browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
const failures = [];
const timings = [];

await Promise.all(VIEWPORTS.map(async (vp) => {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'no-preference' });
  await ctx.route(BLOCK, (r) => r.abort());
  for (const url of pages) {
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(`script error: ${e.message}`));
    page.on('response', (r) => { if (r.url().startsWith(`http://localhost:${PORT}`) && r.status() >= 400 && !url.includes('404')) problems.push(`HTTP ${r.status()}: ${r.url().replace(`http://localhost:${PORT}`, '')}`); });
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}${url}`, { waitUntil: 'load', timeout: 30000 });
    timings.push({ url, vp: vp.name, ms: Date.now() - t0 });

    // Scroll the whole page the way a visitor would, so scroll-triggered content gets a chance to show.
    await page.evaluate(async () => {
      const step = Math.round(innerHeight * 0.8);
      for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
        if (window.lenis) window.lenis.scrollTo(y, { immediate: true }); else window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
      await new Promise((r) => setTimeout(r, 1500));
    });

    const r = await page.evaluate((w) => {
      const out = [];
      if (document.documentElement.scrollWidth > w + 1) out.push(`sideways scroll: page is ${document.documentElement.scrollWidth}px wide`);
      if (document.querySelectorAll('h1').length !== 1 && !location.pathname.includes('404')) out.push(`${document.querySelectorAll('h1').length} h1 tags`);
      return out;
    }, vp.width);
    // Scroll-reveal content that never appeared (the bug that hid half the homepage).
    // Re-check each hidden one after bringing it into view, ignoring cards parked off-screen in sideways carousels.
    const hidden = await page.evaluate(async () => {
      const isHidden = (el) => el.offsetParent !== null && !el.classList.contains('in') && +getComputedStyle(el).opacity < 0.5;
      const left = [];
      for (const el of [...document.querySelectorAll('.reveal')].filter(isHidden)) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        if (window.lenis) window.lenis.scrollTo(el, { immediate: true, offset: -innerHeight / 3 });
        await new Promise((r) => setTimeout(r, 1000));
        const b = el.getBoundingClientRect();
        if (b.left < -2 || b.right > innerWidth + 2) continue; // partly off-screen in a carousel
        if (isHidden(el)) { window.scrollBy(0, 2); await new Promise((r) => setTimeout(r, 1200)); }
        if (isHidden(el)) left.push(el.className);
      }
      return left;
    });
    if (hidden.length) problems.push(`${hidden.length} sections never appeared (e.g. .${hidden[0].split(' ').join('.')})`);
    const r2 = await page.evaluate((w) => {
      const out = [];
      // Containers filled by JavaScript must not be empty.
      for (const id of ['grid', 'track', 'series', 'videos', 'ccVideos', 'chapters', 'filters', 'showcase']) {
        const el = document.getElementById(id);
        if (el && el.children.length === 0) out.push(`#${id} is empty`);
      }
      const broken = [...document.images].filter((i) => i.src && i.complete && i.naturalWidth === 0 && i.getBoundingClientRect().width > 0 && !/ytimg|youtube/.test(i.src));
      if (broken.length) out.push(`broken images: ${broken.map((i) => i.src.split('/').slice(-2).join('/')).join(', ')}`);
      return out;
    }, vp.width);
    problems.push(...r, ...r2);
    if (problems.length) failures.push(`${url} [${vp.name}]\n      ` + [...new Set(problems)].join('\n      '));
    await page.close();
  }
  await ctx.close();
}));

await browser.close();
server.close();

const slow = timings.sort((a, b) => b.ms - a.ms).slice(0, 3).map((t) => `${t.url} ${t.vp} ${t.ms}ms`).join(', ');
if (failures.length) {
  console.error(`\n✗ Browser QA failed on ${failures.length} page views:\n  ` + failures.join('\n  ') + '\n');
  process.exit(1);
}
console.log(`✓ Browser QA passed: ${pages.length} pages × ${VIEWPORTS.length} sizes, no script errors, nothing hidden or broken. Slowest local loads: ${slow}`);
