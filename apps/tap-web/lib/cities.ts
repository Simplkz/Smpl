// Cities of Kazakhstan a business can choose (TAP-023): the three cities of republican significance and the
// regional centres. Only served cities can be chosen; the others answer "not served yet". During the pilot
// only Aktobe is served. Nothing about the choice is stored: the site always starts with the served city.
import type { Lang, Text } from './data.ts';

export interface City { code: string; name: Text; served: boolean }

const c = (code: string, ru: string, kk: string, en: string, served = false): City => ({ code, name: { ru, kk, en }, served });

export const cities: City[] = [
  c('aktobe', 'Актобе', 'Ақтөбе', 'Aktobe', true),
  c('astana', 'Астана', 'Астана', 'Astana'),
  c('almaty', 'Алматы', 'Алматы', 'Almaty'),
  c('shymkent', 'Шымкент', 'Шымкент', 'Shymkent'),
  c('aktau', 'Актау', 'Ақтау', 'Aktau'),
  c('atyrau', 'Атырау', 'Атырау', 'Atyrau'),
  c('zhezkazgan', 'Жезказган', 'Жезқазған', 'Zhezkazgan'),
  c('karaganda', 'Караганда', 'Қарағанды', 'Karaganda'),
  c('kokshetau', 'Кокшетау', 'Көкшетау', 'Kokshetau'),
  c('konaev', 'Конаев', 'Қонаев', 'Konaev'),
  c('kostanay', 'Костанай', 'Қостанай', 'Kostanay'),
  c('kyzylorda', 'Кызылорда', 'Қызылорда', 'Kyzylorda'),
  c('pavlodar', 'Павлодар', 'Павлодар', 'Pavlodar'),
  c('petropavl', 'Петропавловск', 'Петропавл', 'Petropavl'),
  c('semey', 'Семей', 'Семей', 'Semey'),
  c('taldykorgan', 'Талдыкорган', 'Талдықорған', 'Taldykorgan'),
  c('taraz', 'Тараз', 'Тараз', 'Taraz'),
  c('turkistan', 'Туркестан', 'Түркістан', 'Turkistan'),
  c('oral', 'Уральск', 'Орал', 'Oral'),
  c('oskemen', 'Усть-Каменогорск', 'Өскемен', 'Oskemen'),
];

export const defaultCity = cities.find((city) => city.served)!;
export const findCity = (code: string) => cities.find((city) => city.code === code);

// Served cities first, then the rest in the alphabetical order of the page language.
export function citiesFor(lang: Lang) {
  const collator = new Intl.Collator(lang === 'en' ? 'en' : lang === 'kk' ? 'kk' : 'ru');
  return [...cities].sort((a, b) => Number(b.served) - Number(a.served) || collator.compare(a.name[lang], b.name[lang]));
}
