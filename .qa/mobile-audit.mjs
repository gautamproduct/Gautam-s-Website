// Mobile audit (report only): small text, small tap targets, oversized images, viewport meta.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { chromium } from 'playwright-core';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const T={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.mp4':'video/mp4'};
const srv=http.createServer((q,r)=>{let f=path.join(ROOT,decodeURIComponent(new URL(q.url,'http://x').pathname));if(fs.existsSync(f)&&fs.statSync(f).isDirectory())f=path.join(f,'index.html');if(!fs.existsSync(f)){r.writeHead(404);return r.end()}r.writeHead(200,{'content-type':T[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(r)}).listen(4174);
const pages=[...fs.readFileSync(path.join(ROOT,'sitemap.xml'),'utf8').matchAll(/<loc>https:\/\/kumargautam\.com(\/[^<]*)<\/loc>/g)].map(m=>m[1]).concat(['/biodata/']);
const b=await chromium.launch({channel:'chrome'});const ctx=await b.newContext({viewport:{width:375,height:812},deviceScaleFactor:3,isMobile:true,hasTouch:true});
await ctx.route(/(gc\.zgo\.at|clarity\.ms)/,r=>r.abort());
const report={};
for(const u of pages){const p=await ctx.newPage();await p.goto('http://localhost:4174'+u,{waitUntil:'load'});
 await p.evaluate(async()=>{for(let y=0;y<document.documentElement.scrollHeight;y+=600){window.lenis?lenis.scrollTo(y,{immediate:true}):scrollTo(0,y);await new Promise(r=>setTimeout(r,60))}await new Promise(r=>setTimeout(r,1200))});
 report[u]=await p.evaluate(()=>{const vis=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&s.visibility!=='hidden'&&+s.opacity>0.1};
  const small=new Map();for(const e of document.querySelectorAll('body *')){if(!vis(e))continue;const t=[...e.childNodes].filter(n=>n.nodeType===3&&n.textContent.trim()).map(n=>n.textContent.trim()).join(' ');if(!t)continue;const fs=parseFloat(getComputedStyle(e).fontSize);if(fs<12)small.set(t.slice(0,30),fs)}
  const taps=[];for(const e of document.querySelectorAll('a[href],button,input,select,[role=button]')){if(!vis(e))continue;const r=e.getBoundingClientRect();if(r.width<32||r.height<32){if(e.closest('p,li')&&e.tagName==='A'&&getComputedStyle(e).display==='inline')continue;taps.push(`${(e.innerText||e.getAttribute('aria-label')||e.className||'').trim().slice(0,25)} ${Math.round(r.width)}x${Math.round(r.height)}`)}}
  const big=[...document.images].filter(i=>i.naturalWidth&&i.getBoundingClientRect().width>0&&i.naturalWidth>i.getBoundingClientRect().width*3.2&&i.naturalWidth>400).map(i=>`${i.src.split('/').pop().slice(0,30)} ${i.naturalWidth}px shown ${Math.round(i.getBoundingClientRect().width)}px`);
  return {vp:!!document.querySelector('meta[name=viewport][content*="width=device-width"]'),smallText:[...small].slice(0,8).map(([t,f])=>f+'px '+t),smallCount:small.size,taps:[...new Set(taps)].slice(0,10),tapCount:new Set(taps).size,big}});
 await p.close()}
await b.close();srv.close();
for(const[u,r] of Object.entries(report)){if(!r.vp||r.smallCount||r.tapCount||r.big.length)console.log(u,JSON.stringify(r))}
