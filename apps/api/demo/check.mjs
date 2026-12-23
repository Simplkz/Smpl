// The built demo from outside (TAP-071): node demo/check.mjs, with the same DEMO_KEY as the build. Starts demo/serve.mjs itself,
// without require() of ES modules, as Vercel does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const port = Number(process.env.DEMO_CHECK_PORT ?? 3070), origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--no-experimental-require-module', 'demo/serve.mjs', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
let failed = 0;
const check = async (name, body) => { try { await body(); console.log('PASS ' + name); } catch (error) { failed += 1; console.log(`FAIL ${name}\n${error.stack}`); } };
const ask = (path, { cookie = '', form, json, method, from = origin } = {}) => fetch(origin + path, { method: method ?? (form || json ? 'POST' : 'GET'), redirect: 'manual', signal: AbortSignal.timeout(20000),
  headers: { Cookie: cookie, ...(form || json ? { Origin: from, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}) }, body: form ? new URLSearchParams(form).toString() : json ? JSON.stringify(json) : undefined });
const cookieOf = (response) => response.headers.get('set-cookie')?.split(';')[0];
try {
  await new Promise((done) => server.stdout.once('data', done));
  await check('the front page is open, the site and its data are not', async () => {
    const front = await ask('/');
    assert.equal(front.status, 200); assert.match(front.headers.get('x-robots-tag'), /noindex/); assert.match(front.headers.get('content-security-policy'), /default-src 'none'/);
    for (const path of ['/rfq', '/wholesale', '/guides', '/styles.css', '/v1/public/legal', '/app/app.css', '/demo']) assert.equal((await ask(path)).status, 200, path);
    assert.equal((await ask('/app/')).headers.get('location'), '/demo');
    for (const path of ['/v1/cities', '/v1/public/requests', '/v1/auth/me']) assert.equal((await ask(path)).status, 401, path);
    assert.notEqual((await ask('/health/ready')).status, 200);
  });
  let visitor;
  await check('a wrong key, another site and a made-up cookie do not open it; the key does', async () => {
    assert.equal((await ask('/demo/key', { form: { key: 'wrong key here' } })).status, 403);
    assert.equal((await ask('/demo/key', { form: { key: process.env.DEMO_KEY }, from: 'https://example.test' })).status, 403);
    assert.equal((await ask('/app/', { cookie: 'proffer_demo=' + 'a'.repeat(64) })).headers.get('location'), '/demo');
    assert.equal((await ask('/demo/enter', { form: { role: 'buyer' } })).headers.get('location'), '/demo');
    const opened = await ask('/demo/key', { form: { key: process.env.DEMO_KEY } });
    assert.equal(opened.status, 303); assert.match(opened.headers.get('set-cookie'), /HttpOnly/);
    visitor = cookieOf(opened);
    assert.match(await (await ask('/app/', { cookie: visitor })).text(), /demo-note/);
  });
  const who = {};
  await check('every role enters, the moderator with a second factor, twice in a row too', async () => {
    for (const role of ['buyer', 'supplier', 'distributor', 'moderator', 'moderator']) {
      const entered = await ask('/demo/enter', { cookie: visitor, form: { role } });
      assert.match(entered.headers.get('location') ?? '', /^\/app\/#/, role + ' ' + entered.status);
      who[role] = visitor + '; ' + cookieOf(entered);
    }
    assert.equal((await ask('/demo/enter', { cookie: visitor, form: { role: 'plant' } })).headers.get('location'), '/demo');
  });
  const data = async (role, path) => { const r = await ask(path, { cookie: who[role] }); assert.equal(r.status, 200, role + ' ' + path + ' ' + r.status); return r.json(); };
  const company = async (role) => { const x = await data(role, '/v1/companies'); return (x.items ?? x)[0].id; };
  await check('each has something to look at', async () => {
    const buyer = await company('buyer'), supplier = await company('supplier'), distributor = await company('distributor');
    assert.equal((await data('buyer', `/v1/companies/${buyer}/requests`)).items.length, 3);
    assert.ok((await data('supplier', `/v1/companies/${supplier}/feed`)).items.length >= 2);
    assert.equal((await data('distributor', `/v1/companies/${distributor}/wholesale/requests?side=seller`)).total, 2);
    assert.ok((await data('buyer', `/v1/companies/${buyer}/wholesale/catalog`)).items.length >= 8);
    assert.ok((await data('moderator', '/v1/moderation/requests')).items.length >= 1);
  });
  await check('nobody real gets in: no sign-up, no codes, no invitations, no privacy requests, no passkeys', async () => {
    const buyer = await company('buyer');
    for (const path of ['/v1/auth/register', '/v1/auth/register/', '/v1/auth/password-reset', '/v1/auth/codes', '/v1/public/privacy-requests', '/v1/auth/account/delete', `/v1/companies/${buyer}/invitations`]) {
      const answer = await ask(path, { cookie: who.buyer, json: { email: 'someone@example.test' } });
      assert.deepEqual([answer.status, (await answer.json()).message], [403, 'DEMO_CLOSED'], path);
    }
  });
  await check('a change is saved: the buyer publishes the draft', async () => {
    const buyer = await company('buyer');
    const draft = (await data('buyer', `/v1/companies/${buyer}/requests`)).items.find((x) => x.status === 'draft');
    if (draft) assert.equal((await ask(`/v1/companies/${buyer}/requests/${draft.id}/publish`, { cookie: who.buyer, json: {} })).status, 200);
  });
} finally { server.kill(); }
if (failed) process.exitCode = 1;
