// TAP-191: the same thing done many times at the same moment - a double click, two colleagues, a repeated sending over a bad connection.
// One effect must remain, the rest gets a clear answer, and the server never breaks. Synthetic data, a local database, starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
for (const url of [ownerUrl, appUrl]) assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RACE_TEST_PORT ?? 3097), origin = `http://127.0.0.1:${port}`, day = 86400_000, TIMES = 12;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`race-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body) {
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, text };
}
const fine = (x) => { assert.ok(x.status >= 200 && x.status < 300, `${x.status} ${x.text.slice(0, 400)}`); return x.body; };
async function company(label, sides) {
  const who = await user(label), { id } = fine(await call(who, 'POST', '/v1/companies', { legalName: `ТЕСТ ${label} ${runId}`, businessType: 'TOO', ...sides }));
  const own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  fine(await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' }));
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]); await owner.query('COMMIT');
  if (sides.isSupplier) fine(await own('PUT', 'supplier-profile', { categories: ['cables'], delivery: true }));
  return { who, id, do: own };
}
/** All at the same moment; no answer may be a mistake of the server. */
const together = async (n, ask) => { const all = await Promise.all(Array.from({ length: n }, (_, i) => ask(i))); assert.deepEqual(all.filter((x) => x.status >= 500).map((x) => `${x.status} ${x.text.slice(0, 160)}`), []); return all; };
const good = (all) => all.filter((x) => x.status < 300).length;
const number = async (sql, ...values) => (await owner.query(sql, values)).rows[0].n;

await owner.connect();
const output = [], letters = mkdtempSync(join(tmpdir(), 'klick-race-')); // letters go into a folder and to nobody
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: 'off', AUTH_MAIL_DIRECTORY: letters }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
try {
  for (let i = 0; !(await fetch(origin + '/health/ready').then((r) => r.ok, () => false)); i += 1) { assert.ok(i < 100 && api.exitCode === null, 'the API started'); await delay(200); }
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true; UPDATE guest_settings SET enabled = true; UPDATE research_settings SET enabled = true');
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), first = await company('first', { isBuyer: false, isSupplier: true }), second = await company('second', { isBuyer: false, isSupplier: true });
  const form = (title) => ({ title: `${title} ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, items: [{ name: 'Кабель', qty: '10', unit: 'm' }] });
  const draft = async (title) => fine(await buyer.do('POST', 'requests', form(title))).id;
  const live = async (title) => { const id = await draft(title); assert.equal(fine(await buyer.do('POST', `requests/${id}/publish`)).status, 'open'); return id; };
  const price = (minor, revision = 1) => ({ deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: revision, items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(minor) }] });

  await check(`${TIMES} publications of one draft: it is published once`, async () => {
    const id = await draft('Публикация');
    const all = await together(TIMES, () => buyer.do('POST', `requests/${id}/publish`));
    assert.ok(good(all) >= 1);
    assert.equal(await number("SELECT count(*)::int AS n FROM request_events WHERE request_id = $1 AND to_status = 'open'", id), 1);
    assert.equal(await number('SELECT count(*)::int AS n FROM request_revisions WHERE request_id = $1', id), 1);
  });

  const id = await live('Ответы');
  await check(`${TIMES} sendings of a first answer by one supplier: one offer, its versions follow each other`, async () => {
    const all = await together(TIMES, (i) => first.do('PUT', `feed/${id}/offer`, price(10000 + i)));
    assert.ok(good(all) >= 1);
    assert.equal(await number('SELECT count(*)::int AS n FROM offers WHERE request_id = $1', id), 1);
    const { rows } = await owner.query('SELECT v.version_no AS version FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1 ORDER BY 1', [id]);
    assert.deepEqual(rows.map((x) => x.version), rows.map((_, i) => i + 1));
    assert.equal(rows.length, good(all), 'every accepted sending is a version, every version was accepted');
  });

  await check('a new revision of the request against answers to the old one: an answer never passes for an answer to the new terms', async () => {
    const other = await live('Редакция');
    const all = await together(TIMES, (i) => (i !== 4 ? [first, second][i % 2].do('PUT', `feed/${other}/offer`, price(20000 + i)) : buyer.do('POST', `requests/${other}/revisions`, { ...form('Редакция'), items: [{ name: 'Кабель', qty: '20', unit: 'm' }] }))), [changed] = all.splice(4, 1), sent = all;
    const { rows } = await owner.query('SELECT v.request_revision AS r FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1', [other]);
    assert.equal(rows.length, good(sent));
    assert.ok(rows.every((x) => x.r === 1), 'each answer is kept with the revision it was given to');
    assert.ok(changed.status < 300, changed.text);
    assert.equal((await first.do('PUT', `feed/${other}/offer`, price(30000))).status, 409, 'the old revision is refused afterwards');
    console.log(`  the change: ${changed.status}, answers: ${sent.map((x) => x.status).join(' ')}`);
  });

  fine(await second.do('PUT', `feed/${id}/offer`, price(9000)));
  await check('decisions saved and approved at the same moment: numbers follow each other, one verdict counts', async () => {
    const rules = { verified: false, noPrepay: false, pickup: false, maxDays: null, analogs: [] }, { totalMinor } = fine(await buyer.do('POST', `requests/${id}/decision/options`, { rules })).options.cheapest;
    const all = await together(TIMES, () => buyer.do('POST', `requests/${id}/decision`, { kind: 'cheapest', rules, totalMinor }));
    assert.ok(good(all) >= 1);
    const { rows } = await owner.query('SELECT no FROM purchase_decisions WHERE request_id = $1 ORDER BY no', [id]);
    assert.deepEqual(rows.map((x) => x.no), rows.map((_, i) => i + 1));
    const words = await together(TIMES, (i) => buyer.do('POST', `requests/${id}/decision/${rows.length}/verdict`, { verdict: i % 2 ? 'approved' : 'returned', ...(i % 2 ? {} : { remark: 'Проверка одновременных решений' }) }));
    assert.ok(words.every((x) => x.status < 300 || [400, 409].includes(x.status)), words.map((x) => x.status).join());
    if (words.some((x) => x.status !== 400)) assert.equal(good(words), 1, 'one verdict: ' + words.map((x) => x.status).join());
    console.log(`  verdicts: ${words.map((x) => x.status).join(' ')} ${words.find((x) => x.status === 400)?.text ?? ''}`);
  });

  await check('two colleagues choose two suppliers at the same moment: one is chosen, one contact is opened', async () => {
    const { rows } = await owner.query('SELECT id FROM offers WHERE request_id = $1', [id]);
    const all = await together(TIMES, (i) => buyer.do('POST', `requests/${id}/selection`, { offerId: rows[i % 2].id, consent: true }));
    assert.ok(good(all) >= 1);
    assert.equal(await number('SELECT count(*)::int AS n FROM request_selections WHERE request_id = $1', id), 1);
    const chosen = (await owner.query('SELECT offer_id FROM request_selections WHERE request_id = $1', [id])).rows[0].offer_id;
    assert.deepEqual([...new Set(all.map((x, i) => (x.status < 300 ? rows[i % 2].id : null)).filter(Boolean))], [chosen], 'nobody is told that the other one was chosen');
  });

  await check('one link, many guests at the same moment: the first answers, the link belongs to them', async () => {
    const other = await live('По ссылке'), { token } = fine(await buyer.do('POST', `requests/${other}/links`, { note: 'База' }));
    const all = await together(8, () => call(null, 'POST', '/v1/public/guest-answers/send', { token, key: randomBytes(32).toString('base64url'), submission: randomUUID(), revision: 1, questions: 0, consent: true,
      contact: { company: 'ТЕСТ По ссылке', kind: 'seller', person: 'Тестовый человек', phone: '+7 700 000 00 09' }, answer: { items: [{ lineNo: 1, state: 'price', unitPriceMinor: '10000' }] } }));
    assert.equal(good(all), 1, all.map((x) => x.status).join());
    assert.equal(await number('SELECT count(*)::int AS n FROM link_answers a JOIN request_links l ON l.id = a.link_id WHERE l.request_id = $1', other), 1);
  });

  await check('the same article put into the own goods many times: one row', async () => {
    const all = await together(TIMES, (i) => first.do('POST', 'supplier-goods', { items: [{ name: 'Кабель', article: 'RACE-1', unit: 'm', priceMinor: String(1000 + i) }] }));
    assert.ok(good(all) >= 1);
    assert.equal(await number('SELECT count(*)::int AS n FROM supplier_goods WHERE company_id = $1', first.id), 1);
  });

  await check('one e-mail signs up and opens its letters many times at the same moment: one account', async () => {
    const legal = fine(await call(null, 'GET', '/v1/public/legal')), email = `race-signup-${runId}@example.test`;
    const all = await together(TIMES, () => call(null, 'POST', '/v1/auth/register', { email, password: `race password ${runId}`, locale: 'ru', fullName: 'Тестовый Человек', consents: { rules: legal.version, signup: legal.version, lang: 'ru' } }));
    const tokens = all.map((x) => new URLSearchParams(x.body?.testVerificationPath?.split('#')[1]).get('token')).filter(Boolean);
    assert.equal(tokens.length, 3, 'the limit of letters to one address holds at the same moment too');
    const opened = await together(TIMES, (i) => call(null, 'POST', '/v1/auth/confirm-email', { token: tokens[i % 3] }));
    assert.equal(good(opened), 1, opened.map((x) => x.status).join());
    assert.equal(await number('SELECT count(*)::int AS n FROM users WHERE email = $1', email), 1);
    await owner.query('DELETE FROM auth_rate_limits');
  });
  console.log(`race: ${passed} checks passed`);
} catch (error) {
  console.error('FAIL', error);
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => !/Mapped|RouterExplorer|RoutesResolver|InstanceLoader/.test(x)).join('\n').slice(-3000));
  process.exitCode = 1;
} finally {
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false; UPDATE research_settings SET enabled = false; DELETE FROM auth_rate_limits').catch(() => {}); // the next suite may share the database
  api.kill(); await owner.end(); rmSync(letters, { recursive: true, force: true });
}
