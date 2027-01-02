import assert from 'node:assert/strict';
import { authorizeSearch, project } from '../dist/intelligence/core.js';
import { readHits } from '../dist/research/search.js';

const today = '2027-01-02';
const need = { title: 'Кабель', unit: 'm', qty: '1.5', category: '', lines: [{ name: 'Марка', value: 'XYZ', must: true }] };
const row = { id: '1', source: 'offers', priceClass: 'quote', name: 'Кабель', params: [{ name: 'Марка', value: 'XYZ' }],
  priceMinor: '101', per: '1', unit: 'm', currency: 'KZT', qty: '1.5', vat: 'included', delivery: 'included',
  date: today, seller: 'TEST', party: 'private', verified: true };
const read = (...list) => readHits(need, list, today).items;
for (const change of [{ unit: 'kg' }, { delivery: 'excluded' }, { vat: 'unknown' }, { qty: '10' }, { validUntil: '2027-01-01' }]) {
  assert.equal(read(row, { ...row, id: '2', ...change }).length, 2);
}
assert.equal(read(row, row)[0].repeats, 1);
assert.equal(read({ ...row, date: '2027-01-03' })[0].comparable, false);
const events = [], audit = e => events.push(e);
await assert.rejects(authorizeSearch(async () => { throw new Error('denied'); }, audit), /denied/);
assert.equal(events[0].status, 'denied');
const inspect = await authorizeSearch(async () => {}, audit);
delete process.env.KLICK_SEARCH_PREVIEW;
assert.equal(inspect(need, read(row)), null);
process.env.KLICK_SEARCH_PREVIEW = 'shadow';
const hit = read(row)[0];
const bundle = project(need, [], [hit]);
assert.ok(!('seller' in bundle.items[0]) && !('party' in bundle.items[0]));
assert.equal(hit.check.fit, 'full');
assert.equal(inspect(need, [hit,hit]).lowestLineMinor, '152');
assert.equal(inspect({ ...need, qty: '2' }, [{ ...hit, qty: '2' }]).lowestLineMinor, '202');
for (const change of [{ unit: 'kg' }, { source: 'past' }, { delivery: 'excluded' }, { qty: null },
  { verified: false }, { vat: 'excluded' }, { validUntil: '2027-01-01' }, { currency: 'USD' }]) {
  assert.equal(inspect(need, read({ ...row, ...change })).eligible, 0);
}
assert.equal(inspect(need, [null]), null);
assert.equal(events.at(-1).status, 'failed');
for (const event of events) assert.deepEqual(Object.keys(event).sort(), ['eligible','inspected','status','version']);
console.log('PASS Klick v1: SQL gate, independent terms, shadow estimates, private audit, rollback');
