import assert from 'node:assert/strict';
import { negotiationPlan, purchaseRisks, purchaseAdvice, demandRows, supplierTerms, allocation, quoteTrends, quoteRows, savingOptions, catalogGroups, catalogItem, reviewPairs, suggestPairs, priceRows, parseList, compareLists, planSheet, readySheet, columnCode } from '../../rfq-web/price-lists.js';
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

const complex = [['2027'], ['Код производителя','Наименование продукции','Ед.изм.','Цена опт','Розница','Цена USD'], ['009','Шланг','метр','5','7','1']];
const plan = planSheet(complex);
assert.equal(plan.start, 1);
assert.equal(readySheet(plan), false);
plan.fields.price = 5;
assert.equal(readySheet(plan), false);
plan.fields.price = 3;
assert.equal(readySheet(plan), true);
const custom = [['Header'], ['ID','Thing','Size','Rate'], ['009','Шланг','м','6']];
const manual = planSheet(custom, 1);
manual.fields = { sku: 0, title: 1, unit: 2, price: 3 };
const mapped = parseList([complex, custom], 'test', [plan, manual]);
assert.deepEqual(mapped.lines.map((x) => x.amount), ['500','600']);
assert.equal(mapped.lines[0].priceLabel, 'D · Цена опт');
manual.skip = true;
assert.equal(parseList([complex, custom], 'test', [plan, manual]).lines.length, 1);
assert.equal(columnCode(26), 'AA');
assert.equal(parseList([[...complex, ['SKU','Name','Price','Unit']]], 'test', [plan]).issues[0].reason,'pxChanged');
console.log('PASS TAP-203: price tiers, foreign currency, manual headers, separate sheets and layout changes');

const extracted = priceRows([[1, 150, 170, 42, 12, 90, '20'], [1, 0, 20, 20, 12, 97, 'SKU'], [1, 150, 185, 20, 12, 89, 'Price'], [1, 0, 20, 41, 12, 96, 'A1']]);
assert.deepEqual(extracted, [['SKU','Price'],['A1','20']]);

const candidate = (title, file, brand = 'ECO', unit = 'шт') => ({ title, sku:'ID-'+file, file, brand, unit, amount:'10000' });
const testPair = (a,b) => suggestPairs([a,b]).pairs[0]?.kind;
const tool = candidate('УШМ 125 мм 1000 Вт','a');
assert.equal(testPair(tool,candidate('Болгарка 1 кВт 125mm','b')),'pmSame');
assert.equal(testPair(tool,candidate('Angle grinder 125 mm 1000 W','b','Demo')),'pmAnalog');
assert.equal(testPair(tool,candidate('Болгарка 230 мм 1000 Вт','b')),undefined);
assert.equal(testPair(tool,candidate('Болгарка 125 мм 1000 Вт','b','ECO','кг')),undefined);
assert.equal(testPair(tool,candidate('Болгарка 125 мм 1000 Вт','a')),undefined);
assert.equal(testPair(tool,candidate('Диск 125 мм 1000 Вт','b')),undefined);
assert.equal(testPair(candidate('Гайковерт AIW-1300S','a'),candidate('ECO AIW1300S','b')),'pmSame');
assert.equal(testPair(candidate('Кабель 3х2,5','a'),candidate('Кабель 3x1.5','b')),undefined);
assert.equal(testPair(candidate('Кабель 3х2,5','a'),candidate('Cable 3x2.5','b','X')),'pmAnalog');
assert.equal(suggestPairs(Array.from({length:200}, (_,i) => candidate('УШМ 125 мм',String(i)))).limited,true);
console.log('PASS TAP-205: aliases, brands, model, units, dimensions and bounded candidates');

assert.equal(testPair(candidate('Пневмогайковерт ECO AIW-1300S','a'),candidate('ECO AIW1300S 1/2 1300Nm','b')),'pmIncomplete');
assert.equal(testPair(candidate('AIW-1300S 800Nm','a'),candidate('AIW-1300S 1300Nm','b')),undefined);
assert.equal(testPair({ ...candidate('Гайковерт','a'), sku:'AIW-1300S' }, candidate('Гайковерт AIW1300S','b')),'pmSame');

{
  const left = { supplier:'One', sku:'A', title:'Tool 125 mm', brand:'Test', unit:'pcs', file:'old', amount:'100' };
  const right = { ...left, supplier:'Two', sku:'B', title:'Test tool', file:'two' };
  const third = { ...right, supplier:'Three', sku:'C', file:'three' };
  const record = { id:'1', left:catalogItem(left), right:catalogItem(right), kind:'same' };
  assert.ok(!('amount' in record.left) && !('file' in record.left));
  const fresh = { ...left, supplier:' ONE ', file:'new', amount:'999' };
  const restored = (lines) => reviewPairs(lines,[record]).pairs.filter((p) => p.restored);
  assert.equal(restored([right,fresh])[0].left.amount,'999');
  for (const change of [{ title:'Tool 230 mm' }, { sku:'A2' }, { brand:'Other' }, { unit:'kg' }, { supplier:'Other' }]) {
    assert.equal(restored([right,{ ...fresh,...change }]).length,0);
  }
  assert.equal(restored([left,left,right]).length,0);
  const another = { ...record, id:'2', left:record.right, right:catalogItem(third) };
  assert.equal(catalogGroups([record,another]).length,1);
  assert.equal(catalogGroups([record,{ ...another, kind:'analog' }]).length,2);
  assert.ok(!reviewPairs([left,third],[record,another]).pairs.some((p) => p.restored));
  console.log('PASS TAP-206: new prices, stable identity, duplicate rows, groups and independent alternatives');
}

{
  const item = { supplier:'A', title:'Cable', sku:'K', brand:'', unit:'m', tier:'Wholesale', terms:'VAT', amount:'100', date:'2026-01-01', priceLabel:'C · Wholesale' };
  const sample = (supplier,amount) => [{ ...item,supplier }, { ...item,supplier,date:'2026-01-02',amount }];
  const rows = [...sample('A','120'),...sample('B','104'),...sample('C','100')];
  const [top] = quoteTrends(rows,[]);
  assert.equal(top.growth,20);
  assert.equal(top.median,2);
  assert.equal(top.flag,true);
  assert.equal(quoteTrends(rows.slice(0,4),[]).some((x) => x.flag),false);
  for (const changes of [{tier:'Retail'},{unit:'kg'},{date:'2026-01-03'},{terms:'Other'},{sku:'D'}]) {
    assert.equal(quoteTrends(rows.map((r,i) => i === 5 ? { ...r,...changes } : r),[]).some((x) => x.flag),false);
  }
  assert.deepEqual(quoteRows([item,{ ...item,priceLabel:'E · Wholesale' }]),[]);
  const left = rows[1], right = { ...rows[5],sku:'Other' };
  assert.equal(savingOptions([left,right],[{ left,right,kind:'analog' }]).length,0);
  assert.equal(savingOptions([left,right],[{ left,right,kind:'same' }])[0].gap,20n);
  assert.equal(savingOptions([left,rows[3],rows[5]],[])[0].best.supplier,'C');
  assert.equal(quoteTrends([...sample('D','110'),...sample('E','105'),...sample('F','105')],[])[0].flag,true);
  console.log('PASS TAP-207: supplier trends, peer median, terms, tier, period and current savings');
}

{
  const demand = (n) => demandRows([[['SKU','Unit','Qty'],...Array.from({length:n},(_,i) => ['P'+i,'pcs','2'])]]);
  const needs = demand(2);
  const offer = (supplier,i,amount) => ({ supplier,sku:'P'+i,unit:'шт',title:'Tool',brand:'',amount:String(amount) });
  const data = [offer('A',0,1000),offer('A',1,1600),offer('B',0,1500),offer('B',1,1000)];
  const seller = (name,terms) => ({ name,...supplierTerms(terms) });
  const solve = (a = {},b = {}) => allocation(needs,data,[],[seller('A',a),seller('B',b)]);
  assert.equal(solve().best.total,4000n);
  assert.equal(solve().single,5000n);
  assert.equal(solve({fee:'15'}).best.total,5000n);
  assert.equal(solve({lot:'3'}).best.groups[0].name,'B');
  assert.equal(solve({minimum:'30'},{minimum:'30'}).best.total,5000n);
  assert.equal(solve({minimum:'53'},{minimum:'51'}).best,null);
  assert.equal(solve({threshold:'52',rate:'30',fee:'1'}).best.total,3740n);
  assert.equal(solve({threshold:'52.01',rate:'30'}).best.total,4000n);
  assert.equal(solve({lot:'3'},{lot:'3'}).missing.length,2);
  assert.throws(() => supplierTerms({rate:'100'}));
  assert.throws(() => demand(1001));
  assert.throws(() => demandRows([[['SKU','Unit','Qty'],['A','m','1'],['A','m','3']]]));
  const item = { ...data[0],sku:'Other' };
  const link = { left:data[0],right:item,kind:'same' };
  const linked = (kind) => allocation(needs.slice(0,1),[item],[{...link,kind}],[seller('A',{})]);
  assert.equal(linked('same').best.total,2000n);
  assert.equal(linked('analog').missing.length,1);
  for (let i=0;i<3;i++) {
    const sheet = writeSheet('Test',['pxSku','unit','qty','pxName','pxBrand'].map((k) => ({title:T[k][i],width:15})),[['P0','pcs','1.125','Tool','']]);
    assert.equal(demandRows(await readSheet(sheet))[0].milli,1125n);
  }
  const large = demand(1000), suppliers = Array.from({length:10},(_,i) => seller('S'+i,{fee:'1'}));
  const entries = suppliers.flatMap((s,j) => large.map((x,i) => offer(s.name,i,i%10 === j ? 100 : 200)));
  const plan = allocation(large,entries,[],suppliers);
  assert.equal(plan.best.total,201000n);
  assert.equal(plan.best.plan.length,1000);
  assert.ok(plan.exact);
  suppliers[0].threshold = 20000n; suppliers[0].rate = 1000n;
  const approximate = allocation(large,entries,[],suppliers);
  assert.equal(approximate.best.total,199000n);
  assert.ok(!approximate.exact);
  console.log('PASS TAP-208: 1000 items, 10 suppliers, terms, freight, matches and three templates');
}

{
  const needs = demandRows([[['SKU','Unit','Qty'],['A','pcs','1'],['B','pcs','1']]]);
  const sellers = [9,8,5,1].map((days,i) => ({ name:'S'+i, days, ...supplierTerms({}) }));
  const data = [[100,300],[300,100],[115,115],[150,150]].flatMap((prices,i) =>
    prices.map((amount,j) => ({ ...needs[j], title:'Tool', supplier:sellers[i].name, amount:String(amount) })));
  const run = (...pins) => allocation(needs,data,[],sellers,new Map(pins));
  const x = run([0,1]);
  assert.deepEqual([x.best,x.few,x.fast,x.balance,x.manual].map((p) => [p.total,p.days,p.groups.length]),
    [[200n,9,2],[230n,5,1],[300n,1,1],[230n,5,1],[400n,8,1]]);
  assert.equal(run([1,0],[0,1]).manual.total,600n);
  assert.equal(run().manual.total,200n);
  sellers[3].days = '';
  assert.equal(run().fast,null);
  assert.equal(run().balance,null);
  assert.equal(run().best.total,200n);
  sellers[3].days = '1.5';
  assert.throws(() => run(),/opBadDays/);
  sellers[3].days = 0;
  assert.equal(run().fast.days,0);
  sellers[3].minimum = 301n;
  assert.equal(run([0,3]).manual,null);
  assert.equal(run().fast.days,5);
  sellers[2].rate = 2000n; sellers[2].threshold = 230n;
  assert.equal(run().best.total,184n);
  assert.equal(run().balance.total,184n);
  sellers[2].fee = 100n;
  assert.equal(run().best.total,200n);
  console.log('PASS TAP-209: five plans, manual constraints, unknown and zero days, fees and discounts');
}

{
  const plan = (total,days,n) => ({ total,days,groups:Array(n) });
  const base = plan(228571400n,10,7), fast = plan(231771400n,5,3);
  const all = [['opCost',base],['opFew',fast],['opFast',fast],['opBalance',fast],
    ['opManual',plan(240000000n,6,5)]];
  const advice = purchaseAdvice(all,'opCost');
  assert.equal(advice.length,2);
  const x = advice[1];
  assert.deepEqual([x.extra,x.tenths,x.saved,x.perDay,x.fewer],[3200000n,14n,5,640000n,4]);
  assert.equal(purchaseAdvice(all,'opManual')[0].better,'opFew');
  assert.equal(purchaseAdvice(all,'opFast')[0].better,null);
  const other = (p,b=base) => purchaseAdvice([['opCost',b],['opManual',p]],'opManual')[0];
  assert.equal(other(plan(base.total+1n,8,7)).tenths,0n);
  assert.equal(other(plan(100n,0,1),plan(0n,1,2)).tenths,null);
  assert.equal(other(plan(100n,0,1),plan(80n,2,2)).perDay,10n);
  assert.equal(other(plan(base.total,null,2)).saved,null);
  assert.equal(other(plan(base.total,null,8)).better,null);
  assert.equal(other(plan(base.total,12,7)).saved,-2);
  assert.equal(other(plan(base.total,10,7)).perDay,null);
  assert.equal(purchaseAdvice([['opCost',null]],'opCost').length,0);
  console.log('PASS TAP-210: plan costs, percentages, speed, supplier count, missing terms and duplicate plans');
}

{
  const needs = demandRows([[['SKU','Unit','Qty'],['A','pcs','1']]]);
  const run = (prices,terms = [],limit = 3) => {
    const sellers = prices.map((_,i) => ({ name:'V'+i,days:3,...supplierTerms({}),...terms[i] }));
    const data = prices.map((amount,i) => ({ sku:'A',unit:'шт',title:'Tool',supplier:sellers[i].name,amount:String(amount) }));
    const result = allocation(needs,data,[],sellers,new Map([[0,0]]));
    const report = purchaseRisks(result,result.manual,sellers,limit);
    return Object.fromEntries(report.risks.map((r) => [r.kind,r]));
  };
  const low = run([750,900,1100],[{ days:4,threshold:800n,rate:1000n }]);
  assert.equal(low.Low.amount,250n);
  assert.equal(low.Low.high,false);
  assert.equal(low.Low.lines[0].reference,1000n);
  assert.equal(low.Share.share,100);
  assert.equal(low.Late.days,1);
  assert.equal(low.Discount.gap,50n);
  assert.equal(low.Discount.amount,75n);
  const high = run([1500,1000,1000]);
  assert.ok(high.High.high);
  assert.equal(high.High.amount,500n);
  assert.ok(!high.Late && !high.Freight);
  assert.ok(!run([1249,1000,1000]).High);
  assert.ok(!run([100,500]).Low);
  const alone = run([1000,2000,3000],[{ days:null,rate:1000n,threshold:1000n },{ lot:2000n },{ minimum:3001n }]);
  assert.equal(alone.Only.amount,900n);
  assert.equal(alone.Unknown.amount,900n);
  assert.ok(!alone.Late && !alone.Discount && !alone.Low);
  const shipping = run([1000,1200],[{ fee:500n,days:0 }],0);
  assert.equal(shipping.Freight.amount,300n);
  assert.equal(shipping.Freight.freight,500n);
  assert.ok(!shipping.Late);
  assert.ok(!run([1000,1200],[{ fee:200n }]).Freight);
  assert.ok(!run([1000],[{ days:20 }],null).Late);
  for (const kind of ['High','Low','Only','Share','Late','Unknown','Discount','Freight']) {
    for (const suffix of ['','Action','Value']) assert.equal(T['prk'+kind+suffix].filter(Boolean).length,3);
  }
  console.log('PASS TAP-211: peer median, thresholds, alternatives, deadlines, exposure and freight');
}

{
  const run = (price,peer,terms,free = true,qty = '2') => {
    const needs = demandRows([[['SKU','Unit','Qty'],['A','pcs',qty]]]);
    const vendors = ['A','B'].map((name,i) => ({name,...supplierTerms(i ? {} : terms)}));
    const entries = [price,peer].flatMap((amount,i) => amount ? [{supplier:vendors[i].name,sku:'A',unit:'шт',title:'Tool',amount:String(amount)}] : []);
    const r = allocation(needs,entries,[],vendors,new Map([[0,0]]));
    return negotiationPlan(r,r.manual,vendors,free);
  };
  const ask = run(1000,null,{fee:'5'});
  assert.equal(ask.rows[0].strategy,'ask');
  assert.equal(ask.saving,500n);
  const waiver = run(1000,980,{rate:'10',threshold:'21',fee:'5'});
  assert.equal(waiver.rows[0].strategy,'waiver');
  assert.equal(waiver.rows[0].example.units,1n);
  assert.equal(waiver.rows[0].gap,100n);
  assert.equal(waiver.goods,200n);
  assert.equal(waiver.saving,700n);
  assert.equal(waiver.target,1800n);
  const match = run(1000,800,{rate:'10',threshold:'21',fee:'5'},false);
  assert.equal(match.rows[0].strategy,'match');
  assert.equal(match.rows[0].items[0].target,800n);
  assert.equal(match.saving,400n);
  assert.equal(match.target,2100n);
  assert.equal(run(1000,900,{rate:'20',threshold:'20'}).saving,0n);
  assert.equal(run(1000,900,{rate:'20',threshold:'18'}).saving,160n);
  assert.equal(run(1000,900,{minimum:'19'}).saving,0n);
  assert.equal(run(1000,800,{},false,'1.125').saving,225n);
  console.log('PASS TAP-213: peer targets, tier exception, minimum, fractional quantities, freight and no double counting');
}

{
  const prices = { prices:true };
  const file = new Uint8Array(50_000_000).fill(32);
  file.set(new TextEncoder().encode('SKU;Name;Unit;Price\r\nA;"Box; ""Pro""";pcs;200\r\n'));
  const [list] = await readSheet(file.buffer,prices);
  assert.equal(list[1][1],'Box; "Pro"');
  assert.equal(parseList([list],'test.csv').lines[0].amount,'20000');
  await assert.rejects(readSheet(file.buffer), /big/);
  await assert.rejects(readSheet(new ArrayBuffer(50_000_001),prices),/big/);
  const table = new TextEncoder().encode('A;B;C;D\n'.repeat(50000));
  assert.equal((await readSheet(table,prices))[0].length,50000);
  await assert.rejects(readSheet(table),/big/);
  await assert.rejects(readSheet(new TextEncoder().encode('A;B\n'.repeat(50001)),prices),/big/);
  const book = writeSheet('test',['SKU','Name','Unit','Price'].map(title => ({title,width:25})),
    Array.from({length:2500},(_,i)=>[String(i+1),'Item','pcs','20']));
  assert.equal((await readSheet(book,prices))[0].length,2501);
  console.log('PASS TAP-214: 50 MB price files, quoted CSV, XLSX and independent import limits');
}
