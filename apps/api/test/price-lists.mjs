import assert from 'node:assert/strict';
import { parseList, compareLists } from '../../rfq-web/price-lists.js';
import { readSheet, writeSheet } from '../../rfq-web/sheet.js';
import { T } from '../../rfq-web/i18n.js';

const csv = async (name, data) => parseList(await readSheet(new TextEncoder().encode(data)), name);
const head = 'Артикул;Наименование;Ед. изм.;Цена;Валюта\n';
const a = await csv('a.csv', 'Тестовый прайс\n' + head + '001;Кабель;м;1 250,50;₸\nX;Тест;шт;15;KZT\n7;Чай;кг;23;USD\n8;Вода;л;=3+5;KZT');
assert.equal(a.lines.length, 2);
assert.deepEqual(a.issues.map((x) => x.reason), ['pxAmount','pxAmount']);
assert.equal(a.lines[0].amount, '125050');
const b = await csv('b.csv', 'SKU,Name,Unit,Price\n001,кабель,m,1200\nX,Тест,kg,4\n1,Кабель,m,100');
const result = compareLists([a,b]);
assert.deepEqual(result.map((x) => x.best), ['120000',null,null]);
assert.deepEqual(result.map((x) => x.reason), ['','pxConflict','pxSingle']);
const duplicate = await csv('c.csv', head + '001;Кабель;м;10;KZT\n001;Кабель;м;30;KZT');
assert.equal(compareLists([a,duplicate])[0].reason,'pxDuplicate');
assert.equal((await csv('d.csv','SKU;Name;Unit;Price;Цена\n1;X;m;5;6')).issues[0].reason,'pxHeaders');
for (let lang = 0; lang < 3; lang++) {
  const cols = ['pxSku','pxName','unit','pxPrice'].map((k) => ({ title: T[k][lang], width: 25 }));
  const data = writeSheet('Test', cols, [['001','Кабель','m','1200']]);
  const table = await readSheet(await new Blob([data]).arrayBuffer());
  const list = parseList(table, 'test.xlsx');
  assert.equal(list.lines.length, 1, JSON.stringify(table));
  assert.equal(compareLists([b, list])[0].best, '120000');
}
const ten = await Promise.all(Array.from({ length: 10 }, (_, i) => csv(i+'.csv',head+'001;Кабель;м;'+(500-i)+';KZT')));
assert.equal(compareLists(ten)[0].best,'49100');
console.log('PASS TAP-202 price lists: CSV, XLSX, 3 languages, 10 suppliers, conflicts, units, duplicates and invalid prices');
