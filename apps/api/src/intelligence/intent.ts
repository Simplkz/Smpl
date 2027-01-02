// Pure RU/KK parser. Rebuild the draft from bounded source turns, never accept a client AST.
type Origin = 'stated' | 'confirmed' | 'inferred';
type Fact = { value: string; origin: Origin; evidence: string };
type Fields = Record<string, Fact>;
type Item = { raw: string; fields: Fields };
const clean = (s: string) => s.normalize('NFC').replace(/[ \t\u00a0]+/g,' ').trim();
const fact = (value: string, evidence: string, origin: Origin = 'stated'): Fact => ({value, evidence, origin});
const rules: [string, RegExp][] = [
  ['document', /проанализ|разбери|талда|оқып|извлек|прочита|распозна|тексер.*файл/iu],
  ['monitor', /мониторинг|мониторь|отслеж|следи|уведомля|наблюд|бақыла|қадағала|хабарла/iu],
  ['compare', /сравн|сопостав|салыстыр/iu],
  ['technical', /тех(?:ническ\p{L}*|никалық)?[ .-]*(?:задани|тапсырма|спецификац)|(?:^|\s)(?:тз|тт)(?=\s|$|:)/iu],
  ['proposal', /подготов\p{L}*.*(?:кп|предложен|оферт)|(?:состав|сдела|созда|сформир|напиш|оформ)\p{L}*.*(?:кп|предложен)|коммерциялық ұсыныс|ұсыныс.*(?:дайында|жаса|құр)|ответ.*заказчик/iu],
  ['rfq', /rfq|запрос(?:и|ить)?\s+(?:цен|котиров|кп)|(?:созда|оформ|подготов|сдела|размест|состав)\p{L}*.*(?:заявк|закупк)|баға.*сұра|өтінім.*(?:құр|жаса)/iu],
  ['analog', /анал[оа]г|замен[ауи]|чем заменить|балама|ұқсас/iu],
  ['market', /рын[ок]|нары[қғ]|обзор цен/iu],
  ['supplier', /пост[ао]в[шщ]и|поставик|поставщк|постащик|дилер|дистр[иі]б|кто прода|жеткізуш|өндіруш/iu],
  ['purchase', /тендер|закупк|заказчик|заявк|сатып алу|тапсырыс|лот(?:ы|\s|$)/iu],
  ['price', /цен[уыеа]|стоимост|сколько стоит|поч[её]м|баға|қанша тұрады/iu],
  ['product', /на[ий]д|найт|ищ[уе]|подыщ|куп[и]|нуж|надо|подбер|керек|қажет|ізде|тауып|тап(?=\s|$)|табу/iu]
];
// Keep the source fact intact. Only convert known forms, never guess a brand or subtype.
const displayForms = new Map(Object.entries({
  автоматов:'Автоматы', автомата:'Автоматы', автоматами:'Автоматы', автоматы:'Автоматы',
  'автоматических выключателей':'Автоматические выключатели',
  'автоматических выключателя':'Автоматические выключатели',
  'автоматического выключателя':'Автоматический выключатель',
  дифавтоматов:'Дифавтоматы', розеток:'Розетки', светильников:'Светильники', ламп:'Лампы',
  трансформаторов:'Трансформаторы', контакторов:'Контакторы', щитов:'Щиты',
  кабеля:'Кабель', кабелей:'Кабели', провода:'Провода', проводов:'Провода',
  болтов:'Болты', гаек:'Гайки', саморезов:'Саморезы', анкеров:'Анкеры', труб:'Трубы',
  дрелей:'Дрели', перфораторов:'Перфораторы', шуруповертов:'Шуруповёрты', шуруповёртов:'Шуруповёрты',
  ноутбуков:'Ноутбуки', принтеров:'Принтеры', мониторов:'Мониторы', серверов:'Серверы',
  компьютеров:'Компьютеры', цемента:'Цемент', песка:'Песок', бетона:'Бетон', краски:'Краска',
  ушм:'УШМ', узо:'УЗО', авдт:'АВДТ', mcb:'MCB', nym:'NYM'
}));
function displayName(word: string) {
  return displayForms.get(word.toLowerCase()) ?? word.replace(/^[а-яёәғқңөұүһі]/u, c=>c.toUpperCase());
}
const products: [string, RegExp][] = [
  ['breakers', /(?<!\p{L})авт[оа]мат(?:ическ\p{L}*\s+выключател\p{L}*|ты\s+ажыратқыш\p{L}*|(?:ов|ы|а|ами|қа|тар|тарды|ты)?)(?!\p{L})|авт\.\s*выкл\p{L}*|автмат\p{L}*|MCB/iu],
  ['cables', /каб[еэ]л\p{L}*|провод\p{L}*|сым(?:дар)?|ВВГ[а-яa-z-]*|NYM/iu],
  ['fasteners', /болт\p{L}*|гаек|гайк\p{L}*|саморез\p{L}*|бұранда\p{L}*|анкер\p{L}*/iu],
  ['tools', /дрел\p{L}*|перфоратор\p{L}*|шурупов[её]рт\p{L}*|УШМ|болгарк\p{L}*|бұрғы\p{L}*|гаек|гайков[её]рт\p{L}*/iu],
  ['pipes', /труб\p{L}*|құбыр\p{L}*/iu],
  ['materials', /цемент\p{L}*|пес(?:ок|ка)|құм|кирпич\p{L}*|кірпіш|краск\p{L}*|бояу|бетон\p{L}*|щеб[её]н\p{L}*/iu],
  ['electrical', /розет\p{L}*|реле|контактор\p{L}*|УЗО|АВДТ|дифавтомат\p{L}*|щиток|щит[аы]|трансформатор\p{L}*/iu],
  ['it', /ноутбук\p{L}*|монитор(?:ы|ов)?(?!\p{L})|принтер\p{L}*|компьютер\p{L}*|сервер\p{L}*/iu],
  ['lighting', /светильник\p{L}*|ламп\p{L}*|шам(?:дар)?/iu]
];
const units: Record<string,string> = {
  pcs:'штук[аи]?|шт|дана|pcs', m2:'кв\\.? *м|м²|м2|m2|шаршы метр', m3:'куб\\.? *м|м³|м3|m3|текше метр|кубов|куб',
  m:'метр(?:ов|а)?|пог\\.? *м|м|m', kg:'килограмм(?:ов|а)?|кг|kg', t:'тонн[аы]?|тн|т',
  l:'литр(?:ов|а)?|л|l', pack:'упаков(?:ка|ки|ок)|упак|уп|қаптама|қап|пачек', set:'комплект(?:ов|а)?|компл|к-т|жинақ', pair:'пар[аы]?|жұп'
};
const aliases = Object.entries(units).map(([code, words]) => [code, new RegExp('^(?:'+words+')$','iu')] as const);
const count = '(?:\\d{1,3}(?: \\d{3})+|\\d{1,12})(?:[.,]\\d{1,3})?';
const quantities = new RegExp('(?<![\\p{L}\\d.,×/+-])('+count+') *('+Object.values(units).join('|')+')(?![\\p{L}\\d²³])','giu');
const cities = ['Актобе|Ақтөбе','Алматы|Алма-Ата','Астана|Нур-Султан','Шымкент','Караганд[ауы]|Қарағанды','Атырау','Актау|Ақтау','Павлодар','Костанай|Қостанай','Уральск|Орал','Кызылорда|Қызылорда','Семей','Тараз','Петропавловск','Усть-Каменогорск|Өскемен'];
const days: Record<string,string> = {один:'1',одного:'1',два:'2',двух:'2',три:'3',трех:'3','трёх':'3',четыре:'4',пять:'5',семь:'7',десять:'10',бір:'1',екі:'2',үш:'3',төрт:'4',бес:'5',жеті:'7',он:'10'};
const numberOf = (x:string) => x.replaceAll(' ','').replace(',','.');
function put(f:Fields, key:string, s:string, pattern:RegExp, value?:string) {
  const match=s.match(pattern);
  if(match) f[key]=fact(value ?? match[1] ?? match[0],match[0]);
}
function conditions(s:string) {
  const f:Fields={};
  for(const group of cities) {
    const m=s.match(new RegExp('(?<!\\p{L})('+group+')(?:ге|ға|да|де|ке|қа|е|у)?(?!\\p{L})','iu'));
    if(m) {
      if(f.city) { f.cityConflict=fact(f.city.value+' / '+m[1],s); delete f.city; break; }
      f.city=fact(m[1],m[0]);
    }
  }
  if(!f.city && !f.cityConflict) put(f,'city',s,/(?:город|қала|г\.)\s*[:=]?\s*([А-ЯЁӘІҢҒҮҰҚӨҺ][а-яёәіңғүұқөһ-]{2,40})/u);
  put(f,'region',s,/([\p{L}-]+(?:ская|скую|ской)\s+обл(?:асть|асти|\.)?|[\p{L}-]+\s+облысы\p{L}*)/iu);
  put(f,'delivery',s,/достав\p{L}*|жеткіз(?!уш)\p{L}*/iu,'to_buyer');
  put(f,'delivery',s,/самовывоз\p{L}*|өзім алып кет\p{L}*|алып кету/iu,'pickup');
  if(/без доставки/iu.test(s)) f.delivery=fact('excluded',s.match(/без доставки/iu)![0]);
  put(f,'payment',s,/(?:(?:\d{1,3} *% *)?(?:предоплат|постоплат|отсрочк|оплат[аыу] при получении|алдын ала төлем|кейін төле|төлемді кейінге)\p{L}*(?: *(?:на *)?\d+ *(?:дн\p{L}*|күн|%))?)/iu);
  put(f,'vat',s,/с ндс|ндс включ[а-яё]*|ққс[- ]?(?:пен|қоса)/iu,'included');
  put(f,'vat',s,/без ндс|ндс не включ[а-яё]*|ққс[- ]?сыз/iu,'excluded');
  put(f,'analogs',s,/аналог\p{L}* (?:можно|допустим\p{L}*|разрешен\p{L}*)|можно аналог\p{L}*|балама\p{L}* (?:болады|рұқсат)/iu,'allowed');
  put(f,'analogs',s,/без аналог\p{L}*|аналог\p{L}* (?:нельзя|не допуска\p{L}*|запрещ\p{L}*)|только оригинал|балама\p{L}* (?:жоқ|болмайды)|баламасыз/iu,'forbidden');
  put(f,'budget',s,/(?:бюджет\p{L}*|не дороже|лимит|до|дейін)\s*[:=]?\s*(?:до )?\d[\d ,.]* *(?:тыс\.?|млн|мың)? *(?:₸|тг|тенге|теңге|KZT|USD|₽|доллар\p{L}*)|\d[\d ,.]* *(?:мың |млн )?(?:₸|теңге|тг)(?:ге|ға)? дейін/iu);
  put(f,'deadline',s,/(?:до|к|не позднее) +\d{1,2}(?:[.\/-]\d{1,2}(?:[.\/-]\d{2,4})?| +(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?: +\d{4})?)|\d{4}-\d\d-\d\d|послезавтра|завтра|ертең/iu);
  if(!f.budget) put(f,'budget',s,/(?:бюджет|лимит)\s*[:=]?\s*(?:до )?\d[\d ]*(?:[.,]\d+)?(?: *(?:тыс|млн|мың))?/iu);
  const d=s.match(/(?<![\p{L}\d])(?:за |через |в течение |не позднее |в срок |до )?(\d{1,4}|один|одного|два|двух|три|тр[её]х|четыре|пять|семь|десять|бір|екі|үш|төрт|бес|жеті|он) *(рабочих |календарных |жұмыс )?(?:дня|дней|день|дн\.?|суток|күн(?:де|ге| ішінде)?)(?!\p{L})/iu);
  if(d && !f.payment?.value.includes(d[0])) {
    f.days=fact(days[d[1].toLowerCase()] ?? d[1],d[0]); if(d[2]) f.dayType=fact(d[2].trim(),d[0]);
  }
  return f;
}
function parseItem(s:string, edit=false):Item {
  const f:Fields={};
  for(const [category, re] of products) {
    const m=s.match(re);
    if(!m) continue;
    f.product=fact(m[0],m[0]);
    f.category=fact(category,m[0],'inferred');
    break;
  }
  put(f,'brand',s,/(?:бренд(?:і)?|производитель|марка)\s*[:=]?\s*([\p{L}\d.-]+)/iu);
  put(f,'brand',s,/(?<!\p{L})(Lenovo|Dell|Asus|Samsung|Schneider Electric|Schneider|ABB|IEK|Legrand|Bosch|Makita|DeWalt|Siemens|Eaton|Hager|CHINT|Hilti|ЗУБР|ЭКФ|EKF|КЭАЗ|Sika)(?!\p{L})/iu);
  put(f,'model',s,/(?:модел[ьи]|үлгісі|мод\.)\s*[:=]?\s*([\p{L}\d][\p{L}\d._/-]*)/iu);
  put(f,'sku',s,/(?:артикул|арт\.|SKU|артикулы|тауар коды)\s*[:№=]?\s*([\p{L}\d][\p{L}\d._/-]*)/iu);
  put(f,'product',s,/(?:товар|наименование|тауар атауы)\s*[:=]\s*([^,;]{1,200})/iu);
  if(!f.model && f.brand) {
    const tail=s.slice(s.indexOf(f.brand.evidence)+f.brand.evidence.length);
    put(f,'model',tail,/^\s+((?:ThinkPad|ThinkBook|Latitude|Inspiron|GBH|GSR|DDF|GWS)\s+[a-z0-9-]*\d[a-z0-9-]*)/iu);
    put(f,'model',tail,/^\s+([a-z]{1,6}[-.]?\d{2,}[a-z\d./-]*)(?!\p{L})/iu);
  }
  for(const key of ['brand','model','sku']) if(/^(?:не|любой|любая|без|нет|важен|жоқ|кез|белгісіз|неизвестен|уточнить|неизвестна|маңызды)$/iu.test(f[key]?.value??'')) delete f[key];
  put(f,'poles',s,/(?<![\p{L}\d])([1-4])\s*[pр](?!\p{L})/iu);
  put(f,'current',s,/(?<![\p{L}\d.,])(\d+(?:[.,]\d+)?)\s*[aа](?!\p{L})/iu);
  put(f,'capacity',s,/(?<![\p{L}\d.,])(\d+(?:[.,]\d+)?)\s*[кk][aа](?!\p{L})/iu);
  put(f,'voltage',s,/(?<![\p{L}\d])(\d{2,4})\s*[вv](?!\p{L})/iu);
  put(f,'power',s,/\d+(?:[.,]\d+)?\s*(?:к?вт|k?w)(?!\p{L})/iu);
  put(f,'size',s,/(?:[мm])?\d+(?:[.,]\d+)?\s*[хx×*]\s*\d+(?:[.,]\d+)?(?:\s*[хx×*]\s*\d+)?(?:\s*мм²?)?|(?:DN|ДУ|Ø)\s*\d+|\d+(?:[.,]\d+)?\s*мм²?/iu);
  put(f,'protection',s,/IP\s*\d{2}/iu);
  if(f.category?.value==='breakers'||edit) {
    const trip=s.match(/(?<![\p{L}\d])([bcdвс])([1-9]\d{0,2})(?:\s*[аa])?(?![\p{L}\d])/iu);
    if(trip && !f.model?.value.includes(trip[0])) {
      f.curve=fact(trip[1].toUpperCase().replace('С','C').replace('В','B'),trip[0]);
      f.current=fact(trip[2],trip[0]);
    }
    put(f,'curve',s,/(?:тип|кривая|характеристика(?: срабатывания)?|қисық)\s*[:=]?\s*([BCDВС])(?!\p{L})/iu);
  }
  put(f,'required',s,/(?:обязательно|строго|требуется:|міндетті)\s*[:—-]?\s*([^,;\n]{1,200})/iu);
  put(f,'desired',s,/(?:желательно|предпочтительно|қалаулы|мүмкіндігінше)\s*[:—-]?\s*([^,;\n]{1,200})/iu);
  const qs=[...s.matchAll(quantities)].filter(m=>!/[xх×*]\s*$/iu.test(s.slice(0,m.index)) && !/(?:через|за|срок|в течение) *$/iu.test(s.slice(0,m.index)));
  if(qs.length>1) f.conflict=fact(qs.map(m=>m[0]).join(' / '),s);
  else if(qs.length===1) {
    const [e,n,u]=qs[0], code=aliases.find(([,re])=>re.test(u))?.[0];
    f.qty=fact(numberOf(n),e);
    if(code) f.unit=fact(code,e);
  } else {
    const prefix=f.product ? s.slice(0,s.indexOf(f.product.value)) : '';
    const m=prefix.match(/(?<![\p{L}\d.,-])(\d+(?:[.,]\d+)?)\s+$/u) ??
      s.match(/(?:количество|кол-во|санын|саны)\s*(?:на |до )?[:=]?\s*(\d+(?:[.,]\d+)?)(?![\d.,])/iu) ??
      (edit?s.match(/^(?:(?:измени|поменяй|замени|теперь|нужно|сделай|на|пусть будет|санын)\s+)*(\d+(?:[.,]\d+)?)(?:\s*болсын)?$/iu):null);
    if(m) f.qty=fact(numberOf(m[1]),m[0].trim());
    if(edit) {
      const code=aliases.find(([,re])=>re.test(s));
      if(code) f.unit=fact(code[0],s);
    }
  }
  if(!f.product && !edit && !/^(?:доставка|с доставкой|жеткізу|самовывоз|бюджет|оплата|срок|без ндс|с ндс|ққс|желательно|обязательно|міндетті|без аналог)/iu.test(s)) {
    let name=s.replace(quantities,' ').replace(/^(?:найди|ищу|купить|нужно|нужны|найти|нужен|дай|найти поставщика|заказать|тауып бер)\s+/iu,'').trim()
      .split(/\s+(?:с доставкой|в город|за \d|бренд|модель|артикул|керек|тауып бер|тап$)/iu)[0].trim();
    name=name.replace(/^(?:проверь\p{L}* (?:цену|стоимость)|подбери аналог|найди поставщика|запроси (?:цены|кп)|создай rfq|сравни кп|подготовь тз|ищу поставщика|сколько стоит|найди|ищу|нужны|нужен|нужна)\s+(?:на\s+)?/iu,'').replace(/^[,.: -]+|[,.: -]+$/gu,'');
    const start=name.match(/^(\d+(?:[.,]\d+)?)\s+([\p{L}][\p{L} -]+)$/u);
    if(start && !f.qty && !f.conflict && !f.size && !f.days && !conditions(name).days && !/^(?:дней|күн|руб|тенге|теңге|дн|час|тыс|млн)/iu.test(start[2])) {
      f.qty=fact(numberOf(start[1]),start[1]); name=start[2];
    }
    if(name && name.length<=200 && /\p{L}{2}/u.test(name) && !rules.slice(0,-1).some(([,re])=>re.test(name))) f.product=fact(name,s,'inferred');
  }
  return {raw:s,fields:f};
}
function classify(s:string) {
  const plain=s.replace(/(?:без аналог\p{L}*|(?:можно|допустимы) аналог\p{L}*|аналог\p{L}* (?:можно|допустим\p{L}*|не допуска\p{L}*|запрещ\p{L}*)|балама\p{L}* (?:болады|болмайды)|баламасыз)/giu,'');
  if(/(?:настрой|бақыла|қадағала|следи|отслеживай|мониторинг)/iu.test(plain)) return fact('monitor',s,'inferred');
  if(/(?:сравн|салыстыр)/iu.test(plain)) return fact('compare',s,'inferred');
  if(/(?:исслед|изуч|анализ|талда|зертте).*рын|нары[қғ].*(?:зертте|талда)/iu.test(plain)) return fact('market',s,'inferred');
  if(/(?:файл|документ|құжат|pdf|xlsx|прайс).*(?:талда|разбери|проанализ)/iu.test(plain)) return fact('document',s,'inferred');
  for(const [code,re] of rules) {
    const m=plain.match(re);
    if(m) return fact(code,m[0],'inferred');
  }
  return fact('unknown','','inferred');
}
const missingKeys=['product','category','brand','model','sku','qty','unit','curve','required','desired'];
const globalKeys=['city','region','budget','deadline','payment','delivery','vat','analogs'];
function valid(f:Fields) {
  for(const [key,x] of Object.entries(f)) {
    if(!x.value.trim() || x.value.length>500 || x.evidence.length>4000) throw Error('field');
    if(key==='qty' && (!/^\d{1,12}(?:\.\d{1,3})?$/.test(x.value)||Number(x.value)<=0)) throw Error('qty');
    if(['brand','model','sku'].includes(key)&&x.value.length>100) throw Error('identity');
    if(key==='unit' && !Object.hasOwn(units,x.value)) throw Error('unit');
    if(key==='days' && !/^[1-9]\d{0,3}$/.test(x.value)) throw Error('days');
  }
}
function obj(input:unknown,keys:string[]) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(x=>!keys.includes(x))) throw Error('body');
  return input as Record<string,unknown>;
}
function source(v:unknown,max:number) {
  if(typeof v!=='string'||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v)||!v.trim()) throw Error('text');
  return clean(v);
}
export function interpret(input:unknown) {
  const body=obj(input,['text','changes']), s=source(body.text,4000);
  const chunks=s.split(/\r?\n|;|(?<!\d),(?=\s*\d+\s*(?:(?:шт\.?|кг|метр\p{L}*|м|дана|литр\p{L}*|тонн\p{L}*)\s+)?(?:автомат|кабел|розет|гайк|болт|ламп|ноутбук|шам|труб|перфоратор))|\s+(?:и|және)\s+(?=\d+\s*(?:шт|кг|метр|м\s|дана|автомат|кабел|розет|гайк|болт|ламп|ноутбук|шам|труб|литр|тонн|пачек|комплект))/iu)
    .map(x=>x.replace(/^\s*(?:[-•]|\d+[.)](?=\s))\s*/u,'').trim()).filter(Boolean);
  if(!chunks.length||chunks.length>50) throw Error('items');
  const global=conditions(s), items=chunks.map(x=>parseItem(x)).filter(x=>chunks.length===1||x.fields.product||x.fields.qty||x.fields.conflict);
  if(items.length>1) {
    for(const item of items) if(item.raw.length>1000) throw Error('line');
  }
  if(!items.length) items.push({raw:s,fields:{}});
  let intent=classify(s);
  if(intent.value==='unknown'&&items[0].fields.product&&(items[0].fields.qty||items[0].fields.conflict)) intent=fact('product',items[0].raw,'inferred');
  // Quantity alternatives remain unresolved until the author clarifies the line.
  const changes=body.changes===undefined?[]:body.changes;
  if(!Array.isArray(changes)||changes.length>20) throw Error('changes');
  for(const turn of changes) {
    const {line,text,confirm,clear}=obj(turn,['line','text','confirm','clear']);
    if(typeof line!=='number'||!Number.isInteger(line)||!items[line]||[text,confirm,clear].filter(x=>x!==undefined).length!==1) throw Error('change');
    const fields=items[line].fields;
    if(confirm!==undefined||clear!==undefined) {
      const key=source(confirm??clear,32), target=Object.hasOwn(fields,key)?fields:global;
      if(key==='intent'&&confirm==='intent'&&intent.value!=='unknown') intent={...intent,origin:'confirmed'};
      else if(!Object.hasOwn(target,key)||key==='conflict') throw Error('key');
      else if(clear!==undefined) delete target[key];
      else target[key]={...target[key],origin:'confirmed'};
      continue;
    }
    const edit=source(text,500), patch=parseItem(edit,true).fields, terms=conditions(edit);
    if(patch.product && patch.product.value===fields.product?.value && patch.category?.value===fields.category?.value) delete patch.category;
    const next=classify(edit);
    if(/^(?:задача|міндет) *:/iu.test(edit) && next.value!=='unknown') { intent=next; continue; }
    if(!Object.keys(patch).length&&!Object.keys(terms).length) {
      if(next.value==='unknown') throw Error('clarify');
      intent=next;
    }
    if(patch.qty) delete fields.conflict;
    if(patch.conflict) { delete fields.qty; delete fields.unit; }
    if(patch.product && patch.product.value!==fields.product?.value && patch.category?.value!==fields.category?.value) {
      for(const key of ['category','model','brand','sku','current','curve','capacity','poles','voltage','protection','power','size']) delete fields[key];
    }
    if(terms.city) delete global.cityConflict;
    if(terms.cityConflict) delete global.city;
    if(terms.days) { delete global.deadline; delete global.dayType; }
    if(terms.deadline) { delete global.days; delete global.dayType; }
    Object.assign(fields,patch); Object.assign(global,terms);
  }
  valid(global);
  const questions:{line:number;field:string}[]=[];
  if(global.cityConflict) questions.push({line:0,field:'cityConflict'});
  if(intent.value==='unknown') questions.push({line:0,field:'intent'});
  const lines=items.map(({raw,fields},line)=>{
    valid(fields);
    if(fields.conflict) questions.push({line,field:'conflict'});
    else if(['rfq','proposal'].includes(intent.value)) {
      for(const key of ['product','qty','unit']) if(!fields[key]) questions.push({line,field:key});
    } else if(['product','analog','price','technical'].includes(intent.value)&&!fields.product) questions.push({line,field:'product'});
    return {raw,fields,name:displayName(fields.product?.value??''),missing:missingKeys.filter(k=>!fields[k])};
  });
  return {version:1,intent,global,missing:globalKeys.filter(k=>!global[k] && !(k==='deadline' && global.days)),lines,questions,revision:changes.length};
}
