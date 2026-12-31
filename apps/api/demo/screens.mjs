// TAP-191: every screen of Klick as the visitors see it, on the built demo with its invented data: node demo/screens.mjs, with the DEMO_KEY of
// the build. For each screen: it opens and has a heading, nothing sticks out or is cut, no mistake in the console, every button does something,
// every link leads to a page that exists, a Kazakh screen speaks no Russian, and the first picture and its shifts are measured.
// SCREENS_WIDTHS=360,1280 and SCREENS_LANGS=ru,kk choose what is looked at; CHROME_PATH chooses the browser; SCREENS_OUT=<file> keeps the figures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { launchChrome } from '../test/chrome.mjs';

const port = Number(new URL(process.env.DEMO_ORIGIN).port), origin = `http://127.0.0.1:${port}`;
const widths = (process.env.SCREENS_WIDTHS ?? '360,1280').split(',').map(Number), langs = (process.env.SCREENS_LANGS ?? 'ru,kk').split(',');
const { T: MESSAGES } = await import('../../rfq-web/i18n.js');
// Texts that differ between the languages: a Russian one on a Kazakh page is a mistake. Short words are often the same in both.
const russian = Object.values(MESSAGES).filter((x) => Array.isArray(x) && x[0] !== x[1] && x[0].length > 5 && !x[0].includes('{') && !Object.values(MESSAGES).some((y) => y[1] === x[0])).map((x) => x[0]);
const server = spawn(process.execPath, ['--no-experimental-require-module', 'demo/serve.mjs', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
const ask = (path, { cookie = '', form } = {}) => fetch(origin + path, { method: form ? 'POST' : 'GET', redirect: 'manual', headers: { Cookie: cookie, ...(form ? { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form).toString() : undefined });
const cookieOf = (response) => response.headers.get('set-cookie')?.split(';')[0];
const bad = [], figures = [];
let chrome;
try {
  await new Promise((done) => server.stdout.once('data', done));
  const visitor = cookieOf(await ask('/demo/key', { form: { key: process.env.DEMO_KEY } })), who = { guest: visitor };
  assert.ok(visitor, 'the key is accepted');
  for (const role of ['buyer', 'supplier', 'moderator']) who[role] = `${visitor}; ${cookieOf(await ask('/demo/enter', { cookie: visitor, form: { role } }))}`;
  const read = async (role, path) => (await ask(path, { cookie: who[role] })).json();
  const companies = await read('buyer', '/v1/companies'), buyer = (companies.items ?? companies)[0].id, seller = ((await read('supplier', '/v1/companies')).items)[0].id, at = `/v1/companies/${buyer}`;
  const requests = (await read('buyer', `${at}/requests`)).items, live = requests.find((x) => x.offerCount) ?? requests[0], decided = (await read('buyer', `${at}/decisions`)).items[0];
  const study = (await read('buyer', `${at}/research`)).items[0], list = (await read('buyer', `${at}/research/groups`)).items[0], partner = (await read('buyer', `${at}/suppliers`)).items[0];
  const feed = (await read('supplier', `/v1/companies/${seller}/feed`)).items[0], open = (await read('guest', '/v1/public/requests')).items?.[0];
  const paper = (await read('buyer', `${at}/research/${study.id}/documents`)).items?.[0], legal = await read('guest', '/v1/public/legal');
  const doc = Object.keys(legal.documents ?? {})[0] ?? legal.documents?.[0]?.name ?? 'rules';
  // number of the screen in docs/klick-redesign/02-route-mapping.md, who, address
  const screens = [[1, 'guest', '/'], [2, 'guest', '#/public'], ...(open ? [[3, 'guest', `#/public/${open.publicNo}`]] : []), [4, 'guest', '/pricing'], [5, 'guest', '/guides'], [6, 'guest', '#/login'], [7, 'guest', '#/signup'], [8, 'buyer', '#/company/new'],
    [9, 'buyer', '#/home'], [10, 'buyer', '#/purchases'], [11, 'buyer', '#/new'], [11, 'buyer', '#/requests/new'], [12, 'buyer', '#/suppliers'], ...(partner ? [[13, 'buyer', `#/suppliers/${partner.id}`]] : []), [14, 'buyer', '#/research/history'], [15, 'buyer', '#/research/list'],
    [16, 'buyer', '#/analytics'], [17, 'buyer', '#/company'], [17, 'buyer', '#/team'], [17, 'buyer', '#/reviews'], [17, 'buyer', '#/security'], [18, 'buyer', `#/requests/${live.id}?stage=need`], [18, 'buyer', '#/research/new'], [19, 'buyer', `#/research/${study.id}`], [19, 'buyer', '#/research/search'],
    [20, 'buyer', `#/requests/${live.id}`], [21, 'buyer', `#/requests/${live.id}/decision`], [22, 'buyer', '#/research/approvals'], ...(decided ? [[23, 'buyer', `#/requests/${decided.requestId}/report`]] : []), ...(paper ? [[24, 'buyer', `#/research/${study.id}/doc/${paper.id}`]] : []),
    [25, 'supplier', '#/home'], [26, 'supplier', '#/feed'], [26, 'supplier', '#/feed/all'], [26, 'supplier', '#/feed/invited'], [27, 'supplier', `#/feed/${feed.id}`], [28, 'supplier', '#/offers'], [29, 'supplier', '#/saved'], [30, 'supplier', '#/analytics'], [31, 'supplier', '#/company'], [31, 'supplier', '#/plan'],
    [32, 'guest', `#/request-invite/${'a'.repeat(43)}`], [33, 'buyer', '#/notifications'], [34, 'guest', '#/docs'], [34, 'guest', `#/docs/${doc}`], [35, 'guest', '#/help'],
    ['+', 'supplier', '#/my-goods'], ['+', 'supplier', '#/feed/answered'], ['+', 'supplier', '#/feed/finished'], ['+', 'buyer', '#/goods'], ...(list ? [['+', 'buyer', `#/research/groups/${list.id}`]] : []), ['+', 'buyer', '#/research/groups/new'], ['+', 'buyer', '#/research/history/summary'], ['+', 'buyer', '#/research/history/add'],
    ['+', 'guest', '#/reset'], ['+', 'buyer', '#/reports'], ['+', 'buyer', '#/privacy'], ['+', 'guest', '#/privacy-request'], ['+', 'buyer', '#/transfer'], ...['', '/companies', '/matching', '/reports', '/metrics', '/reviews', '/privacy', '/review-appeals', '/risk', '/plans'].map((x) => ['+', 'moderator', `#/moderation${x}`])];
  const known = [...readFileSync(new URL('../../rfq-web/app.js', import.meta.url), 'utf8').matchAll(/^\s*\[\/(\^\\\/.*?\$)\/,/gm)].map((m) => new RegExp(m[1]));
  assert.ok(known.length > 50, `addresses of the interface: ${known.length}`);
  chrome = await launchChrome();
  const watch = `(() => { const did = new WeakSet(), add = EventTarget.prototype.addEventListener; window.__did = did; window.__wrong = []; window.__cls = 0; window.__lcp = 0;
    EventTarget.prototype.addEventListener = function (type, ...rest) { if (/click|submit|change|pointer|key/.test(type)) did.add(this); return add.call(this, type, ...rest); };
    addEventListener('error', (e) => window.__wrong.push(String(e.message || e.target?.src || e.target?.href))); addEventListener('unhandledrejection', (e) => window.__wrong.push('promise: ' + (e.reason?.message ?? e.reason)));
    const said = console.error; console.error = (...x) => { window.__wrong.push(x.map(String).join(' ')); said.apply(console, x); };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); })();`;
  const look = `(() => { const W = document.documentElement.clientWidth, seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden], [inert], .sr-only'); };
    const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.name || e.tagName).trim().replace(/\\s+/g, ' ').slice(0, 60);
    const acts = (e) => { for (let x = e; x && x !== document.documentElement; x = x.parentElement) if (window.__did.has(x) && x !== document.body) return true; return Boolean(e.type === 'submit' && e.form || e.getAttribute('popovertarget') || e.closest('summary, label')); };
    const buttons = [...document.querySelectorAll('button, [role=button]')].filter((e) => seen(e) && !e.disabled);
    const cut = [...document.querySelectorAll('button, .btn, .badge, h1, h2, h3, th, td, dt, dd, label, .metric, a')].filter((e) => seen(e) && e.scrollWidth > e.clientWidth + 2 && ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && getComputedStyle(e).textOverflow !== 'ellipsis').map(name);
    const words = new Set(${JSON.stringify(russian)}), mixed = [];
    if (document.documentElement.lang === 'kk') { const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (walk.nextNode()) { const x = walk.currentNode.data.trim(); if (words.has(x) && !x.startsWith('ПРИМЕР') && seen(walk.currentNode.parentElement)) mixed.push(x); } }
    return { h1: document.querySelector('main h1, h1')?.textContent.trim() ?? '', h1s: [...document.querySelectorAll('h1')].filter(seen).length, over: document.documentElement.scrollWidth - W, dead: buttons.filter((e) => !acts(e)).map(name), buttons: buttons.length, cut: [...new Set(cut)], mixed: [...new Set(mixed)],
      links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')), empty: [...document.querySelectorAll('button, a[href]')].filter((e) => seen(e) && !name(e)).length, wrong: window.__wrong, keys: (document.body.innerText.match(/\\bundefined\\b|\\bNaN\\b|\\[object Object\\]|\\{[a-z]+\\}/g) ?? []), lcp: Math.round(window.__lcp), cls: Math.round(window.__cls * 1000) / 1000, nodes: document.querySelectorAll('*').length }; })()`;
  const links = new Set(), jobs = langs.flatMap((lang) => widths.flatMap((width) => screens.map((x) => ({ lang, width, no: x[0], role: x[1], address: x[2] }))));
  // One person a tab: four roles beside each other, each with a cookie jar of its own is not to be had in one browser, so roles go one after another.
  const order = ['guest', 'buyer', 'supplier', 'moderator'];
  for (const role of order) {
    await chrome.send('Network.enable');
    await chrome.send('Network.clearBrowserCookies');
    for (const part of who[role].split('; ')) { const [name, ...value] = part.split('='); await chrome.send('Network.setCookie', { url: origin, name, value: value.join('='), path: '/' }); }
    const queue = jobs.filter((x) => x.role === role);
    await Promise.all(Array.from({ length: Number(process.env.SCREENS_TABS ?? 4) }, async () => {
      const tab = await chrome.newTab(), value = async (expression) => (await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
      await tab.send('Page.enable'); await tab.send('Runtime.enable'); await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: watch });
      while (queue.length) {
        const x = queue.shift(), app = x.address.startsWith('#'), where = `${x.no} ${x.role} ${x.address.replace(/[0-9a-f-]{36}/g, ':id')} ${x.width} ${x.lang}`;
        await tab.send('Emulation.setDeviceMetricsOverride', { width: x.width, height: x.width < 700 ? 800 : 900, deviceScaleFactor: 1, mobile: x.width < 700 });
        await tab.send('Page.navigate', { url: 'about:blank' });
        await tab.send('Page.navigate', { url: app ? `${origin}/app/?lang=${x.lang}${x.address}` : `${origin}${x.address}?lang=${x.lang}` });
        for (let i = 0; i < 100; i += 1) { await delay(80); if (await value("document.readyState === 'complete' && Boolean(document.querySelector('h1')?.textContent.trim()) && !document.querySelector('main[aria-busy]')")) break; }
        await delay(250);
        const s = await value(look);
        if (!s) { bad.push(`${where}: no answer from the page`); continue; }
        figures.push({ ...x, ...s, links: undefined });
        for (const href of s.links) links.add(href);
        const say = (what, list) => { if (list.length) bad.push(`${where}: ${what}: ${list.slice(0, 4).join(' | ')}`); };
        if (!s.h1) bad.push(`${where}: no heading`);
        if (s.over > 0) bad.push(`${where}: sticks out by ${s.over}px`);
        say('a button that does nothing', app ? s.dead : []); say('cut', s.cut); say('Russian on a Kazakh page', s.mixed); say('mistake', s.wrong); say('raw text', s.keys);
        if (s.empty) bad.push(`${where}: ${s.empty} controls without a name`);
      }
      await tab.close();
    }));
  }
  // Links: inside the interface by its own table of addresses, on the site by asking.
  for (const href of links) {
    if (href.startsWith('#/')) { const path = href.slice(1).split('?')[0]; if (!known.some((r) => r.test(path)) && !/^\/(feed\/(all|invited|answered|finished)|docs|help|public)/.test(path)) bad.push(`link to nowhere: ${href}`); }
    else if (/^\/(?!\/)/.test(href)) { const r = await ask(href.split('#')[0], { cookie: who.buyer }); if (r.status >= 400) bad.push(`link ${href}: ${r.status}`); }
    else if (href === '#' || href === '') bad.push('an empty link');
  }
  console.log(`screens: ${figures.length} views of ${screens.length} addresses, links: ${links.size}, buttons: ${figures.reduce((n, x) => n + x.buttons, 0)}`);
  const slow = [...figures].sort((a, b) => b.lcp - a.lcp).slice(0, 5), moved = [...figures].sort((a, b) => b.cls - a.cls).slice(0, 5);
  console.log('largest picture, ms (this computer, no network):', slow.map((x) => `${x.role} ${x.address.slice(0, 26)} ${x.width}: ${x.lcp}`).join('; '));
  console.log('shifts:', moved.map((x) => `${x.role} ${x.address.slice(0, 26)} ${x.width}: ${x.cls}`).join('; '));
  if (process.env.SCREENS_OUT) writeFileSync(process.env.SCREENS_OUT, JSON.stringify(figures));
  for (const x of bad) console.log('FAIL ' + x);
  if (bad.length) process.exitCode = 1; else console.log('PASS every screen opens whole');
} finally { await chrome?.close(); server.kill(); }
