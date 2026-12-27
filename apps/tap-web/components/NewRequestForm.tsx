'use client';

import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { DeliveryMode, Unit } from '@/lib/compare.ts';
import { parseTenge } from '@/lib/compare.ts';
import type { Lang } from '@/lib/data.ts';
import { goodsUnits, serviceUnits, units } from '@/lib/data.ts';
import { catalog, catalogOf, isService } from '@/lib/catalog.ts';
import { citiesOf, defaultCity, regions } from '@/lib/cities.ts';
import type { Key } from '@/lib/i18n.ts';
import { translator } from '@/lib/i18n.ts';
import { containsContacts } from '@/lib/validate.ts';
import { PhotoPicker } from '@/components/PhotoPicker.tsx';

interface ItemDraft { key: number; name: string; qty: string; unit: Unit; analogs: boolean }
type Errors = Record<string, Key>;

const emptyItem = (key: number): ItemDraft => ({ key, name: '', qty: '', unit: 'pcs', analogs: true });

export function NewRequestForm({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [title, setTitle] = useState('');
  const [find, setFind] = useState('');
  const [who, setWho] = useState<'open' | 'closed'>('open');
  const [more, setMore] = useState(false);
  const [category, setCategory] = useState('');
  const [city, setCity] = useState(defaultCity.code);
  const [items, setItems] = useState<ItemDraft[]>([emptyItem(1)]);
  const [neededBy, setNeededBy] = useState('');
  const [due, setDue] = useState('');
  const [delivery, setDelivery] = useState<DeliveryMode>('to_buyer');
  const [vat, setVat] = useState(false);
  const [budget, setBudget] = useState('');
  const [budgetVisible, setBudgetVisible] = useState(false);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [result, setResult] = useState<'' | 'published' | 'draft'>('');
  const summary = useRef<HTMLDivElement>(null);

  const field = (name: string) => `${id}-${name}`;
  const invalid = (name: string) => (errors[name] ? true : undefined);
  const describe = (name: string, hint?: string) =>
    [errors[name] ? field(name) + '-error' : '', hint ?? ''].filter(Boolean).join(' ') || undefined;
  const error = (name: string) => errors[name] &&
    <span id={field(name) + '-error'} className="error">{t(errors[name])}</span>;

  function validate(): Errors {
    const found: Errors = {};
    if (containsContacts(title)) // optional: without it the first item gives the name
      found.title = 'errContacts';
    if (!category) found.category = 'errRequired';
    for (const item of items) {
      if (!item.name.trim()) found[`name-${item.key}`] = 'errRequired';
      else if (containsContacts(item.name)) found[`name-${item.key}`] = 'errContacts';
      const qty = Number(item.qty.replace(',', '.'));
      if (!(qty > 0)) found[`qty-${item.key}`] = 'errQty';
    }
    if (!neededBy) found.neededBy = 'errRequired';
    if (!due) found.due = 'errRequired';
    else if (neededBy && due > neededBy) found.due = 'errDate';
    if (budget.trim() && parseTenge(budget) === null) found.budget = 'errBudget';
    if (containsContacts(note)) found.note = 'errContacts';
    return found;
  }

  function submit(kind: 'published' | 'draft') {
    return (event?: FormEvent) => {
      event?.preventDefault();
      const found = kind === 'published' ? validate() : {};
      setErrors(found);
      if (found.title || found.budget || found.note) setMore(true); // a mistake is never left in a folded part
      if (Object.keys(found).length) {
        setResult('');
        requestAnimationFrame(() => summary.current?.focus());
        return;
      }
      setResult(kind);
      requestAnimationFrame(() => summary.current?.focus());
    };
  }

  const updateItem = (key: number, patch: Partial<ItemDraft>) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)));

  // A service request (TAP-025): items are pieces of work, counted by the job, the hour or the area.
  const service = isService(category);
  const words = find.trim().toLowerCase();
  const matches = words.length < 2 ? [] : catalog.flatMap((section) => section.items).filter((item) => Object.values(item.name).some((name) => name.toLowerCase().split(/[\s,()]+/).some((word) => word.startsWith(words)))).slice(0, 5);
  const allowedUnits = service ? serviceUnits : goodsUnits;
  const pickCategory = (code: string) => {
    setCategory(code);
    const units = isService(code) ? serviceUnits : goodsUnits;
    setItems((list) => list.map((item) => (units.includes(item.unit) ? item : { ...item, unit: units[0] })));
  };

  return (
    <form className="card" noValidate onSubmit={submit('published')}>
      <div ref={summary} tabIndex={-1} aria-live="polite">
        {Object.keys(errors).length > 0 && <p className="notice notice-err">{t('errSummary')}</p>}
        {result === 'published' && <p className="notice notice-ok">{t('demoPublished')}</p>}
        {result === 'draft' && <p className="notice notice-info">{t('demoDraft')}</p>}
      </div>

      <fieldset>
        <legend>{service ? t('fWorks') : t('fItems')}</legend>
        {items.map((item, index) => (
          <div className="item-row" key={item.key}>
            <div className="field">
              <label htmlFor={field(`name-${item.key}`)}>{index + 1}. {service ? t('fWorkName') : t('fItemName')}</label>
              <input id={field(`name-${item.key}`)} value={item.name} maxLength={200}
                onChange={(event) => updateItem(item.key, { name: event.target.value })}
                aria-invalid={invalid(`name-${item.key}`)} aria-describedby={describe(`name-${item.key}`)} />
              {error(`name-${item.key}`)}
            </div>
            <div className="cols">
              <div className="field">
                <label htmlFor={field(`qty-${item.key}`)}>{t('fQty')}</label>
                <input id={field(`qty-${item.key}`)} inputMode="decimal" value={item.qty} maxLength={12}
                  onChange={(event) => updateItem(item.key, { qty: event.target.value })}
                  aria-invalid={invalid(`qty-${item.key}`)} aria-describedby={describe(`qty-${item.key}`)} />
                {error(`qty-${item.key}`)}
              </div>
              <div className="field">
                <label htmlFor={field(`unit-${item.key}`)}>{t('fUnit')}</label>
                <select id={field(`unit-${item.key}`)} value={item.unit}
                  onChange={(event) => updateItem(item.key, { unit: event.target.value as Unit })}>
                  {allowedUnits.map((code) => <option key={code} value={code}>{units.find((unit) => unit.code === code)?.name[lang]}</option>)}
                </select>
              </div>
              {!service && (
                <label className="check">
                  <input type="checkbox" checked={item.analogs} onChange={(event) => updateItem(item.key, { analogs: event.target.checked })} />
                  {t('fAnalogs')}
                </label>
              )}
            </div>
            <PhotoPicker lang={lang} label={t('photoLabel')} max={3} />
            {items.length > 1 && (
              <button type="button" className="btn btn-ghost"
                onClick={() => setItems((list) => list.filter((other) => other.key !== item.key))}>
                {t('removeItem')} {index + 1}
              </button>
            )}
          </div>
        ))}
        {items.length < 20 && (
          <button type="button" className="btn btn-secondary"
            onClick={() => setItems((list) => [...list, emptyItem(Math.max(...list.map((item) => item.key)) + 1)])}>
            + {t('addItem')}
          </button>
        )}
      </fieldset>

      <div className="field">
        <label htmlFor={field('find')}>{t('findCategory')}</label>
        <input id={field('find')} type="search" value={find} maxLength={60} autoComplete="off" onChange={(event) => setFind(event.target.value)} />
        <div aria-live="polite">
          {matches.length > 0 && (
            <ul className="chips">
              {matches.map((option) => <li key={option.code}><button type="button" className="btn btn-secondary btn-sm" onClick={() => { pickCategory(option.code); setFind(''); }}>{option.name[lang]}</button></li>)}
            </ul>
          )}
          {find.trim().length > 1 && matches.length === 0 && <span className="hint">{t('findNone')}</span>}
        </div>
      </div>
      <div className="cols">
        <div className="field">
          <label htmlFor={field('category')}>{t('fCategory')}</label>
          <select id={field('category')} value={category} onChange={(event) => pickCategory(event.target.value)}
            aria-invalid={invalid('category')} aria-describedby={describe('category')}>
            <option value="">-</option>
            {(['goods', 'services'] as const).map((kind) => catalogOf(kind).map((section) => (
              <optgroup key={section.code} label={(kind === 'services' ? t('kindServices') + ' · ' : '') + section.name[lang]}>
                {section.items.map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
              </optgroup>
            )))}
          </select>
          {error('category')}
        </div>
        <div className="field">
          <label htmlFor={field('city')}>{t('fCity')}</label>
          <select id={field('city')} value={city} onChange={(event) => setCity(event.target.value)}
            aria-describedby={field('city') + '-hint'}>
            {regions.map((region, i) => [
              <optgroup key={region.code} label={region.name[lang]}>
                {citiesOf(region.code).map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
              </optgroup>,
              ...(i === 0 ? citiesOf(null).map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>) : []),
            ])}
          </select>
          <span id={field('city') + '-hint'} className="hint">{t('regionOnly')}</span>
        </div>
      </div>

      <div className="cols">
        <div className="field">
          <label htmlFor={field('neededBy')}>{t('fNeededBy')}</label>
          <input id={field('neededBy')} type="date" value={neededBy} onChange={(event) => setNeededBy(event.target.value)}
            aria-invalid={invalid('neededBy')} aria-describedby={describe('neededBy')} />
          {error('neededBy')}
        </div>
        <div className="field">
          <label htmlFor={field('due')}>{t('fDue')}</label>
          <input id={field('due')} type="date" value={due} onChange={(event) => setDue(event.target.value)}
            aria-invalid={invalid('due')} aria-describedby={describe('due')} />
          {error('due')}
        </div>
      </div>

      <fieldset>
        <legend>{t('whoTitle')}</legend>
        {(['open', 'closed'] as const).map((value) => (
          <label key={value} className="check">
            <input type="radio" name={field('who')} value={value} checked={who === value} onChange={() => setWho(value)} />
            {t(value === 'open' ? 'whoOpen' : 'whoClosed')}
          </label>
        ))}
        <p className="hint">{t(who === 'open' ? 'whoOpenHint' : 'whoClosedHint')}</p>
      </fieldset>

      <details open={more} onToggle={(event) => setMore(event.currentTarget.open)}>
        <summary>{t('moreTerms')}</summary>
      <div className="field">
        <label htmlFor={field('title')}>{t('fTitle')}</label>
        <span id={field('title-hint')} className="hint">{t('fTitleHint')}</span>
        <input id={field('title')} value={title} maxLength={140} onChange={(event) => setTitle(event.target.value)}
          aria-invalid={invalid('title')} aria-describedby={describe('title', field('title-hint'))} />
        {error('title')}
      </div>

      <div className="cols">
        <div className="field">
          <label htmlFor={field('delivery')}>{service ? t('fPlace') : t('fDelivery')}</label>
          <select id={field('delivery')} value={delivery} onChange={(event) => setDelivery(event.target.value as DeliveryMode)}>
            <option value="to_buyer">{service ? t('place_to_buyer') : t('delivery_to_buyer')}</option>
            <option value="pickup">{service ? t('place_pickup') : t('delivery_pickup')}</option>
          </select>
        </div>
      </div>

      <label className="check field">
        <input type="checkbox" checked={vat} onChange={(event) => setVat(event.target.checked)} />
        {t('fVat')}
      </label>

      <div className="cols">
        <div className="field span-2">
          <label htmlFor={field('budget')}>{t('fBudget')}</label>
          <input id={field('budget')} inputMode="decimal" value={budget} maxLength={16} onChange={(event) => setBudget(event.target.value)}
            aria-invalid={invalid('budget')} aria-describedby={describe('budget')} />
          {error('budget')}
        </div>
        <label className="check">
          <input type="checkbox" checked={budgetVisible} disabled={!budget.trim()} onChange={(event) => setBudgetVisible(event.target.checked)} />
          {t('fBudgetVisible')}
        </label>
      </div>

      <div className="field">
        <label htmlFor={field('note')}>{t('fNote')}</label>
        <span id={field('note-hint')} className="hint">{t('fNoteHint')}</span>
        <textarea id={field('note')} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)}
          aria-invalid={invalid('note')} aria-describedby={describe('note', field('note-hint'))} />
        {error('note')}
      </div>

      </details>

      <div className="actions">
        <button type="submit" className="btn btn-primary">{t('publish')}</button>
        <button type="button" className="btn btn-ghost" onClick={submit('draft')}>{t('saveDraft')}</button>
      </div>
    </form>
  );
}
