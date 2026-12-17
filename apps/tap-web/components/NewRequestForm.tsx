'use client';

import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { DeliveryMode, Unit } from '@/lib/compare.ts';
import { parseTenge } from '@/lib/compare.ts';
import type { Lang } from '@/lib/data.ts';
import { units } from '@/lib/data.ts';
import { catalog } from '@/lib/catalog.ts';
import { citiesFor, defaultCity, findCity } from '@/lib/cities.ts';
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
    if (!title.trim()) found.title = 'errRequired';
    else if (containsContacts(title)) found.title = 'errContacts';
    if (!category) found.category = 'errRequired';
    if (!findCity(city)?.served) found.city = 'errCityNotServed';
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

  return (
    <form className="card" noValidate onSubmit={submit('published')}>
      <div ref={summary} tabIndex={-1} aria-live="polite">
        {Object.keys(errors).length > 0 && <p className="notice notice-err">{t('errSummary')}</p>}
        {result === 'published' && <p className="notice notice-ok">{t('demoPublished')}</p>}
        {result === 'draft' && <p className="notice notice-info">{t('demoDraft')}</p>}
      </div>

      <div className="field">
        <label htmlFor={field('title')}>{t('fTitle')}</label>
        <span id={field('title-hint')} className="hint">{t('fTitleHint')}</span>
        <input id={field('title')} value={title} maxLength={140} onChange={(event) => setTitle(event.target.value)}
          aria-invalid={invalid('title')} aria-describedby={describe('title', field('title-hint'))} />
        {error('title')}
      </div>

      <div className="cols">
        <div className="field">
          <label htmlFor={field('category')}>{t('fCategory')}</label>
          <select id={field('category')} value={category} onChange={(event) => setCategory(event.target.value)}
            aria-invalid={invalid('category')} aria-describedby={describe('category')}>
            <option value="">—</option>
            {catalog.map((section) => (
              <optgroup key={section.code} label={section.name[lang]}>
                {section.items.map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
              </optgroup>
            ))}
          </select>
          {error('category')}
        </div>
        <div className="field">
          <label htmlFor={field('city')}>{t('fCity')}</label>
          <select id={field('city')} value={city} onChange={(event) => setCity(event.target.value)}
            aria-invalid={invalid('city') ?? (findCity(city)?.served ? undefined : true)} aria-describedby={field('city') + '-hint'}>
            {citiesFor(lang).map((option) => (
              <option key={option.code} value={option.code}>{option.name[lang]}{option.served ? '' : ' — ' + t('citySoon')}</option>
            ))}
          </select>
          <span id={field('city') + '-hint'} className={findCity(city)?.served ? 'hint' : 'error'} aria-live="polite">
            {findCity(city)?.served ? '' : t('cityNotServed', { city: findCity(city)?.name[lang] ?? '', served: defaultCity.name[lang] })}
          </span>
        </div>
      </div>

      <fieldset>
        <legend>{t('fItems')}</legend>
        {items.map((item, index) => (
          <div className="item-row" key={item.key}>
            <div className="field">
              <label htmlFor={field(`name-${item.key}`)}>{index + 1}. {t('fItemName')}</label>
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
                  {units.map((unit) => <option key={unit.code} value={unit.code}>{unit.name[lang]}</option>)}
                </select>
              </div>
              <label className="check">
                <input type="checkbox" checked={item.analogs} onChange={(event) => updateItem(item.key, { analogs: event.target.checked })} />
                {t('fAnalogs')}
              </label>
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
        <div className="field">
          <label htmlFor={field('delivery')}>{t('fDelivery')}</label>
          <select id={field('delivery')} value={delivery} onChange={(event) => setDelivery(event.target.value as DeliveryMode)}>
            <option value="to_buyer">{t('delivery_to_buyer')}</option>
            <option value="pickup">{t('delivery_pickup')}</option>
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

      <div className="actions">
        <button type="submit" className="btn btn-primary">{t('publish')}</button>
        <button type="button" className="btn btn-ghost" onClick={submit('draft')}>{t('saveDraft')}</button>
      </div>
    </form>
  );
}
