// State belongs to this open form only. Replay original text and validated edits on the server.
import { api, base, state } from './app.js';
import { button, h } from './ui.js';

const labels = {
 product:['Товар','Тауар'],supplier:['Найти поставщика','Жеткізуші іздеу'],purchase:['Найти закупку','Сатып алуды іздеу'],
 market:['Исследовать рынок','Нарықты зерттеу'],analog:['Подобрать аналог','Балама таңдау'],price:['Проверить цену','Бағаны тексеру'],
 rfq:['Создать RFQ','Баға сұрату'],technical:['Подготовить ТЗ','Техникалық тапсырма әзірлеу'],compare:['Сравнить КП','Ұсыныстарды салыстыру'],
 proposal:['Подготовить предложение','Ұсыныс әзірлеу'],monitor:['Настроить мониторинг','Бақылауды баптау'],document:['Разобрать документ','Құжатты талдау'],
 unknown:['Уточните задачу','Міндетті нақтылаңыз'],intent:['Задача','Міндет'],category:['Категория','Санат'],brand:['Бренд','Бренд'],model:['Модель','Үлгі'],sku:['Артикул','Артикул'],
 qty:['Количество','Саны'],unit:['Единица','Бірлік'],city:['Город','Қала'],region:['Регион','Өңір'],budget:['Бюджет','Бюджет'],days:['Срок в днях','Мерзім, күн'],
 deadline:['Срок','Мерзім'],dayType:['Тип дней','Күн түрі'],delivery:['Доставка','Жеткізу'],payment:['Оплата','Төлем'],vat:['НДС','ҚҚС'],analogs:['Аналоги','Баламалар'],
 required:['Обязательно','Міндетті'],desired:['Желательно','Қалаулы'],conflict:['Какое количество верно?','Қай сан дұрыс?'],
 current:['Номинальный ток','Номинал ток'],poles:['Число полюсов','Полюс саны'],capacity:['Отключающая способность','Ажырату қабілеті'],curve:['Характеристика срабатывания','Іске қосылу сипаттамасы'],
 voltage:['Напряжение','Кернеу'],size:['Размер','Өлшем'],power:['Мощность','Қуат'],protection:['Защита','Қорғаныс'],
 inferred:['Предположение','Болжам'],stated:['Из запроса','Сұраудан'],confirmed:['Подтверждено вами','Сіз растадыңыз'],
 breakers:['Автоматы','Автоматтар'],cables:['Кабели','Кабельдер'],fasteners:['Крепёж','Бекіткіштер'],pipes:['Трубы','Құбырлар'],materials:['Материалы','Материалдар'],lighting:['Освещение','Жарықтандыру'],tools:['Инструменты','Құралдар']
};
const units={current:'А',capacity:'кА',voltage:'В'};
const lang=()=>state.lang==='kk'?1:0;
const label=k=>labels[k]?.[lang()]??k;
export function intentPanel(ref,apply,existing) {
  if(state.lang==='en') return null;
  const tr=(ru,kk)=>lang()?kk:ru;
  const words=existing??h('textarea',{rows:3,maxlength:4000,'aria-label':tr('Текст задачи','Міндет мәтіні')});
  const out=h('div'), note=h('p',{role:'status',class:'hint'});
  const send=button(tr('Разобрать запрос','Сұрауды талдау'),{class:'btn btn-secondary','data-parse-task':''});
  const panel=h('details',{class:'panel','data-task':''},h('summary',null,tr('Задача своими словами','Міндетті өз сөзіңізбен жазыңыз')),
    h('p',{class:'hint'},tr('Разбор на сервере Klick. По одной позиции на строку. Только черновик до закрытия формы.','Klick серверінде талданады. Әр тауарды бөлек жолға жазыңыз. Жоба нысан жабылғанша сақталады.')),
    existing?null:words,send,note,out);
  const company=state.companyId;
  let turns=[], generation=0, selected=0;
  words.addEventListener('input',()=>{generation++;turns=[];selected=0;out.replaceChildren();note.textContent='';send.disabled=false;});
  const run=async change=>{
    if(send.disabled)return;
    const next=change?[...turns,change]:[];
    if(!words.value.trim()) { note.textContent=tr('Введите запрос.','Сұрауды енгізіңіз.');words.focus();return; }
    if(company!==state.companyId)return;
    const mine=++generation;
    send.disabled=true;
    note.textContent=tr('Разбираем…','Талдау жүріп жатыр…');
    try {
      const task=await api('POST',base()+'/intent',{text:words.value,changes:next});
      if(mine!==generation||company!==state.companyId||!panel.isConnected)return;
      turns=next;
      if(!change)selected=0;
      note.textContent=tr('Проверьте результат. Ничего не отправлено поставщикам.','Нәтижені тексеріңіз. Жеткізушілерге ештеңе жіберілмеді.');
      const row=(key,x,line)=>{
        const value=key==='unit'? (ref.units.find(u=>u.code===x.value)?.name?.[state.lang]??x.value):key==='intent'&&x.value==='product'?tr('Найти товар','Тауар іздеу'):
          ['intent','category'].includes(key)?label(x.value):['vat','delivery','analogs','unit'].includes(key)?x.evidence:x.value;
        const action=(op,title)=>button(title,{class:'btn btn-sm btn-secondary','aria-label':title+' · '+label(key),onclick:()=>run({line,[op]:key})});
        return h('div',{class:'actions'},h('span',null,label(key)+' · ',h('strong',null,value+(units[key]?' '+units[key]:'')),' · ',label(x.origin)),
          key!=='conflict'&&x.value!=='unknown'&&x.origin!=='confirmed'?action('confirm',tr('Верно','Дұрыс')):null,
          !['intent','conflict'].includes(key)?action('clear',tr('Убрать','Алып тастау')):null);
      };
      const pick=h('select',{'aria-label':tr('Позиция','Тауар жолы')},task.lines.map((x,i)=>h('option',{value:String(i),selected:i===selected},String(i+1)+' · '+x.raw.slice(0,55))));
      pick.addEventListener('change',()=>{selected=Number(pick.value);});
      const edit=h('textarea',{rows:2,maxlength:500,'aria-label':tr('Уточнение','Нақтылау'),placeholder:tr('Например, 70 шт или доставка в Алматы','Мысалы, 70 дана немесе Алматыға жеткізу')});
      const missing=keys=>keys.length?h('p',{class:'hint'},tr('Не указано · ','Көрсетілмеген · ')+keys.map(label).join(', ')):null;
      const value=(f,k)=>f[k]?.value??'';
      const transfer=()=>{
        if(mine!==generation||company!==state.companyId||send.disabled)return;
        const items=task.lines.map(({fields:f})=>{
          const points=Object.keys(f).filter(k=>['current','capacity','curve','poles','voltage','size','power','protection'].includes(k)).map(k=>({
            name:labels[k][0],value:f[k].value,unit:units[k],must:Boolean(f.required?.value.includes(f[k].evidence))}));
          const specs=Object.keys(f).filter(k=>['current','capacity','curve','poles','voltage','size','power','protection','sku','required','desired'].includes(k)).map(k=>label(k)+' · '+f[k].value+(units[k]?' '+units[k]:'')).join('; ');
          const unit=ref.units.some(u=>u.code===value(f,'unit'))?value(f,'unit'):'';
          const category=ref.categories.some(c=>c.code===value(f,'category'))?value(f,'category'):'';
          return {name:value(f,'product'),qty:value(f,'qty'),unit,brand:value(f,'brand'),model:value(f,'model'),category,points,specs,analogsAllowed:task.global.analogs?.value==='allowed'};
        });
        const city=ref.cities.find(c=>Object.values(c.name).some(x=>x&&x.toLowerCase()===value(task.global,'city').toLowerCase()));
        if(items.some(x=>!x.name||x.specs.length>1000)||!apply(items,city?.code,task.global,selected)) {
          note.textContent=tr('Проверьте название и свободные поля формы. Введённые строки сохранены.','Атауды және бос өрістерді тексеріңіз. Енгізілген жолдар сақталды.');return;
        }
        note.textContent=tr('Проверьте поля формы. Бюджет, даты и прочие условия сверяйте вручную.','Өрістерді тексеріңіз. Бюджетті, күндерді және өзге шарттарды қолмен салыстырыңыз.');
      };
      out.replaceChildren(row('intent',task.intent,0),...Object.entries(task.global).map(([k,x])=>row(k,x,0)),missing(task.missing),
        ...task.lines.map(({fields,raw,missing:keys},i)=>h('div',null,h('p',null,String(i+1)+'. '+raw),Object.entries(fields).map(([k,x])=>row(k,x,i)),missing(keys))),
        ...task.questions.map(q=>h('p',{class:'hint'},tr('Уточните','Нақтылаңыз')+' · '+(q.line+1)+' · '+label(q.field))),
        pick,edit,h('div',{class:'actions'},button(tr('Уточнить','Нақтылау'),{class:'btn btn-secondary',onclick:()=>run({line:selected,text:edit.value})}),
          apply&&!task.questions.some(q=>['conflict','cityConflict'].includes(q.field))?button(existing?tr('Перенести выбранную позицию','Таңдалған жолды көшіру'):tr('Добавить позиции в форму','Жолдарды нысанға қосу'),{onclick:transfer}):null));
    } catch {
      if(mine===generation) {generation--;note.textContent=tr('Не удалось разобрать. Проверьте текст, доступ и номер позиции.','Талдау орындалмады. Мәтінді, рұқсатты және жол нөмірін тексеріңіз.');}
    } finally {if(mine>=generation)send.disabled=false;}
  };
  send.addEventListener('click',()=>run());
  return panel;
}
