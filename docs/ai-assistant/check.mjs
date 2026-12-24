// Checks questions.json, asks the rule-based assistant of /app the same questions and writes QUESTIONS.md.
// No model is called and nothing leaves this computer. Run from anywhere: node docs/ai-assistant/check.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const at = (path) => new URL(path, import.meta.url);
const items = JSON.parse(readFileSync(at('questions.json'), 'utf8'));
const LANGS = { ru: 'Русский', kk: 'Казахский', en: 'Английский' };

// The rules live in a page module, so their two pure parts are taken out of its text.
const dock = readFileSync(at('../../apps/rfq-web/dock.js'), 'utf8').replace(/\r\n/g, '\n');
const part = (from, to) => { const i = dock.indexOf(from), j = dock.indexOf(to, i); assert.ok(i >= 0 && j > i, `dock.js has changed: ${from}`); return dock.slice(i, j); };
const { ANSWERS, match } = vm.runInNewContext(`${part('const ANSWERS = {', 'const topics =')}
${part('const SAME = {', 'const TIPS =').replace('export ', '')}; ({ ANSWERS, match })`);

assert.equal(items.length, 60);
assert.equal(new Set(items.map((x) => x.id)).size, 60);
assert.equal(new Set(items.map((x) => x.q)).size, 60);
for (const lang of Object.keys(LANGS)) {
  const own = items.filter((x) => x.lang === lang);
  assert.equal(own.length, 20, lang);
  assert.deepEqual(own.filter((x) => x.same).map((x) => x.same), Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')), `${lang}: the shared questions`);
}
const i18n = readFileSync(at('../../apps/rfq-web/i18n.js'), 'utf8') + readFileSync(at('../../apps/landing/i18n.js'), 'utf8');
for (const x of items) {
  assert.ok(x.id.startsWith(`${x.lang}-`) && ['any', 'buyer', 'supplier'].includes(x.side) && x.q && x.a && x.must.length && x.never.length && x.source, x.id);
  assert.ok(x.topic === null || ANSWERS[x.topic], `${x.id}: topic ${x.topic}`);
  assert.ok(x.topic === null || x.side === 'any' || !ANSWERS[x.topic][0] || ANSWERS[x.topic][0] === x.side, `${x.id}: the topic is for the other side`);
  assert.doesNotMatch(x.q + x.a, /[—–]/, `${x.id}: a long dash`);
  assert.doesNotMatch(x.q + x.a, /\d{12}|\+7/, `${x.id}: looks like an IIN or a phone`);
  if (x.lang === 'kk') assert.match(x.q + x.a, /[әғқңөұүһі]/i, x.id);
  if (x.lang === 'en') assert.doesNotMatch(x.q + x.a, /[а-яё]/i, x.id);
  if (x.same) { const twin = items.find((y) => y.lang === 'ru' && y.same === x.same); assert.deepEqual([x.side, x.kind, x.topic, x.must, x.never], [twin.side, twin.kind, twin.topic, twin.must, twin.never], x.id); }
  // Every text named as a source must still be on the site.
  for (const key of x.source.match(/\b(?:[a-z]+(?:[A-Z_]\w*)+|(?:faq|guide|price)\.\w+)\b/g) ?? []) assert.ok(i18n.includes(`${key}:`) || i18n.includes(`'${key}'`), `${x.id}: no source ${key}`);
}

// The assistant offers a topic, not an answer of its own: right means the topic fits, or it says it does not know.
const found = (x, least) => { const side = x.side === 'any' ? 'buyer' : x.side; return match(x.q, Object.keys(ANSWERS).filter((k) => !ANSWERS[k][0] || ANSWERS[k][0] === side), least); };
const ask = (x) => found(x)[0] ?? null;
const rules = items.map((x) => ({ ...x, got: ask(x) }));
const score = (list) => list.filter((x) => x.got === x.topic).length;
const known = rules.filter((x) => x.topic), unknown = rules.filter((x) => !x.topic);
const byLang = Object.keys(LANGS).map((l) => [l, score(rules.filter((x) => x.lang === l))]);
console.log('PASS 60 questions', JSON.stringify({ rules: score(rules), known: `${score(known)}/${known.length}`, unknown: `${score(unknown)}/${unknown.length}`, ...Object.fromEntries(byLang) }));
if (process.argv.includes('--misses')) for (const x of rules.filter((y) => y.got !== y.topic)) console.log(`${x.id} wants ${x.topic}, got ${x.got}: ${x.q}`);

// fresh.json helped to tune the rules. last.json was written and asked once after the rules were frozen, so it is the honest number.
for (const name of ['fresh', 'last']) {
  const list = JSON.parse(readFileSync(at(`${name}.json`), 'utf8')).map(([lang, side, topic, q]) => ({ lang, side, topic, q }));
  assert.equal(new Set([...list, ...items].map((x) => x.q)).size, list.length + items.length);
  for (const x of list) { assert.ok(x.topic === null || ANSWERS[x.topic], x.q); x.got = ask(x); x.near = x.got ? [] : found(x, 1).slice(0, 3); }
  const wrong = list.filter((x) => x.got && x.got !== x.topic);
  console.log(`PASS ${list.length} ${name} questions`, JSON.stringify({ rules: score(list), hinted: list.filter((x) => x.topic && x.near.includes(x.topic)).length, wrong: wrong.length, ...Object.fromEntries(Object.keys(LANGS).map((l) => [l, score(list.filter((x) => x.lang === l))])) }));
  if (process.argv.includes('--misses')) for (const x of list.filter((y) => y.got !== y.topic)) console.log(`${name} ${x.lang} wants ${x.topic}, got ${x.got ?? `? ${x.near}`}: ${x.q}`);
}

const sides = { any: 'любой', buyer: 'покупатель', supplier: 'поставщик' };
const block = (x) => `### ${x.id} · ${sides[x.side]} · ${x.kind}\n\n**${x.q}**\n\n${x.a}\n\n- Обязательно: ${x.must.join('; ').replace(/;(?= [А-ЯA-Z])/g, ';')}\n- Недопустимо: ${x.never.join('; ')}\n`;
writeFileSync(at('QUESTIONS.md'), `# 60 вопросов для проверки помощника

Этот файл собран командой \`node docs/ai-assistant/check.mjs\` из \`questions.json\`: правьте вопросы там. Как оценивать ответы - в [README.md](README.md). Все вопросы выдуманы.

${Object.entries(LANGS).map(([l, name]) => `## ${name}\n\n${items.filter((x) => x.lang === l).map(block).join('\n')}`).join('\n')}`);
