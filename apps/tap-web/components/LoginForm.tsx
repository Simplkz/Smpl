'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Lang } from '@/lib/data.ts';
import type { Key } from '@/lib/i18n.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

export type Role = 'buyer' | 'supplier';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Mock-up of the shared sign-in: one account, the cabinet is chosen here. Nothing is sent or kept:
// after the checks the demo cabinet opens. The working version will call the API session endpoint.
export function LoginForm({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [role, setRole] = useState<Role>('buyer');
  // "Create a request" from a public page arrives with ?role=buyer&next=new (TAP-037): after sign-in the buyer
  // lands on the new request form. Only this one fixed value is honoured, so the link cannot send anyone elsewhere.
  const [toNew, setToNew] = useState(false);
  // Links from the cabinets pass ?role=supplier; the static page reads it after loading.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const wanted = query.get('role');
    if (wanted === 'buyer' || wanted === 'supplier') setRole(wanted);
    setToNew(query.get('next') === 'new');
  }, []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<'email' | 'password', Key>>>({});
  const [done, setDone] = useState(false);
  const summary = useRef<HTMLDivElement>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: typeof errors = {};
    if (!email.trim()) found.email = 'errRequired';
    else if (!emailPattern.test(email.trim())) found.email = 'errEmail';
    if (!password) found.password = 'errRequired';
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(`${id}-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setPassword('');
    setDone(true);
    summary.current?.focus();
    window.setTimeout(() => window.location.assign(href(lang, role === 'buyer' && toNew ? 'buyer/new' : `${role}/home`)), 1200);
  }

  const roles: ReadonlyArray<readonly [Role, Key, Key]> = [
    ['buyer', 'roleBuyer', 'roleBuyerHint'],
    ['supplier', 'roleSupplier', 'roleSupplierHint'],
  ];

  return (
    <form noValidate onSubmit={submit} aria-describedby={done ? `${id}-done` : undefined}>
      {toNew && role === 'buyer' && <p className="callout"><Icon name="lock" />{t('loginToCreate')}</p>}
      <fieldset className="role-switch">
        <legend>{t('loginRole')}</legend>
        {roles.map(([value, label, hint]) => (
          <label key={value} className={'role-option' + (role === value ? ' is-active' : '')}>
            <input type="radio" name="role" value={value} checked={role === value} onChange={() => setRole(value)} />
            <span className="stat-icon"><Icon name={value === 'buyer' ? 'search' : 'inbox'} /></span>
            <span><b>{t(label)}</b><span className="hint">{t(hint)}</span></span>
          </label>
        ))}
      </fieldset>

      <div className="field">
        <label htmlFor={`${id}-email`}>{t('fEmail')}</label>
        <input id={`${id}-email`} type="email" autoComplete="username" inputMode="email" spellCheck={false}
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? `${id}-email-error` : undefined} />
        {errors.email && <span id={`${id}-email-error`} className="error">{t(errors.email)}</span>}
      </div>

      <div className="field">
        <div className="label-row">
          <label htmlFor={`${id}-password`}>{t('fPassword')}</label>
          <a className="small" href={href(lang, 'login/reset')}>{t('forgot')}</a>
        </div>
        <div className="password">
          <input id={`${id}-password`} type={shown ? 'text' : 'password'} autoComplete="current-password"
            value={password} onChange={(event) => setPassword(event.target.value)}
            aria-invalid={errors.password ? true : undefined} aria-describedby={errors.password ? `${id}-password-error` : undefined} />
          <button type="button" className="password-toggle" aria-pressed={shown} onClick={() => setShown((value) => !value)}>
            {shown ? t('hidePassword') : t('showPassword')}
          </button>
        </div>
        {errors.password && <span id={`${id}-password-error`} className="error">{t(errors.password)}</span>}
      </div>

      <div ref={summary} tabIndex={-1} role="status" aria-live="polite">
        {done && <p id={`${id}-done`} className="notice notice-info">{t('loginDemo')}</p>}
      </div>
      <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={done}>{t('loginNav')}</button>
    </form>
  );
}

export function ResetForm({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<Key | ''>('');
  const [done, setDone] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: Key | '' = !email.trim() ? 'errRequired' : emailPattern.test(email.trim()) ? '' : 'errEmail';
    setError(found);
    if (found) {
      document.getElementById(`${id}-email`)?.focus();
      return;
    }
    // Same answer whether or not the address exists, as in the API: nothing to learn about accounts.
    setDone(true);
  }

  return (
    <form noValidate onSubmit={submit}>
      <div className="field">
        <label htmlFor={`${id}-email`}>{t('fEmail')}</label>
        <input id={`${id}-email`} type="email" autoComplete="username" inputMode="email" spellCheck={false}
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-email-error` : undefined} />
        {error && <span id={`${id}-email-error`} className="error">{t(error)}</span>}
      </div>
      <div role="status" aria-live="polite">
        {done && <p className="notice notice-ok">{t('resetDemo')}</p>}
      </div>
      <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={done}>{t('resetSubmit')}</button>
    </form>
  );
}
