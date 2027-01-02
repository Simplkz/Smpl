import assert from 'node:assert/strict';
import {interpret} from '../dist/intelligence/intent.js';
import fs from 'node:fs';
const samples=fs.readFileSync(new URL('./intent-corpus.txt',import.meta.url),'utf8').trim().split('\n');
const unique=new Set();
let correct=0,total=0,exact=0;
for(const sample of samples) {
  const [goal,pair,text]=sample.split('|');
  unique.add(text);
  const task=interpret({text}),f=task.lines[0].fields;
  const actual=[f.qty?.value,f.unit?.value].filter(Boolean).join(' ');
  if(pair) { total++;exact+=Number(actual===pair); } else assert.equal(actual,'',text);
  correct+=Number(goal===task.intent.value);
  if(!f.required?.evidence) assert.equal(f.required,undefined);
}
console.log('intent',correct,'/',samples.length,'quantity + unit',exact,'/',total);
assert.equal(unique.size,samples.length);
assert.ok(unique.size>=100 && correct/samples.length>=0.9 && total>=100 && exact/total>=0.95);
const text=samples[0].split('|')[2];
const a=interpret({text}), pick=f=>Object.fromEntries(Object.entries(f).map(([k,x])=>[k,x.value]));
assert.deepEqual(pick(a.lines[0].fields),{product:'автоматов',category:'breakers',poles:'3',current:'25',capacity:'6',qty:'50'});
assert.deepEqual(pick(a.global),{delivery:'to_buyer',city:'Актобе',days:'3'});
assert.deepEqual(a.questions,[]);
const edit=(text,line=0)=>({text,line});
const b=interpret({text,changes:[edit('количество 70'),edit('доставка в Алматы за 5 дней'),{line:0,confirm:'category'}]});
assert.equal(b.lines[0].fields.category.origin,'confirmed');
assert.equal(b.global.days.value,'5');
assert.equal(b.global.city.value,'Алматы');
assert.equal(b.lines[0].fields.qty.value,'70');
assert.equal(b.lines[0].fields.current.value,'25');
const multi='Создай RFQ:\n1. 30 шт автоматов C25\n2. 200 м кабель 3х2,5\nДоставка в Актобе за три дня';
const m=interpret({text:multi,changes:[edit('120 м',1)]});
assert.deepEqual(m.lines.map(x=>[x.fields.qty.value,x.fields.unit.value]),[['30','pcs'],['120','m']]);
assert.equal(m.global.days.value,'3');
const kk=interpret({text:'Ақтөбеге үш күнде жеткізумен 50 дана 3P 25А 6 кА автомат тауып бер',changes:[edit('70 дана'),edit('Алматыға жеткізу')]});
assert.equal(kk.global.days.value,'3');
assert.equal(kk.global.city.value,'Алматы');
assert.equal(kk.lines[0].fields.qty.value,'70');
assert.equal(kk.lines[0].fields.curve,undefined);
const spec=interpret({text:'Найди 2 шт автоматов ABB S203 артикул 011, обязательно 3P, желательно IP65, без НДС, без аналогов, отсрочка 30 дней, бюджет до 500 000 ₸'});
const f=pick(spec.lines[0].fields),g=pick(spec.global);
assert.deepEqual([f.brand,f.model,f.sku,f.required,f.desired],['ABB','S203','011','3P','IP65']);
assert.deepEqual([g.vat,g.analogs,g.days],['excluded','forbidden',undefined]);
assert.ok(g.payment&&g.budget);
assert.equal(interpret({text:'Создай RFQ на 50 автоматов'}).questions[0].field,'unit');
assert.equal(interpret({text:'Болт 10 шт или 20 шт'}).questions[0].field,'conflict');
for(const input of [null,{text:''},{text:'x'.repeat(4001)},{text:'0 шт'},{text,admin:true},{text,changes:[edit('70 шт',2)]},{text,changes:[{line:0,confirm:'brand'}]},{text,changes:[{line:0,clear:'__proto__'}]}]) assert.throws(()=>interpret(input));

const mixed=interpret({text:'Найди 10 автоматов, 20 розеток и 100 метров кабеля'});
assert.deepEqual(mixed.lines.map(x=>x.fields.qty.value),['10','20','100']);
assert.equal(interpret({text:'Найди 2 шт ламп, бренд не важен'}).lines[0].fields.brand,undefined);
const cities='Найди кабель в Актобе или Алматы';
assert.equal(interpret({text:cities}).global.city,undefined);
assert.equal(interpret({text:cities,changes:[edit('Алматы')]}).global.city.value,'Алматы');

assert.ok(!a.missing.includes('deadline'));
assert.ok(!kk.missing.includes('deadline'));
const dated=interpret({text, changes:[edit('до 15.03.2027')]});
assert.equal(dated.global.deadline.value,'до 15.03.2027');
assert.equal(dated.global.days,undefined);
assert.ok(!dated.missing.includes('days') && !dated.missing.includes('deadline'));
assert.ok(interpret({text:'Найди кабель'}).missing.includes('deadline'));

assert.equal(a.lines[0].name,'Автоматы');
assert.equal(a.lines[0].fields.product.evidence,'автоматов');
assert.deepEqual(mixed.lines.map(x=>x.name),['Автоматы','Розетки','Кабель']);
for(const [query,name] of [
  ['Найди 10 автоматических выключателей','Автоматические выключатели'],
  ['Найди автомат','Автомат'],['Найди 8 болтов','Болты'],
  ['Найди ВВГнг-LS','ВВГнг-LS'],['5 дана шам керек','Шам']
]) assert.equal(interpret({text:query}).lines[0].name,name,query);
assert.equal(interpret({text,changes:[edit('70 шт')]}).lines[0].name,'Автоматы');
