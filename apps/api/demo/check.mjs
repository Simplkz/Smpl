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
    for (const path of ['/guides', '/pricing', '/styles.css', '/v1/public/legal', '/app/app.css', '/demo']) assert.equal((await ask(path)).status, 200, path);
    assert.equal((await ask('/app/')).headers.get('location'), '/demo');
    for (const path of ['/v1/cities', '/v1/public/requests', '/v1/auth/me']) assert.equal((await ask(path)).status, 401, path);
    // TAP-168: times and counts only.
    assert.match((await ask('/v1/public/legal')).headers.get('server-timing') ?? '', /^copy;desc="[0-9a-f]{4}", age;dur=\d+, start;dur=\d+, work;dur=\d+, connects;desc="\d+", beside;desc="\d+"$/);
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
    assert.match(opened.headers.get('location'), /^\/app\//);
    const site = await (await ask('/app/', { cookie: visitor })).text();
    assert.match(site, /<body data-trial[ >]/); assert.doesNotMatch(site, /demo-note|Демонстрация/);
    assert.doesNotMatch(site, /as="fetch"/);
    // TAP-103: the files are kept by the browser for good, and come as files, not through the function.
    const files = [...new Set([...site.matchAll(/"(\/app\/v\/[0-9a-f]{12}\/[a-z0-9]+\.(?:js|css))"/g)].map((m) => m[1]))];
    assert.ok(files.length >= 10, files.join());
    for (const path of files) {
      const file = await ask(path);
      assert.equal(file.status, 200, path); assert.match(file.headers.get('cache-control'), /max-age=31536000, immutable/);
      assert.equal(file.headers.get('etag'), null, path + ' comes as a file');
    }
  });
  const who = {};
  await check('every role enters, the moderator with a second factor, twice in a row too', async () => {
    for (const role of ['buyer', 'supplier', 'moderator', 'moderator']) {
      const entered = await ask('/demo/enter', { cookie: visitor, form: { role } });
      assert.match(entered.headers.get('location') ?? '', /^\/app\/#/, role + ' ' + entered.status);
      who[role] = visitor + '; ' + cookieOf(entered);
    }
    assert.equal((await ask('/demo/enter', { cookie: visitor, form: { role: 'distributor' } })).headers.get('location'), '/demo');
  });
  const data = async (role, path) => { const r = await ask(path, { cookie: who[role] }); assert.equal(r.status, 200, role + ' ' + path + ' ' + r.status); return r.json(); };
  const company = async (role) => { const x = await data(role, '/v1/companies'); return (x.items ?? x)[0].id; };
  await check('each has something to look at', async () => {
    const buyer = await company('buyer'), supplier = await company('supplier');
    assert.ok((await data('buyer', `/v1/companies/${buyer}/requests`)).items.length >= 3);
    assert.ok((await data('supplier', `/v1/companies/${supplier}/feed`)).items.length >= 2);
    assert.ok((await data('moderator', '/v1/moderation/requests')).items.length >= 1);
    // TAP-172: the ready supplier has a past price of its own to put into a new answer.
    const pump = (await data('supplier', `/v1/companies/${supplier}/feed`)).items.find((x) => x.title === 'Кабель для подключения насосной станции');
    assert.deepEqual((await data('supplier', `/v1/companies/${supplier}/feed/${pump.id}/earlier-answers`)).items.map((x) => [x.lineNo, x.unitPriceMinor, x.vatIncluded]), [[1, '98500', true]]);
    // TAP-175: one purchase is finished: the approved decision still holds and its report opens.
    const ready = (await data('buyer', `/v1/companies/${buyer}/decisions`)).items.find((x) => x.title === 'ПРИМЕР: спецодежда для летней смены');
    const { decision } = await data('buyer', `/v1/companies/${buyer}/requests/${ready.requestId}/decision`);
    assert.deepEqual([decision.status, decision.current, decision.totalMinor, decision.body.baseline.source], ['approved', true, '37050000', 'ПРИМЕР: бюджет на спецодежду']);
    const paper = await ask(`/v1/companies/${buyer}/requests/${ready.requestId}/decision/${decision.no}/report.pdf?lang=ru`, { cookie: who.buyer });
    assert.deepEqual([paper.status, paper.headers.get('content-type')], [200, 'application/pdf']);
    // TAP-170: questions sent together get the answers they get alone, with the same rights; nothing but reading.
    const paths = [`/v1/companies/${buyer}/requests`, '/v1/auth/me', '/v1/companies', `/v1/companies/${supplier}/feed`, '/v1/cities', '/v1/no-such-page'];
    const all = async (cookie, json, from) => ask('/demo/together', { cookie, json, from });
    const answers = await (await all(who.buyer, paths)).json();
    for (const [i, path] of paths.entries()) {
      const single = await ask(path, { cookie: who.buyer });
      assert.deepEqual([answers[i].status, answers[i].text], [single.status, await single.text()], path);
    }
    assert.ok(answers[3].status >= 400, 'another company is still closed');
    assert.deepEqual((await (await all('', paths)).json()).map((x) => x.status), paths.map(() => 401));
    assert.equal((await all(who.buyer, paths, 'https://example.test')).status, 403);
    for (const wrong of [[], ['/demo'], ['/app/'], ['https://example.test/v1/'], [1], Array(41).fill('/v1/cities'), { a: 1 }]) assert.equal((await all(who.buyer, wrong)).status, 400, JSON.stringify(wrong).slice(0, 60));
    assert.equal((await ask('/demo/together', { cookie: who.buyer })).status, 405);
    // TAP-104: the invented research, counted by the server, and its files made by the built function.
    const at = `/v1/companies/${buyer}/research`, [example] = (await data('buyer', at)).items.filter((x) => !x.group).slice(-1);
    const research = await data('buyer', `${at}/${example.id}`);
    assert.ok(research.result.ranges.length >= 1);
    const fixed = await ask(`${at}/${example.id}/versions`, { cookie: who.buyer, json: { revision: research.revision } });
    assert.ok(fixed.ok, 'version ' + fixed.status);
    const { no } = await fixed.json();
    for (const [file, type] of [['report.pdf', 'application/pdf'], ['table.csv', 'text/csv; charset=utf-8'],
      ['passport.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['passport.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']]) {
      const got = await ask(`${at}/${example.id}/versions/${no}/${file}?lang=ru`, { cookie: who.buyer });
      assert.deepEqual([got.status, got.headers.get('content-type')], [200, type]);
    }
    // TAP-121: the invented past purchases, counted by the built function.
    const history = await data('buyer', `${at}/history`);
    assert.ok(history.items.some((x) => x.main.lowest));
    // TAP-123: what a colleague asked the ready buyer; decided by a visitor or not, it is there.
    const asked = await data('buyer', `${at}/approvals`);
    assert.ok([...asked.waiting, ...asked.sent, ...asked.done].length >= 1);
    // TAP-119: the invented list, its sum and the position without prices.
    const lists = (await data('buyer', `${at}/groups`)).items;
    assert.ok(lists.length >= 1);
    const list = await data('buyer', `${at}/groups/${lists.at(-1).id}`);
    if (lists.at(-1).title.startsWith('ПРИМЕР')) assert.ok(list.rows.length && list.result.total.positions === list.rows.length);
    assert.equal((await ask(at, { cookie: who.supplier })).status, 404, 'another company');
    // TAP-118: an invented offer goes through the built function, is read there and is taken away again.
    const form = new FormData();
    form.set('file', new Blob([`Поставщик: ТОО «Проверка» ${Date.now()};;;\nНаименование;Ед. изм.;Кол-во;Цена с НДС, тенге\nКабель;м;10;400\nГофра;м;5;90\n`]), 'Проверка.csv');
    const added = await fetch(`${origin}${at}/${example.id}/documents?kind=offer`, { method: 'POST', headers: { Cookie: who.buyer, Origin: origin }, body: form });
    const document = await added.json();
    assert.deepEqual([added.status, document.found?.items.length], [201, 2], JSON.stringify(document).slice(0, 300));
    assert.equal((await ask(`${at}/${example.id}/documents/${document.id}`, { cookie: who.supplier })).status, 404, 'a document of another company');
    assert.equal((await ask(`${at}/${example.id}/documents/${document.id}`, { cookie: who.buyer, method: 'DELETE', from: origin, json: {} })).status, 200);
    // TAP-105: an own supplier to invite.
    assert.ok((await data('buyer', `/v1/companies/${buyer}/suppliers`)).items.length >= 1);
    assert.ok((await data('supplier', `/v1/companies/${supplier}/inviting-buyers`)).items.length >= 1);
    assert.equal((await data('buyer', '/v1/companies')).deals, true); // TAP-106
    // TAP-166: what a supplier may answer is not shown as closed.
    for (const x of (await data('supplier', `/v1/companies/${supplier}/feed`)).items) assert.ok(new Date(x.offersDueAt) > new Date(), `${x.publicNo} is shown as closed`);
  });
  await check('without the key nobody signs up, asks for a code or files a request', async () => {
    const buyer = await company('buyer');
    for (const path of ['/v1/auth/register', '/v1/auth/password-reset', '/v1/auth/codes', '/v1/auth/sessions', '/v1/public/privacy-requests', `/v1/companies/${buyer}/invitations`]) {
      const answer = await ask(path, { json: { email: 'someone@example.test' } });
      assert.deepEqual([answer.status, (await answer.json()).message], [401, 'DEMO_KEY'], path);
    }
  });
  await check('with the key it works as usual: sign-up, the link, a phone code, a company, a request, sign-in by password', async () => {
    const run = Date.now().toString(36), email = `check-${run}@example.test`, password = `check password ${run}`;
    const json = async (path, cookie, body, method) => { const r = await ask(path, { cookie, json: body, method }); const text = await r.text(); assert.ok(r.ok, `${path} ${r.status} ${text}`); return { r, body: text ? JSON.parse(text) : null }; };
    const legal = await (await ask('/v1/public/legal')).json();
    const signed = await json('/v1/auth/register', visitor, { email, password, locale: 'ru', fullName: 'Проверкин Тест Тестович', consents: { rules: legal.version, signup: legal.version, lang: 'ru' } });
    const token = new URLSearchParams(signed.body.testVerificationPath.split('#')[1]).get('token');
    const confirmed = await json('/v1/auth/confirm-email', visitor, { token });
    const me = visitor + '; ' + cookieOf(confirmed.r);
    const { body: sent } = await json('/v1/auth/codes', me, { channel: 'phone', purpose: 'verify', value: '+7705' + String(Date.now()).slice(-7) });
    assert.match(sent.testCode, /^\d{6}$/);
    await json('/v1/auth/codes/confirm', me, { channel: 'phone', purpose: 'verify', code: sent.testCode });
    const { body: made } = await json('/v1/companies', me, { legalName: `ТОО «Проверка ${run}»`, businessType: 'TOO', service: 'rfq', authority: true, rules: true, isBuyer: true, isSupplier: false });
    const later = (days) => new Date(Date.now() + days * 86400_000).toISOString();
    await json(`/v1/companies/${made.id}/requests`, me, { title: `Проверка ${run}`, categoryCode: 'cables', neededBy: later(20).slice(0, 10), offersDueAt: later(9), items: [{ name: 'Кабель', qty: '10', unit: 'm' }] });
    const again = await json('/v1/auth/sessions', visitor, { email, password });
    assert.equal((await (await ask(`/v1/companies/${made.id}/requests`, { cookie: visitor + '; ' + cookieOf(again.r) })).json()).items.length, 1, 'the request is there after a new sign-in');
    const reset = await json('/v1/auth/password-reset', visitor, { email });
    assert.match(reset.body.testResetPath, /reset=/);
    if (process.env.DEMO_KEEP) console.log('KEPT ' + email);
  });
  await check('a change is saved: the buyer publishes the draft', async () => {
    const buyer = await company('buyer');
    const draft = (await data('buyer', `/v1/companies/${buyer}/requests`)).items.find((x) => x.status === 'draft');
    if (draft) assert.equal((await ask(`/v1/companies/${buyer}/requests/${draft.id}/publish`, { cookie: who.buyer, json: {} })).status, 200);
  });
} finally { server.kill(); }
if (failed) process.exitCode = 1;
