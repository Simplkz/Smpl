// Shared by the Wholesale suites (TAP-058): a local API with the module on, invented people and companies, a tiny XLSX writer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { strToU8, zipSync } from 'fflate';
import pg from 'pg';
import { noteFailure } from './ci-note.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}

export const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
export const owner = new pg.Client({ connectionString: ownerUrl });
export const app = new pg.Client({ connectionString: appUrl });

let passed = 0;
export async function check(name, body) {
  try { await body(); } catch (error) { noteFailure(name, error); throw error; }
  passed += 1;
  console.log('PASS ' + name);
}
export const count = () => passed;

/** Starts the built API; with `refused` it must exit by itself and the output is returned. */
export async function startApi(port, extra = {}, refused = false) {
  const output = [];
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      if (refused) return { code: child.exitCode, output: Buffer.concat(output).toString() };
      assert.fail('API exited: ' + Buffer.concat(output).toString());
    }
    if (!refused && await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return { child, origin, output };
    await delay(150);
  }
  child.kill();
  return assert.fail(refused ? 'The API started although it must not' : 'API did not become ready');
}

export function client(origin) {
  async function call(who, method, path, body, headers = {}) {
    if (body === undefined && method !== 'GET') body = {};
    const file = body instanceof Uint8Array;
    const response = await fetch(origin + path, {
      method, signal: AbortSignal.timeout(30000),
      headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': file ? xlsxType : 'application/json' }), ...headers },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    });
    const text = await response.text();
    const json = (response.headers.get('content-type') ?? '').includes('json');
    return { status: response.status, body: text && json ? JSON.parse(text) : text || undefined, headers: response.headers };
  }
  async function ok(...args) {
    const response = await call(...args);
    assert.ok(response.status < 300, `${args[1]} ${args[2]}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  }
  async function refuse(status, matcher, ...args) {
    const response = await call(...args);
    assert.equal(response.status, status, `${args[1]} ${args[2]}: ${JSON.stringify(response.body)}`);
    if (matcher) assert.match(JSON.stringify(response.body), matcher);
    return response.body;
  }
  async function user(label) {
    const token = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
      [`ws-${label}-${randomUUID().slice(0, 8)}@example.test`]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
      [createHash('sha256').update(token).digest(), id]);
    return { id, cookie: `smpl_session=${token}` };
  }
  /** A person with a company in Wholesale (and in RFQ, if asked): {id, cookie, company, at(path)}. */
  async function party(label, sides, { rfq = false } = {}) {
    const who = await user(label);
    const { id } = await ok(who, 'POST', '/v1/companies', { legalName: `Пример ${label} ${runId}`, businessType: 'TOO', service: 'wholesale', authority: true, rules: true, ...sides });
    if (rfq) await ok(who, 'PUT', `/v1/companies/${id}/services/rfq`, { authority: true, rules: true, ...sides });
    return { ...who, company: id, at: (path) => `/v1/companies/${id}/wholesale/${path}` };
  }
  return { call, ok, refuse, user, party };
}

/** A colleague with a role in the company and in the services named. */
export async function addMember(company, person, role, services = ['wholesale']) {
  await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [company, person, role]);
  for (const service of services) await owner.query('INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, $3, $4)', [company, person, service, role]);
}

const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
/** rows: arrays of strings and numbers. */
export function xlsx(rows) {
  const column = (index) => String.fromCharCode(65 + index);
  const cells = rows.map((row, r) => `<row r="${r + 1}">` + row.map((value, c) => (value === null ? '' : typeof value === 'number'
    ? `<c r="${column(c)}${r + 1}"><v>${value}</v></c>` : `<c r="${column(c)}${r + 1}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`)).join('') + '</row>').join('');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relations = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8(`<Relationships xmlns="${relations}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Прайс" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="${relations}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${main}"><sheetData>${cells}</sheetData></worksheet>`),
  });
}

/** A GTIN-13 with the right check digit from 12 digits. */
export function gtin13(twelve) {
  const sum = [...twelve].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return twelve + ((10 - (sum % 10)) % 10);
}

/** The next day of the week (1-7) at least `ahead` days from now, by Aktobe time. */
export function dayAhead(ahead, weekdays = [1, 2, 3, 4, 5]) {
  for (let days = ahead; ; days += 1) {
    const date = new Date(Date.now() + 5 * 3600_000 + days * 86400_000);
    if (weekdays.includes(date.getUTCDay() || 7)) return date.toISOString().slice(0, 10);
  }
}
